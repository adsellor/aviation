package com.margelo.nitro.aviation.adapters

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.util.Log
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.*
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem as Media3MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.common.TrackSelectionOverride
import com.margelo.nitro.aviation.SubtitleTrack
import com.margelo.nitro.aviation.AudioTrack
import com.margelo.nitro.aviation.AudioTrackSelection
import com.margelo.nitro.aviation.AudioTrackSelectionType
import com.margelo.nitro.aviation.SubtitleTrackSelection
import com.margelo.nitro.aviation.SubtitleTrackSelectionType
import com.margelo.nitro.aviation.VideoTrackSelection
import com.margelo.nitro.aviation.VideoTrackSelectionType
import com.margelo.nitro.aviation.ports.DecoderLoadRequest
import androidx.media3.common.Player.REPEAT_MODE_OFF
import androidx.media3.common.Player.REPEAT_MODE_ONE
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.MediaSource
import okhttp3.OkHttpClient

private const val TAG = "Aviation.Decoder"
private const val TIME_UPDATE_INTERVAL_MS = 250L

/**
 * DecoderState — Domain-agnostic decoder state reported back to the bridge.
 * Maps 1:1 to the C++ DecoderState enum in PlaybackState.hpp and the
 * iOS DecoderState enum in AVPlayerDecoderAdapter.swift.
 */
enum class DecoderState {
    // Ordinals map 1:1 to AviationDecoderState in aviation_types.h — append only.
    // PAUSED/PLAYING report transport changes observed at the platform level
    // (media notification, PiP, interruptions); command-driven changes also
    // report these — the C state machine transitions are idempotent.
    IDLE, LOADING, READY, BUFFERING, ENDED, ERROR, PAUSED, PLAYING
}

/**
 * Callback interface for decoder events. The bridge sets these at init
 * and receives all platform events translated into domain-agnostic form.
 */
class DecoderEventCallbacks {
    /** Called when the decoder state changes (ready, buffering, ended, error). */
    var onStateChanged: ((DecoderState) -> Unit)? = null

    /** Called on periodic time updates (~250ms during playback). */
    var onTimeUpdate: ((currentMs: Double, durationMs: Double,
                        seekableStartMs: Double, seekableEndMs: Double,
                        isLive: Boolean) -> Unit)? = null

    /** Called when the decoder encounters an error. */
    var onError: ((message: String, code: String) -> Unit)? = null

    /** Called when the observed bitrate changes. */
    var onBitrateChange: ((bitrateBps: Long) -> Unit)? = null

    /** Called when subtitle/audio tracks are discovered from the media. */
    var onTracksDiscovered: ((subtitleTracks: Array<SubtitleTrack>, audioTracks: Array<AudioTrack>) -> Unit)? = null
}

/**
 * ExoPlayerDecoderAdapter — Wraps ExoPlayer as a hexagonal decoder port.
 *
 * This adapter is the ONLY class that touches ExoPlayer for playback.
 * It has zero knowledge of the domain state machine, queue, or Nitro bridge.
 *
 * Architecture:
 *   HybridPlaybackEngine bridge receives JS commands
 *     -> Calls methods on this adapter (handleLoad, handlePlay, etc.)
 *   This adapter observes ExoPlayer via Player.Listener
 *     -> Translates platform callbacks into DecoderState events
 *     -> Reports back via DecoderEventCallbacks
 *     -> Bridge forwards to domain state machine
 *
 * Threading:
 * All ExoPlayer access happens on the main looper (ExoPlayer's default).
 * Methods called from non-main threads post to mainHandler.
 * Callback dispatch uses a dedicated background HandlerThread to avoid
 * blocking the main thread (and video rendering) with Nitro/JNI calls.
 *
 * Cached state:
 * ExoPlayer enforces single-thread access (verifyApplicationThread), so
 * property getters cannot read directly from ExoPlayer on the JS thread.
 * Instead, position/duration/buffered values are cached in @Volatile fields
 * updated on every Player.Listener callback and the periodic time timer.
 */
@OptIn(UnstableApi::class)
class ExoPlayerDecoderAdapter(private val context: Context) : com.margelo.nitro.aviation.ports.DecoderPort {

    // MARK: - Callbacks

    override val callbacks = DecoderEventCallbacks()

    // MARK: - ExoPlayer

    /**
     * The concrete player, exposed for the composition root's escape hatch
     * (video surfaces, ads SDKs). Not part of [com.margelo.nitro.aviation.ports.DecoderPort]:
     * the port speaks domain vocabulary only.
     */
    var exoPlayer: ExoPlayer? = null
        private set

    private val mainHandler = Handler(Looper.getMainLooper())

    // MARK: - Released flag

    @Volatile
    private var released = false

    // MARK: - Callback dispatch thread

    private val callbackThread = HandlerThread("Aviation.Callbacks").apply { start() }
    private val callbackHandler = Handler(callbackThread.looper)

    // MARK: - Cached state (@Volatile for cross-thread reads)

