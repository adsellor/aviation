package com.margelo.nitro.aviation.recorder

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.StatFs
import androidx.core.content.ContextCompat
import com.margelo.nitro.aviation.bridge.AviationEngineRegistry
import com.margelo.nitro.aviation.bridge.AviationInterruptionBroadcaster
import com.margelo.nitro.aviation.ContextHolder
import com.margelo.nitro.aviation.bridge.CommandGuard
import com.margelo.nitro.core.ArrayBuffer
import com.margelo.nitro.core.Promise
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors

class HybridRecorder : HybridRecorderSpec() {

    private companion object {
        const val DEFAULT_SAMPLE_RATE = 16000
        const val DEFAULT_CHANNELS = 1
        const val DEFAULT_BITRATE = 24000
        const val DEFAULT_MIN_FREE_BYTES = 16L * 1024 * 1024
        const val PEAKS_PER_SECOND = 20
        const val HISTORY_SECONDS = 2
        const val LEVEL_INTERVAL_SECONDS = 0.1
        const val PAUSE_POLL_MS = 100L
        const val CMD_DECODER_PLAY = 1
        val FALLBACK_RATES = intArrayOf(16000, 44100, 48000, 22050, 8000)
    }

    /**
     * Every lifecycle transition runs here. The capture thread may request a
     * finalize but never performs one, so exactly one flow can finish a
     * recording no matter which path triggers it.
     */
    private val lifecycle = Executors.newSingleThreadExecutor()
    @Volatile private var finalizing = false

    @Volatile private var _state = RecorderState.IDLE
    override val state: RecorderState get() = _state

    private var recorder: AudioRecord? = null
    private var captureThread: Thread? = null
    private var writer: RecordingWriter? = null
    private var ring: FrameRing? = null
    private var peaks: PeakAccumulator? = null
    private var journal: RecordingJournal? = null

    private var recordingId = ""
    private var createdAtEpochMs = 0.0
    private var negotiatedRate = DEFAULT_SAMPLE_RATE
    private var negotiatedChannels = DEFAULT_CHANNELS
    private var encoding = RecorderEncoding.FLOAT32
    @Volatile private var framesCaptured = 0L
    private var framesAtLevelEmit = 0L
    private var framesAtJournalWrite = 0L
    private var maxFrames = 0L
    private var minFreeBytes = DEFAULT_MIN_FREE_BYTES
    private var pauseStartFrame = 0L
    private var pauseStartedAtMs = 0L
    private var pendingGapReason: RecorderGapReason? = null
    private var interruptionToken: Long? = null
    private var audioManager: AudioManager? = null
    private var focusRequest: Any? = null
    private val pauseLock = Object()
    private var destinationDirectory: File? = null
    private var framesAtStorageCheck = 0L
    private val gaps = ArrayList<RecordingGap>()
    private var lastResult: Recording? = null

    /** A finalize that threw, so a retry reports it rather than "idle". */
    private var lastFailure: Throwable? = null

    /**
     * Single-slot callbacks with generation-stamped unsubscribes: installing a
     * new callback supersedes the old one, and the superseded unsubscribe is a
     * no-op rather than clearing its replacement.
     */
    @Volatile private var framesCallback: ((ArrayBuffer, Double) -> Unit)? = null
    private var framesGeneration = 0
    @Volatile private var eventCallback: ((RecorderEvent) -> Unit)? = null
    private var eventGeneration = 0
    private var boundEngineId: String? = null

    /**
     * Identity token for the engine's owner-keyed command guard, matching the
     * iOS recorder's guardToken. Keyed by identity so unbinding cannot strip
     * a guard another package installed.
     */
    private val guardToken = Any()

    // MARK: - Lifecycle