    @Volatile var cachedCurrentTimeMs: Double = 0.0; private set
    @Volatile var cachedDurationMs: Double = 0.0; private set
    @Volatile var cachedBufferedPositionMs: Double = 0.0; private set

    // MARK: - Buffer configuration

    /**
     * Buffer config data for DefaultLoadControl.
     * Set via setBufferConfig() before the first loadAndPlay().
     * Applied during ExoPlayer build in init block.
     */
    data class BufferConfigData(
        val minBufferMs: Int?,
        val maxBufferMs: Int?,
        val playBufferMs: Int?
    )

    /**
     * Buffer configuration. Must be set before the first handleLoad() call.
     * Applied during deferred ExoPlayer creation in ensurePlayerBuilt().
     */
    var bufferConfig: BufferConfigData? = null

    // MARK: - Ads integration hooks

    /**
     * Optional customizer for the ExoPlayer builder.
     *
     * Set by ads adapters (e.g., IMA) before the first loadAndPlay() to
     * inject ad-aware components (like ImaAdsLoader) into the ExoPlayer
     * build pipeline.
     *
     * Must be set before the first handleLoad() call. ExoPlayer creation
     * is deferred until the first load, so the customizer is guaranteed
     * to be applied if set during the VideoView attachment phase.
     */
    var playerBuilderCustomizer: ((ExoPlayer.Builder) -> ExoPlayer.Builder)? = null

    /**
     * Optional transformer for MediaItems during handleLoad().
     *
     * Set by ads adapters (e.g., IMA) to attach AdsConfiguration to
     * content MediaItems. Called on the main thread during handleLoad()
     * after buildMedia3Item() and before creating the MediaSource.
     *
     * The transformer receives the plain MediaItem and returns a
     * (possibly wrapped) MediaItem with AdsConfiguration if ads are
     * configured for the current content.
     */
    var mediaItemTransformer: ((Media3MediaItem) -> Media3MediaItem)? = null

    /**
     * Optional callback invoked once ExoPlayer is built.
     *
     * Set by ads adapters (e.g., IMA) to receive the ExoPlayer reference
     * for setPlayer() calls. Fires on the main thread immediately after
     * player creation. Only fires once per adapter lifetime.
     */
    var onPlayerReady: ((ExoPlayer) -> Unit)? = null

    // MARK: - Internal state

    private var currentRate: Double = 1.0
    private var loopEnabled = false
    private var itemIsReady = false

    @Volatile
    private var lastReportedBitrate: Long = 0L

    // MARK: - Time update timer (legacy)

    private var timeUpdateRunnable: Runnable? = null

    // MARK: - Position streaming using Flow (replaces timer)
    
    private var positionJob: Job? = null
    private var lastReportedPosition = -1L
    private var lastPositionUpdateTime = 0L
    private var isScrubbing = false

    // MARK: - Shared OkHttp client

    companion object {
        private val sharedOkHttpClient: OkHttpClient by lazy { OkHttpClient.Builder().build() }
    }

    // MARK: - ExoPlayer listener

    private val playerListener = object : Player.Listener {
        override fun onPlaybackStateChanged(playbackState: Int) {
            syncCachedPositions()
            when (playbackState) {
                Player.STATE_BUFFERING -> {
                    dispatchStateChanged(DecoderState.BUFFERING)
                }

                Player.STATE_READY -> {
                    if (!itemIsReady) {
                        itemIsReady = true
                        dispatchStateChanged(DecoderState.READY)
                    }
                    reportBitrateIfChanged()
                }

                Player.STATE_ENDED -> {
                    stopTimeUpdates()
                    val player = exoPlayer ?: return
                    if (player.repeatMode == REPEAT_MODE_ONE) return
                    dispatchStateChanged(DecoderState.ENDED)
                }

                Player.STATE_IDLE -> {
                    // No-op — fires after stop() or release().
                }
            }
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            syncCachedPositions()
            if (isPlaying) {
                dispatchStateChanged(DecoderState.PLAYING)
                startTimeUpdates()
            } else {
                stopTimeUpdates()
                // Pauses are reported from onPlayWhenReadyChanged.
            }
        }

        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
            // Transport intent, independent of buffering — catches pauses that
            // land mid-rebuffer. Ended/idle stay with onPlaybackStateChanged.
            if (playWhenReady) return
            val state = exoPlayer?.playbackState ?: return
            if (state == Player.STATE_READY || state == Player.STATE_BUFFERING) {
                dispatchStateChanged(DecoderState.PAUSED)
            }
        }