    override fun start(options: RecordingOptions): Promise<Unit> = Promise.async {
        requireMicrophonePermission()
        // Capture competes with playback for the microphone; library policy
        // is pause-on-record, resume-on-stop (policy-gated per receipt).
        val receipts = AviationEngineRegistry.pausePlayingEngines()
        try {
            runOnLifecycle { beginCapture(options) }
        } catch (t: Throwable) {
            // Capture never began — hand the transports straight back.
            AviationEngineRegistry.resumeEngines(receipts)
            throw t
        }
        pendingResumeReceipts = receipts
    }

    override fun stop(): Promise<Recording> = Promise.async {
        runOnLifecycle { finishCapture(RecordingEndReason.STOPPED) }
    }

    override fun pause() {
        runOnLifecycle {
            if (_state != RecorderState.RECORDING) return@runOnLifecycle
            pauseStartFrame = framesCaptured
            pauseStartedAtMs = System.currentTimeMillis()
            pendingGapReason = RecorderGapReason.PAUSED
            _state = RecorderState.PAUSED
            recorder?.let { runCatching { it.stop() } }
        }
    }

    override fun resume() {
        runOnLifecycle {
            if (_state != RecorderState.PAUSED) return@runOnLifecycle
            recorder?.let { runCatching { it.startRecording() } }
            appendGap()
            _state = RecorderState.RECORDING
            synchronized(pauseLock) { pauseLock.notifyAll() }
        }
    }

    // MARK: - Frame access

    override fun readFrames(into: ArrayBuffer): Double {
        val ring = this.ring ?: return 0.0
        val channels = maxOf(negotiatedChannels, 1)
        val buffer = into.getBuffer(false).order(ByteOrder.nativeOrder())
        val bytesPerSample = if (encoding == RecorderEncoding.INT16) 2 else 4
        // Frames are interleaved, so only whole frames may be handed back — a
        // partial one would shift every later channel by one slot.
        val capacity = (buffer.capacity() / bytesPerSample) / channels * channels
        if (capacity <= 0) return 0.0

        val scratch = FloatArray(capacity)
        val count = ring.read(scratch, capacity)
        if (count > 0) {
            buffer.rewind()
            if (encoding == RecorderEncoding.INT16) {
                val shorts = buffer.asShortBuffer()
                for (i in 0 until count) shorts.put(toInt16(scratch[i]))
            } else {
                buffer.asFloatBuffer().put(scratch, 0, count)
            }
        }
        return (count / channels).toDouble()
    }

    override fun onFrames(
        callback: (frames: ArrayBuffer, firstFrameIndex: Double) -> Unit
    ): () -> Unit {
        val generation = ++framesGeneration
        framesCallback = callback
        return {
            if (framesGeneration == generation) framesCallback = null
        }
    }

    override fun onEvent(callback: (event: RecorderEvent) -> Unit): () -> Unit {
        val generation = ++eventGeneration
        eventCallback = callback
        return {
            if (eventGeneration == generation) eventCallback = null
        }
    }

    // MARK: - Engine binding

    /**
     * Binds through core's engine registry rather than sharing its state
     * vocabulary: the recorder reads its own state and translates here.
     */
    override fun bindToEngine(engineId: String) {
        runOnLifecycle {
            releaseBinding()
            val attachment = AviationEngineRegistry.attachment(engineId) ?: return@runOnLifecycle
            boundEngineId = engineId
            attachment.installCommandGuard(guardToken, object : CommandGuard {
                override fun shouldSuppressCommand(commandType: Int): Boolean =
                    commandType == CMD_DECODER_PLAY && _state == RecorderState.RECORDING
            })
        }
    }

    override fun unbindFromEngine() {
        runOnLifecycle { releaseBinding() }
    }

    private fun releaseBinding() {
        boundEngineId?.let { AviationEngineRegistry.attachment(it)?.clearCommandGuard(guardToken) }
        boundEngineId = null
    }

    // MARK: - Capture

    private fun beginCapture(options: RecordingOptions) {
        if (_state != RecorderState.IDLE) throw RecorderErrors.busy(_state.name.lowercase())

        val destination = File(options.destination)
        val directory = destination.parentFile ?: destination
        val requestedRate = (options.sampleRate ?: DEFAULT_SAMPLE_RATE.toDouble()).toInt()
        val channels = (options.channels ?: DEFAULT_CHANNELS.toDouble()).toInt()
        val container = options.container ?: RecorderContainer.AAC
        encoding = options.encoding ?: RecorderEncoding.FLOAT32
        minFreeBytes = (options.minFreeBytes ?: DEFAULT_MIN_FREE_BYTES.toDouble()).toLong()

        destinationDirectory = directory
        preflightStorage(directory)

        val channelMask =
            if (channels >= 2) AudioFormat.CHANNEL_IN_STEREO else AudioFormat.CHANNEL_IN_MONO
        val encoding = AudioFormat.ENCODING_PCM_16BIT

        val rate = resolveSampleRate(requestedRate, channelMask, encoding)
        val minBuffer = AudioRecord.getMinBufferSize(rate, channelMask, encoding)
        if (minBuffer <= 0) throw RecorderErrors.unsupportedFormat(rate, channels)

        // Roughly 100 ms per read, floored at whatever the device demands.
        val readFrames = maxOf(rate / 10, minBuffer / (2 * channels))
        val bufferBytes = maxOf(minBuffer, readFrames * channels * 2 * 4)

        val audioRecord = AudioRecord(
            MediaRecorder.AudioSource.MIC, rate, channelMask, encoding, bufferBytes
        )
        if (audioRecord.state != AudioRecord.STATE_INITIALIZED) {
            audioRecord.release()
            throw RecorderErrors.inputUnavailable()
        }

        negotiatedRate = rate
        negotiatedChannels = channels
        writer = makeWriter(container, destination, rate, channels, options)
        // Both are fed the interleaved capture buffer, so both are sized in
        // samples — a frame-sized ring would hold half the history in stereo.
        ring = FrameRing(rate * HISTORY_SECONDS * channels)
        peaks = PeakAccumulator(rate, PEAKS_PER_SECOND, channels)

        recordingId = UUID.randomUUID().toString()
        createdAtEpochMs = System.currentTimeMillis().toDouble()
        framesCaptured = 0
        framesAtLevelEmit = 0
        framesAtJournalWrite = 0
        framesAtStorageCheck = 0
        pauseStartedAtMs = 0
        pendingGapReason = null
        gaps.clear()
        lastResult = null
        lastFailure = null
        maxFrames = ((options.maxDurationSeconds ?: 0.0) * rate).toLong()

        journal = RecordingJournal(
            recordingId, destination.path, container.name.lowercase(),
            rate, channels, createdAtEpochMs, 0
        ).also { it.save() }

        try {
            audioRecord.startRecording()
        } catch (error: IllegalStateException) {
            audioRecord.release()
            writer?.discard()
            journal?.remove()
            reset()
            throw RecorderErrors.inputUnavailable()
        }

        acquireFocusIfUnowned()

        interruptionToken = AviationInterruptionBroadcaster.addObserver { began, shouldResume ->
            handleInterruption(began, shouldResume)
        }

        recorder = audioRecord
        finalizing = false
        _state = RecorderState.RECORDING

        captureThread = Thread({ captureLoop(audioRecord, readFrames, channels) }, "Aviation.Capture")
            .also { it.start() }
    }