        /** Stable, human-readable phrasing per PlaybackException family. */
        private fun humanMessageFor(error: PlaybackException): String = when (error.errorCode) {
            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT -> "Network request failed"
            PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
            PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND,
            PlaybackException.ERROR_CODE_IO_NO_PERMISSION,
            PlaybackException.ERROR_CODE_IO_CLEARTEXT_NOT_PERMITTED,
            PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE -> "Media could not be read"
            PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
            PlaybackException.ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE -> "Media server rejected the request"
            PlaybackException.ERROR_CODE_DECODER_INIT_FAILED,
            PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED,
            PlaybackException.ERROR_CODE_DECODING_FAILED,
            PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES,
            PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED -> "Video/audio decoding failed on this device"
            PlaybackException.ERROR_CODE_AUDIO_TRACK_WRITE_FAILED,
            PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED -> "Audio output failed"
            PlaybackException.ERROR_CODE_DRM_SCHEME_UNSUPPORTED,
            PlaybackException.ERROR_CODE_DRM_PROVISIONING_FAILED,
            PlaybackException.ERROR_CODE_DRM_CONTENT_ERROR,
            PlaybackException.ERROR_CODE_DRM_LICENSE_ACQUISITION_FAILED,
            PlaybackException.ERROR_CODE_DRM_DISALLOWED_OPERATION,
            PlaybackException.ERROR_CODE_DRM_SYSTEM_ERROR,
            PlaybackException.ERROR_CODE_DRM_DEVICE_REVOKED,
            PlaybackException.ERROR_CODE_DRM_LICENSE_EXPIRED -> "DRM license error"
            else -> "Playback failed"
        }

        override fun onPlayerError(error: PlaybackException) {
            // A position behind the live window (stale back-seek, window
            // shrunk by a manifest refresh) is transient by definition:
            // Media3's documented remedy is to jump to the default position
            // and re-prepare. playWhenReady is preserved, so in-flight
            // playback resumes at the edge. Never surfaced as ERROR.
            if (error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) {
                val player = exoPlayer
                if (player != null) {
                    Log.i(TAG, "Behind live window — recovering to live edge")
                    player.seekToDefaultPosition()
                    player.prepare()
                    callbackHandler.post {
                        callbacks.onStateChanged?.invoke(DecoderState.BUFFERING)
                    }
                    startTimeUpdates()
                    return
                }
            }
            syncCachedPositions()
            stopTimeUpdates()
            // The API surface carries a concise, stable human message plus
            // the machine code. ExoPlayer's own message is a renderer-level
            // diagnostic dump (format tables, renderer indices) — valuable
            // for debugging, hostile as a user-facing string — so it goes to
            // the log, not across the bridge.
            val code = "PLAYER_ERROR_${error.errorCode}"
            val msg = humanMessageFor(error)
            Log.w(TAG, "Playback error $code: ${error.message} | media=${exoPlayer?.currentMediaItem?.localConfiguration?.uri}", error)
            callbackHandler.post {
                callbacks.onError?.invoke(msg, code)
            }
            dispatchStateChanged(DecoderState.ERROR)
        }

        override fun onPositionDiscontinuity(
            oldPosition: Player.PositionInfo,
            newPosition: Player.PositionInfo,
            reason: Int
        ) {
            syncCachedPositions()
            isScrubbing = reason == Player.DISCONTINUITY_REASON_SEEK

            // startTimeUpdates only runs during playback, so while paused there
            // is no collector and a seek would never reach the engine: the
            // reported position would stay at the pre-seek value, freezing the
            // UI and making the next relative seek recompute from a stale base.
            if (positionJob == null) {
                emitPositionNow(newPosition.positionMs)
            }
        }

        override fun onEvents(player: Player, events: Player.Events) {
            if (events.contains(Player.EVENT_VIDEO_SIZE_CHANGED) ||
                events.contains(Player.EVENT_TRACKS_CHANGED)) {
                reportBitrateIfChanged()
            }
        }