    private fun captureLoop(audioRecord: AudioRecord, readFrames: Int, channels: Int) {
        val samples = ShortArray(readFrames * channels)
        val floats = FloatArray(readFrames * channels)
        // Reused across reads like the two above: a direct allocation per read
        // churns the native heap ~10x/second for as long as onFrames is live.
        val callbackScratch = ByteBuffer
            .allocateDirect(samples.size * 4)
            .order(ByteOrder.nativeOrder())
        val int16Callback = encoding == RecorderEncoding.INT16

        while (_state != RecorderState.IDLE) {
            if (_state != RecorderState.RECORDING) {
                synchronized(pauseLock) {
                    while (_state != RecorderState.RECORDING && _state != RecorderState.IDLE) {
                        pauseLock.wait(PAUSE_POLL_MS)
                    }
                }
                continue
            }

            val read = audioRecord.read(samples, 0, samples.size)
            if (read <= 0) continue
            if (_state != RecorderState.RECORDING || finalizing) continue

            val frameCount = read / channels
            val firstFrameIndex = framesCaptured

            for (i in 0 until read) floats[i] = samples[i] / 32768f
            val overrunsBefore = ring?.overruns ?: 0
            ring?.write(floats, read)
            if ((ring?.overruns ?: 0) != overrunsBefore) {
                emit(RecorderEvent(RecorderEventType.OVERRUN, null, null, null))
            }
            peaks?.append(floats, read)

            try {
                writer?.write(samples, frameCount)
            } catch (error: Exception) {
                emit(RecorderEvent(RecorderEventType.CAPTURELOST, null, null, error.message))
                requestFinalize(RecordingEndReason.CAPTURELOST)
                return
            }

            framesCaptured += frameCount

            framesCallback?.let { callback ->
                callbackScratch.clear()
                if (int16Callback) {
                    callbackScratch.asShortBuffer().put(samples, 0, read)
                    // ArrayBuffer.copy rewinds but keeps the limit, so this bounds
                    // the copy to the frames actually read.
                    callbackScratch.limit(read * 2)
                } else {
                    callbackScratch.asFloatBuffer().put(floats, 0, read)
                    callbackScratch.limit(read * 4)
                }
                callback(ArrayBuffer.copy(callbackScratch), firstFrameIndex.toDouble())
            }

            emitLevelIfDue()
            persistJournalIfDue()
            if (checkStorageIfDue()) return

            if (maxFrames > 0 && framesCaptured >= maxFrames) {
                requestFinalize(RecordingEndReason.MAXDURATION)
                return
            }
        }
    }

    // MARK: - Finalize

    /** Called from the capture thread, which must never finalize inline. */
    private fun requestFinalize(reason: RecordingEndReason) {
        if (finalizing) return
        finalizing = true
        lifecycle.execute { runCatching { finishCapture(reason) } }
    }

    /**
     * The single finalize path. Whoever arrives first finishes the recording;
     * everyone after gets the same result rather than a second finalize.
     */
    @Volatile private var pendingResumeReceipts: List<com.margelo.nitro.aviation.bridge.EnginePauseReceipt> = emptyList()

    private fun resumePendingReceipts() {
        val receipts = pendingResumeReceipts
        pendingResumeReceipts = emptyList()
        if (receipts.isNotEmpty()) AviationEngineRegistry.resumeEngines(receipts)
    }

    /**
     * Thin wrapper so EVERY teardown path — stop, error finalize, device
     * failure — hands the paused transports back. The inner body's control
     * flow is untouched; finally() can neither swallow nor reorder throws.
     */
    private fun finishCapture(reason: RecordingEndReason): Recording {
        try {
            return finishCaptureInternal(reason)
        } finally {
            resumePendingReceipts()
        }
    }

    private fun finishCaptureInternal(reason: RecordingEndReason): Recording {
        if (_state == RecorderState.IDLE) {
            lastResult?.let { return it }
            throw lastFailure ?: RecorderErrors.busy("idle")
        }
        finalizing = true
        val wasPaused = _state == RecorderState.PAUSED || _state == RecorderState.INTERRUPTED
        _state = RecorderState.IDLE
        synchronized(pauseLock) { pauseLock.notifyAll() }

        captureThread?.join(1000)
        captureThread = null

        recorder?.let {
            runCatching { it.stop() }
            runCatching { it.release() }
        }
        recorder = null

        val writer = this.writer ?: run { reset(); throw RecorderErrors.io("no active recording") }
        if (wasPaused) appendGap()
        try {
            val result = writer.finish()
            val envelope = peaks?.finish() ?: ByteArray(0)

            val peaksBuffer = ArrayBuffer.copy(envelope)

            val recording = Recording(
                id = recordingId,
                uri = result.file.toURI().toString(),
                durationSeconds = framesCaptured.toDouble() / negotiatedRate,
                sampleRate = negotiatedRate.toDouble(),
                channels = negotiatedChannels.toDouble(),
                byteSize = result.byteSize.toDouble(),
                createdAtEpochMs = createdAtEpochMs,
                contentHash = result.contentHash,
                peaks = peaksBuffer,
                gaps = gaps.toTypedArray(),
                overruns = (ring?.overruns ?: 0).toDouble(),
                endedReason = reason
            )

            journal?.remove()
            lastResult = recording
            return recording
        } catch (error: Throwable) {
            // The journal and the .part file stay put: pendingRecordings() can
            // still recover the audio next launch. Remember the failure so a
            // retry reports it instead of a misleading "idle".
            lastFailure = error
            throw error
        } finally {
            // Always drop the writer/ring/peaks/journal references — a failed
            // finalize must not wedge the recorder or leak into the next start().
            reset()
        }
    }

    private fun toInt16(sample: Float): Short =
        (maxOf(-1f, minOf(1f, sample)) * 32767f).toInt().toShort()

    private fun appendGap() {
        val reason = pendingGapReason ?: return
        if (pauseStartedAtMs == 0L) return
        val elapsedMs = System.currentTimeMillis() - pauseStartedAtMs
        val frames = (elapsedMs / 1000.0 * negotiatedRate).toLong()
        gaps.add(
            RecordingGap(
                pauseStartFrame.toDouble(),
                maxOf(frames, 0L).toDouble(),
                reason
            )
        )
        pauseStartedAtMs = 0L
        pendingGapReason = null
    }

    private fun handleInterruption(began: Boolean, shouldResume: Boolean) {
        lifecycle.execute {
            if (began) {
                if (_state != RecorderState.RECORDING) return@execute
                pauseStartFrame = framesCaptured
                pauseStartedAtMs = System.currentTimeMillis()
                pendingGapReason = RecorderGapReason.INTERRUPTION
                _state = RecorderState.INTERRUPTED
                recorder?.let { runCatching { it.stop() } }
                emit(RecorderEvent(RecorderEventType.INTERRUPTED, null, null, null))
            } else {
                if (_state != RecorderState.INTERRUPTED) return@execute
                val restarted = recorder?.let { runCatching { it.startRecording() }.isSuccess } ?: false
                if (!restarted) {
                    emit(RecorderEvent(RecorderEventType.CAPTURELOST, null, null, null))
                    runCatching { finishCapture(RecordingEndReason.CAPTURELOST) }
                    return@execute
                }
                appendGap()
                _state = RecorderState.RECORDING
                synchronized(pauseLock) { pauseLock.notifyAll() }
                emit(RecorderEvent(RecorderEventType.RESUMED, null, null, null))
            }
        }
    }