        override fun onTracksChanged(tracks: Tracks) {
            discoverTracks(tracks)
        }
    }

    // MARK: - Deferred player creation

    private var playerBuilt = false

    /**
     * Pending audio attributes to apply when the player is built.
     * setAudioAttributes() may be called before the first load, so we
     * cache the value and apply it during ensurePlayerBuilt().
     */
    private var pendingAudioAttributes: androidx.media3.common.AudioAttributes? = null

    /**
     * Build the ExoPlayer instance if not already built.
     *
     * Player creation is deferred until the first handleLoad() call to
     * guarantee that all customizers (ads, buffer config) have been set.
     * This eliminates the timing race where ExoPlayer was built in init
     * before ads adapters could inject their MediaSourceFactory.
     *
     * Must be called on the main thread.
     */
    /**
     * Whether ExoPlayer should pause on the "headphones unplugged" broadcast.
     * Builder-time only in ExoPlayer: set before the first load builds the
     * player. Default true (pause), matching every platform's expectation.
     */
    @Volatile var handleBecomingNoisy: Boolean = true

    private fun ensurePlayerBuilt() {
        if (playerBuilt || released) return
        playerBuilt = true

        val renderersFactory = DefaultRenderersFactory(context)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)
            // Retry the next registered decoder instance when one fails to
            // initialize — emulator codecs occasionally claim support for
            // profiles they then fail on.
            .setEnableDecoderFallback(true)
            .setEnableDecoderFallback(true)
            .forceEnableMediaCodecAsynchronousQueueing()
        var builder = ExoPlayer.Builder(context, renderersFactory)
            .setVideoScalingMode(C.VIDEO_SCALING_MODE_SCALE_TO_FIT)
            .setHandleAudioBecomingNoisy(handleBecomingNoisy)

        // Apply buffer config if set before player creation
        val loadControl = bufferConfig?.let { config ->
            val minBuffer = config.minBufferMs
                ?: DefaultLoadControl.DEFAULT_MIN_BUFFER_MS
            val maxBuffer = (config.maxBufferMs
                ?: DefaultLoadControl.DEFAULT_MAX_BUFFER_MS)
                .coerceAtLeast(minBuffer)
            val playBuffer = (config.playBufferMs
                ?: DefaultLoadControl.DEFAULT_BUFFER_FOR_PLAYBACK_MS)
                .coerceAtMost(minBuffer)
            DefaultLoadControl.Builder()
                .setBufferDurationsMs(
                    minBuffer,
                    maxBuffer,
                    playBuffer,
                    DefaultLoadControl
                        .DEFAULT_BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS
                )
                .build()
        } ?: DefaultLoadControl()
        builder = builder.setLoadControl(loadControl)

        // Apply ads customizer if set (e.g., for IMA integration).
        // Because player creation is deferred until the first load,
        // the customizer is guaranteed to be set by now.
        playerBuilderCustomizer?.let { customizer ->
            builder = customizer(builder)
        }

        val player = builder.build()
        player.addListener(playerListener)

        // Apply any pending audio attributes
        pendingAudioAttributes?.let { player.setAudioAttributes(it, false) }

        // Apply pending loop mode
        player.repeatMode = if (loopEnabled) REPEAT_MODE_ONE else REPEAT_MODE_OFF

        exoPlayer = player

        // Notify ads adapters that the player is ready (for ImaAdsLoader.setPlayer())
        onPlayerReady?.invoke(player)
    }

    // MARK: - Command handlers

    /**
     * DECODER_LOAD — Load a new media item.
     *
     * Plays [DecoderLoadRequest.preparedMediaSource] verbatim when the warm
     * pool supplied one (it already went through the full DRM+cache
     * pipeline); otherwise builds a Media3 MediaItem from the URI, applies
     * headers/DRM/clipping/metadata, and prepares ExoPlayer. Does NOT start
     * playback either way.
     */
    override fun handleLoad(request: DecoderLoadRequest) {
        mainHandler.post {
            if (released) return@post

            request.preparedMediaSource?.let { source ->
                ensurePlayerBuilt()
                val player = exoPlayer ?: return@post
                resetForNewSource(player)
                player.setMediaSource(source)
                player.prepare()
                return@post
            }

            ensurePlayerBuilt()
            val player = exoPlayer ?: return@post
            resetForNewSource(player)

            // Build Media3 MediaItem
            var media3Item = buildMedia3Item(
                uri = request.uri, mimeType = request.mimeType,
                startPositionMs = request.startPositionMs, endPositionMs = request.endPositionMs,
                drmConfiguration = request.drmConfiguration,
                title = request.title, artist = request.artist, album = request.album,
                artworkUri = request.artworkUri
            )

            // Allow ads adapters to attach AdsConfiguration to the MediaItem
            mediaItemTransformer?.let { transformer ->
                media3Item = transformer(media3Item)
            }

            // Build upstream OkHttp factory (always — headers may be present)
            val upstream = OkHttpDataSource.Factory(sharedOkHttpClient)
            request.headers?.takeIf { it.isNotEmpty() }?.let { upstream.setDefaultRequestProperties(it) }

            // Use injected factory (cache-aware) or upstream directly
            val effectiveFactory = request.dataSourceFactory ?: upstream
            val mediaSourceFactory = DefaultMediaSourceFactory(effectiveFactory)
            player.setMediaSource(mediaSourceFactory.createMediaSource(media3Item))
            player.prepare()
        }
    }

    /**
     * Shared prologue for every new source: drop ready state, time updates,
     * cached positions, and any in-flight playback so the next prepare()
     * starts from a clean slate.
     */
    private fun resetForNewSource(player: Player) {
        itemIsReady = false
        stopTimeUpdates()

        cachedCurrentTimeMs = 0.0
        cachedDurationMs = 0.0
        cachedBufferedPositionMs = 0.0

        if (player.playbackState == Player.STATE_ENDED || player.isPlaying) {
            player.pause()
        }
        player.seekTo(0)
    }

    /** DECODER_PLAY — Start or resume playback. */
    override fun handlePlay() {
        mainHandler.post {
            if (released) return@post
            val player = exoPlayer ?: return@post
            player.setPlaybackSpeed(currentRate.toFloat())
            player.play()
        }
    }

    /** DECODER_PAUSE — Pause playback. */
    override fun handlePause() {
        mainHandler.post {
            if (released) return@post
            exoPlayer?.pause()
            syncCachedPositions()
        }
    }

    /** DECODER_SEEK — Seek to a position in milliseconds. */
    override fun handleSeek(positionMs: Double) {
        mainHandler.post {
            if (released) return@post
            val player = exoPlayer ?: return@post
            val target = positionMs.toLong()
            val w = androidx.media3.common.Timeline.Window()
            player.currentTimeline.getWindow(player.currentMediaItemIndex, w)
            if (!w.isLive) {
                player.seekTo(target)
                return@post
            }
            // Live: seeking past the edge rides the edge; seeking behind
            // the DVR span clamps into it. Raw out-of-window seeks are
            // what ExoPlayer answers with BEHIND_LIVE_WINDOW.
            val edge = w.defaultPositionMs
            when {
                target >= edge - 500 -> player.seekToDefaultPosition()
                target < 0 -> player.seekTo(0)
                else -> player.seekTo(target)
            }
        }
    }

    /** DECODER_STOP — Stop playback and clear the current item. */
    override fun handleStop() {
        mainHandler.post {
            if (released) return@post
            stopTimeUpdates()
            exoPlayer?.stop()
            exoPlayer?.clearMediaItems()
            itemIsReady = false
            lastReportedBitrate = 0L
            cachedCurrentTimeMs = 0.0
            cachedDurationMs = 0.0
            cachedBufferedPositionMs = 0.0
        }
    }

    /** DECODER_DESTROY — Tear down all resources. */
    override fun handleDestroy() {
        released = true
        mainHandler.post {
            stopTimeUpdates()
            // Cancel position streaming coroutine
            positionJob?.cancel()
            positionJob = null
            callbackThread.quitSafely()
            exoPlayer?.removeListener(playerListener)
            exoPlayer?.release()
            exoPlayer = null
            itemIsReady = false
            lastReportedBitrate = 0L
        }
    }

    /** DECODER_SET_RATE — Update the playback rate. */
    override fun handleSetRate(rate: Double) {
        currentRate = rate
        mainHandler.post {
            if (released) return@post
            val player = exoPlayer ?: return@post
            if (player.isPlaying) {
                player.setPlaybackSpeed(rate.toFloat())
            }
        }
    }

    /** DECODER_SET_VOLUME — Update volume. */
    override fun handleSetVolume(volume: Double) {
        mainHandler.post {
            if (released) return@post
            exoPlayer?.volume = volume.toFloat()
        }
    }

    /** DECODER_SET_MUTED — Update muted state. */
    override fun handleSetMuted(muted: Boolean, currentVolume: Double) {
        mainHandler.post {
            if (released) return@post
            exoPlayer?.volume = if (muted) 0f else currentVolume.toFloat()
        }
    }

    /** Set loop mode. */
    override fun setLoop(enabled: Boolean) {
        loopEnabled = enabled
        mainHandler.post {
            if (released) return@post
            exoPlayer?.repeatMode = if (enabled) REPEAT_MODE_ONE else REPEAT_MODE_OFF
        }
    }

    /** Set audio attributes from AudioSession. */
    override fun setAudioAttributes(attrs: androidx.media3.common.AudioAttributes) {
        pendingAudioAttributes = attrs
        mainHandler.post {
            if (released) return@post
            exoPlayer?.setAudioAttributes(attrs, false)
        }
    }

    // MARK: - Sync property reads (for bridge getters)

    /**
     * Whether the current item is a live stream. `Window.isLive` is the
     * platform truth — it is false for HLS VOD that merely carries
     * program-date-time, which duration-based guesses misclassify as live
     * and thereby break seek math (positions become edge-anchored).
     */
    val isLiveStream: Boolean
        get() {
            val player = exoPlayer ?: return false
            val timeline = player.currentTimeline
            if (timeline.isEmpty) return false
            val w = androidx.media3.common.Timeline.Window()
            timeline.getWindow(player.currentMediaItemIndex, w)
            val dur = player.duration
            return w.isLive || dur == C.TIME_UNSET
        }

    /**
     * Seekable range start in milliseconds (window-relative).
     *
     * For live windows the live edge is `defaultPositionMs` and the DVR
     * span is `windowDurationMs`, so the earliest seekable point is
     * `edge - span` — NOT `defaultPositionMs` itself. Reporting the edge
     * as the start made every back-seek compute a target behind the real
     * window, which ExoPlayer rejects with BEHIND_LIVE_WINDOW.
     */
    val seekableStartMs: Double
        get() {
            val player = exoPlayer ?: return 0.0
            val timeline = player.currentTimeline
            if (timeline.isEmpty) return 0.0
            val w = androidx.media3.common.Timeline.Window()
            timeline.getWindow(player.currentMediaItemIndex, w)
            // Window-relative coordinates start at the window's first
            // seekable point, so 0 is the floor on both VOD and live;
            // ExoPlayer clamps residual out-of-window seeks itself, and the
            // adapter recovers BEHIND_LIVE_WINDOW if one slips through.
            return 0.0
        }

    /** Seekable range end in milliseconds — the live edge for live windows. */
    val seekableEndMs: Double
        get() {
            val player = exoPlayer ?: return cachedDurationMs
            val timeline = player.currentTimeline
            if (!timeline.isEmpty) {
                val w = androidx.media3.common.Timeline.Window()
                timeline.getWindow(player.currentMediaItemIndex, w)
                if (w.isLive) return w.defaultPositionMs.toDouble()
            }
            val dur = player.duration
            return if (dur == C.TIME_UNSET) cachedDurationMs else dur.toDouble()
        }

    // MARK: - Private: state dispatch

    private fun dispatchStateChanged(state: DecoderState) {
        callbackHandler.post {
            callbacks.onStateChanged?.invoke(state)
        }
    }

    // MARK: - Private: cached position sync

    /** Sync cached positions from ExoPlayer. Must be called on main thread. */
    private fun syncCachedPositions() {
        val player = exoPlayer ?: return
        cachedCurrentTimeMs = player.currentPosition.toDouble()
        val dur = player.duration
        cachedDurationMs = if (dur == C.TIME_UNSET) 0.0 else dur.toDouble()
        cachedBufferedPositionMs = player.bufferedPosition.toDouble()
    }

    // MARK: - Private: time updates

    private fun startTimeUpdates() {
        stopTimeUpdates()
        initPositionStreaming()
    }

    private fun stopTimeUpdates() {
        // Cancel position streaming coroutine
        positionJob?.cancel()
        positionJob = null
        
        // Remove legacy timer observer if it exists (for cleanup of old code)
        timeUpdateRunnable?.let { mainHandler.removeCallbacks(it) }
        timeUpdateRunnable = null
    }

    private fun initPositionStreaming() {
        // Cancel any existing job
        positionJob?.cancel()
        
        // Create position streaming coroutine
        positionJob = CoroutineScope(Dispatchers.Main).launch {
            // Combine multiple flows for position updates
            combine(
                // Flow that emits on player state changes
                callbackFlow {
                    val listener = object : Player.Listener {
                        override fun onPlaybackStateChanged(state: Int) {
                            trySend(exoPlayer?.currentPosition ?: 0L)
                        }
                        override fun onIsPlayingChanged(isPlaying: Boolean) {
                            trySend(exoPlayer?.currentPosition ?: 0L)
                        }
                        override fun onPositionDiscontinuity(
                            old: Player.PositionInfo,
                            new: Player.PositionInfo,
                            reason: Int
                        ) {
                            isScrubbing = reason == Player.DISCONTINUITY_REASON_SEEK
                            trySend(new.positionMs)
                        }
                        override fun onPlaybackParametersChanged(params: androidx.media3.common.PlaybackParameters) {
                            isScrubbing = params.speed > 1.1f
                            trySend(exoPlayer?.currentPosition ?: 0L)
                        }
                    }
                    exoPlayer?.addListener(listener)
                    // combine() produces nothing until every source has emitted
                    // once. This flow is created from onIsPlayingChanged, so the
                    // next listener callback may be far off or never arrive during
                    // steady playback — seed it so position starts flowing now.
                    trySend(exoPlayer?.currentPosition ?: 0L)
                    awaitClose { exoPlayer?.removeListener(listener) }
                },
                
                // Flow that emits periodically while playing
                flow {
                    while (currentCoroutineContext().isActive) {
                        if (exoPlayer?.isPlaying == true) {
                            emit(exoPlayer?.currentPosition ?: 0L)
                        }
                        // Adaptive delay based on scrubbing state
                        delay(if (isScrubbing) 50L else 500L)
                    }
                }
            ) { eventPosition, timerPosition ->
                // Use whichever position is more recent
                maxOf(eventPosition, timerPosition)
            }
            .distinctUntilChanged { old, new ->
                // Only emit if position changed by at least 50ms
                kotlin.math.abs(old - new) < 50
            }
            .collect { position ->
                handlePositionUpdate(position)
            }
        }
    }

    /**
     * Pushes a position straight to the callbacks, bypassing the streaming
     * throttle. For discontinuities that land while the position job is not
     * running — a seek while paused, most obviously.
     */
    private fun emitPositionNow(posMs: Long) {
        val player = exoPlayer ?: return
        // Every player read happens here, on the application thread. ExoPlayer
        // asserts its access thread, and callbackHandler is a different one —
        // reading inside the post below throws.
        val durMs = player.duration.takeIf { it > 0 } ?: 0L
        val isLive = isLiveStream

        lastReportedPosition = posMs
        lastPositionUpdateTime = System.currentTimeMillis()

        callbackHandler.post {
            callbacks.onTimeUpdate?.invoke(
                posMs.toDouble(),
                durMs.toDouble(),
                0.0,
                durMs.toDouble(),
                isLive
            )
        }
    }

    private suspend fun handlePositionUpdate(posMs: Long) {
        val player = exoPlayer ?: return
        
        // Smart throttling
        val now = System.currentTimeMillis()
        val minInterval = if (isScrubbing) 50L else 500L
        val timeSinceLastUpdate = now - lastPositionUpdateTime
        val positionDelta = kotlin.math.abs(posMs - lastReportedPosition)
        
        // Skip if too soon and position hasn't changed significantly
        if (timeSinceLastUpdate < minInterval && positionDelta < 100) {
            return
        }
        
        lastReportedPosition = posMs
        lastPositionUpdateTime = now
        
        // Gather metadata
        val durMs = player.duration.takeIf { it > 0 } ?: 0L
        val seekableStart = 0L
        val seekableEnd = durMs
        val isLive = isLiveStream
        
        // Update cached positions
        cachedCurrentTimeMs = posMs.toDouble()
        cachedDurationMs = durMs.toDouble()
        cachedBufferedPositionMs = player.bufferedPosition.toDouble()
        
        // Push update through callbacks (on main thread)
        withContext(Dispatchers.Main) {
            callbackHandler.post {
                callbacks.onTimeUpdate?.invoke(
                    posMs.toDouble(),
                    durMs.toDouble(),
                    seekableStart.toDouble(),
                    seekableEnd.toDouble(),
                    isLive
                )
            }
        }
    }

    // MARK: - Private: bitrate change detection

    /**
     * Check if the observed bitrate has changed and report if so.
     * Must be called on the main thread (ExoPlayer's thread).
     */
    private fun reportBitrateIfChanged() {
        val player = exoPlayer ?: return
        val bitrate = player.videoFormat?.bitrate?.toLong()
            ?: player.audioFormat?.bitrate?.toLong()
            ?: return
        if (bitrate > 0 && bitrate != lastReportedBitrate) {
            lastReportedBitrate = bitrate
            callbackHandler.post {
                callbacks.onBitrateChange?.invoke(bitrate)
            }
        }
    }

    // MARK: - Track discovery

    /**
     * Parse subtitle and audio tracks from ExoPlayer's Tracks object.
     *
     * ExoPlayer track model:
     * - Tracks contains TrackGroup entries, each with a type (C.TRACK_TYPE_TEXT, C.TRACK_TYPE_AUDIO, etc.)
     * - Each TrackGroup has multiple Format entries (one per quality/variant)
     * - For text tracks: each TrackGroup typically has one Format per subtitle track
     * - For audio tracks: each TrackGroup typically has one Format per audio language/variant
     *
     * We flatten all track groups of each type into a single indexed list.
     *
     * CEA-608/708 detection on Android:
     * - Format.sampleMimeType == "application/cea-608" or "application/cea-708"
     * - These are in-band captions embedded in the video stream
     *
     * Forced subtitles on Android:
     * - Format.selectionFlags has C.SELECTION_FLAG_FORCED bit set
     */
    private fun discoverTracks(tracks: Tracks) {
        val subtitleTracks = mutableListOf<SubtitleTrack>()
        val audioTracks = mutableListOf<AudioTrack>()
        var subtitleIdx = 0
        var audioIdx = 0

        for (group in tracks.groups) {
            when (group.type) {
                C.TRACK_TYPE_TEXT -> {
                    for (i in 0 until group.length) {
                        val format = group.getTrackFormat(i)
                        val language = format.language ?: ""
                        val label = format.label ?: ""

                        // CEA-608/708 detection via MIME type
                        val isCC = format.sampleMimeType?.let { mime ->
                            mime == "application/cea-608" || mime == "application/cea-708"
                        } ?: false

                        // Forced subtitle detection via selection flags
                        val isForced = (format.selectionFlags and C.SELECTION_FLAG_FORCED) != 0

                        subtitleTracks.add(
                            SubtitleTrack(
                                index = subtitleIdx.toDouble(),
                                language = language,
                                label = label,
                                isForced = isForced,
                                isClosedCaption = isCC
                            )
                        )
                        subtitleIdx++
                    }
                }

                C.TRACK_TYPE_AUDIO -> {
                    for (i in 0 until group.length) {
                        val format = group.getTrackFormat(i)
                        val language = format.language ?: ""
                        val label = format.label ?: ""
                        val channelCount = format.channelCount.takeIf { it != Format.NO_VALUE } ?: 0

                        audioTracks.add(
                            AudioTrack(
                                index = audioIdx.toDouble(),
                                language = language,
                                label = label,
                                channelCount = channelCount.toDouble()
                            )
                        )
                        audioIdx++
                    }
                }
            }
        }

        // Fire callback on the callback handler thread (same pattern as other decoder events)
        callbackHandler.post {
            callbacks.onTracksDiscovered?.invoke(
                subtitleTracks.toTypedArray(),
                audioTracks.toTypedArray()
            )
        }
    }

    // MARK: - Private: build Media3 MediaItem

    @OptIn(UnstableApi::class)
    private fun buildMedia3Item(
        uri: String,
        mimeType: String? = null,
        startPositionMs: Double? = null,
        endPositionMs: Double? = null,
        drmConfiguration: Media3MediaItem.DrmConfiguration? = null,
        title: String? = null,
        artist: String? = null,
        album: String? = null,
        artworkUri: String? = null
    ): Media3MediaItem {
        val builder = Media3MediaItem.Builder()
            .setUri(Uri.parse(uri))

        mimeType?.let { builder.setMimeType(it) }

        // Clipping
        if (startPositionMs != null || endPositionMs != null) {
            val clipping = Media3MediaItem.ClippingConfiguration.Builder()
            startPositionMs?.let { clipping.setStartPositionMs(it.toLong()) }
            endPositionMs?.let { clipping.setEndPositionMs(it.toLong()) }
            builder.setClippingConfiguration(clipping.build())
        }

        // DRM configuration provided by pipeline DRM interceptor
        drmConfiguration?.let { builder.setDrmConfiguration(it) }

        // Metadata (for MediaSession/notification)
        val metadata = MediaMetadata.Builder()
        title?.let { metadata.setTitle(it) }
        artist?.let { metadata.setArtist(it) }
        album?.let { metadata.setAlbumTitle(it) }
        artworkUri?.let { metadata.setArtworkUri(Uri.parse(it)) }
        builder.setMediaMetadata(metadata.build())

        return builder.build()
    }

    // ─── Track Selection ─────────────────────────────────────────────
    //
    // The policies below are what AUTO/DISABLED/LANGUAGE/INDEX *mean* on
    // this decoder; the engine only forwards the JS-facing selection.

    override fun handleSelectVideoTrack(selection: VideoTrackSelection) {
        mainHandler.post {
            val exo = exoPlayer ?: return@post
            when (selection.type) {
                VideoTrackSelectionType.AUTO -> {
                    exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                        .setMaxVideoSize(Int.MAX_VALUE, Int.MAX_VALUE)
                        .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, false)
                        .clearOverridesOfType(C.TRACK_TYPE_VIDEO)
                        .build()
                }
                VideoTrackSelectionType.DISABLED -> {
                    exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, true)
                        .build()
                }
                VideoTrackSelectionType.RESOLUTION -> {
                    val height = selection.value?.toInt() ?: 0
                    exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, false)
                        .clearOverridesOfType(C.TRACK_TYPE_VIDEO)
                        .setMaxVideoSize(Int.MAX_VALUE, height)
                        .build()
                }
                VideoTrackSelectionType.INDEX -> {
                    val flatIndex = selection.value?.toInt() ?: 0
                    applyOverride(exo, C.TRACK_TYPE_VIDEO, flatIndex)
                }
            }
        }
    }

    override fun handleSelectSubtitleTrack(selection: SubtitleTrackSelection) {
        mainHandler.post {
            val exo = exoPlayer ?: return@post
            when (selection.type) {
                SubtitleTrackSelectionType.AUTO -> {
                    exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                        .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                        .build()
                }
                SubtitleTrackSelectionType.DISABLED -> {
                    exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                        .build()
                }
                SubtitleTrackSelectionType.LANGUAGE -> {
                    val lang = selection.value ?: return@post
                    exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                        .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                        .setPreferredTextLanguage(lang)
                        .build()
                }
                SubtitleTrackSelectionType.INDEX -> {
                    val flatIndex = selection.value?.toIntOrNull() ?: 0
                    applyOverride(exo, C.TRACK_TYPE_TEXT, flatIndex)
                }
            }
        }
    }

    override fun handleSelectAudioTrack(selection: AudioTrackSelection) {
        mainHandler.post {
            val exo = exoPlayer ?: return@post
            when (selection.type) {
                AudioTrackSelectionType.AUTO -> {
                    exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
                        .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
                        .setPreferredAudioLanguage(null)
                        .build()
                }
                AudioTrackSelectionType.LANGUAGE -> {
                    val lang = selection.value ?: return@post
                    exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
                        .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
                        .setPreferredAudioLanguage(lang)
                        .build()
                }
                AudioTrackSelectionType.INDEX -> {
                    val flatIndex = selection.value?.toIntOrNull() ?: 0
                    applyOverride(exo, C.TRACK_TYPE_AUDIO, flatIndex)
                }
            }
        }
    }

    private fun applyOverride(exo: ExoPlayer, trackType: @C.TrackType Int, flatIndex: Int) {
        val resolved = findTrackByFlatIndex(exo, trackType, flatIndex) ?: return
        val (group, trackIndex) = resolved
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(trackType, false)
            .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, trackIndex))
            .build()
    }

    private fun findTrackByFlatIndex(exo: ExoPlayer, trackType: @C.TrackType Int, flatIndex: Int): Pair<Tracks.Group, Int>? {
        var remaining = flatIndex
        for (group in exo.currentTracks.groups) {
            if (group.type != trackType) continue
            if (remaining < group.length) return Pair(group, remaining)
            remaining -= group.length
        }
        return null
    }
}