    private fun acquireFocusIfUnowned() {
        if (AviationInterruptionBroadcaster.sessionFocusHeld()) return
        val context = ContextHolder.appContext ?: return
        val manager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
        audioManager = manager

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val attributes = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
            val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
                .setAudioAttributes(attributes)
                .setOnAudioFocusChangeListener(AviationInterruptionBroadcaster.focusChangeListener)
                .build()
            focusRequest = request
            runCatching { manager.requestAudioFocus(request) }
        } else {
            @Suppress("DEPRECATION")
            runCatching {
                manager.requestAudioFocus(
                    AviationInterruptionBroadcaster.focusChangeListener,
                    AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE
                )
            }
        }
    }

    private fun releaseFocus() {
        val manager = audioManager ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            (focusRequest as? AudioFocusRequest)?.let {
                runCatching { manager.abandonAudioFocusRequest(it) }
            }
        } else {
            @Suppress("DEPRECATION")
            runCatching { manager.abandonAudioFocus(AviationInterruptionBroadcaster.focusChangeListener) }
        }
        focusRequest = null
        audioManager = null
    }

    private fun reset() {
        releaseFocus()
        interruptionToken?.let { AviationInterruptionBroadcaster.removeObserver(it) }
        interruptionToken = null
        writer = null
        ring = null
        peaks = null
        journal = null
        destinationDirectory = null
        _state = RecorderState.IDLE
    }

    // MARK: - Helpers

    private fun <T> runOnLifecycle(block: () -> T): T = try {
        lifecycle.submit<T> { block() }.get()
    } catch (error: ExecutionException) {
        // Future.get wraps whatever the block threw. Unwrap it so JS sees the
        // crafted "[Aviation] …" message rather than a Kotlin FQCN in front of it.
        throw error.cause ?: error
    }

    private fun makeWriter(
        container: RecorderContainer,
        destination: File,
        rate: Int,
        channels: Int,
        options: RecordingOptions
    ): RecordingWriter = when (container) {
        RecorderContainer.AAC -> AdtsAacWriter(
            destination, rate, channels, (options.bitrate ?: DEFAULT_BITRATE.toDouble()).toInt()
        )
        // Android has no CAF muxer, so `caf` degrades to WAV rather than failing.
        RecorderContainer.WAV, RecorderContainer.CAF -> WavFileWriter(destination, rate, channels)
    }

    private fun resolveSampleRate(requested: Int, channelMask: Int, encoding: Int): Int {
        if (AudioRecord.getMinBufferSize(requested, channelMask, encoding) > 0) return requested
        return FALLBACK_RATES.firstOrNull {
            AudioRecord.getMinBufferSize(it, channelMask, encoding) > 0
        } ?: throw RecorderErrors.unsupportedFormat(requested, 1)
    }

    private fun requireMicrophonePermission() {
        val context = ContextHolder.appContext ?: throw RecorderErrors.inputUnavailable()
        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO)
        if (granted != PackageManager.PERMISSION_GRANTED) throw RecorderErrors.permissionDenied()
    }

    private fun freeBytes(directory: File): Long =
        runCatching { StatFs(directory.path).availableBytes }.getOrDefault(Long.MAX_VALUE)

    private fun preflightStorage(directory: File) {
        if (freeBytes(directory) < minFreeBytes) throw RecorderErrors.outOfSpace(minFreeBytes)
    }

    private fun checkStorageIfDue(): Boolean {
        val directory = destinationDirectory ?: return false
        if (framesCaptured - framesAtStorageCheck < negotiatedRate) return false
        framesAtStorageCheck = framesCaptured
        val free = freeBytes(directory)
        if (free >= minFreeBytes) return false
        emit(RecorderEvent(RecorderEventType.STORAGELOW, null, free.toDouble(), null))
        requestFinalize(RecordingEndReason.STORAGELOW)
        return true
    }

    private fun emitLevelIfDue() {
        val interval = (negotiatedRate * LEVEL_INTERVAL_SECONDS).toLong()
        if (framesCaptured - framesAtLevelEmit < interval) return
        framesAtLevelEmit = framesCaptured
        emit(
            RecorderEvent(
                RecorderEventType.LEVEL,
                (peaks?.lastLevel ?: 0f).toDouble(),
                null,
                null
            )
        )
    }

    private fun persistJournalIfDue() {
        if (framesCaptured - framesAtJournalWrite < negotiatedRate) return
        framesAtJournalWrite = framesCaptured
        journal?.let {
            it.frameCount = framesCaptured
            it.save()
        }
    }

    private fun emit(event: RecorderEvent) {
        eventCallback?.invoke(event)
    }
}
