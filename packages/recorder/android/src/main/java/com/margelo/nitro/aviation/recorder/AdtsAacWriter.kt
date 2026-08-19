package com.margelo.nitro.aviation.recorder

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import java.io.File
import java.security.MessageDigest

/**
 * AAC encoded at capture time and framed as ADTS.
 *
 * ADTS is the default because it is the only container both platforms can
 * write and read, and because a truncated ADTS file is a shorter recording
 * rather than an unplayable one. The header layout here is byte-identical to
 * ADTSAACWriter.swift.
 */
internal class AdtsAacWriter(
    override val destination: File,
    private val sampleRate: Int,
    private val channels: Int,
    bitrate: Int
) : RecordingWriter {

    private companion object {
        val SAMPLE_RATES = intArrayOf(
            96000, 88200, 64000, 48000, 44100, 32000,
            24000, 22050, 16000, 12000, 11025, 8000, 7350
        )
        const val DEQUEUE_TIMEOUT_US = 10_000L
        const val FRAMES_BETWEEN_FLUSHES = 43
    }

    override var bytesWritten: Long = 0
        private set

    private val rateIndex = SAMPLE_RATES.indexOf(sampleRate).also {
        if (it < 0) throw RecorderErrors.unsupportedFormat(sampleRate, channels)
    }
    private val codec: MediaCodec
    private val stream = partFile.also { it.parentFile?.mkdirs() }.outputStream().buffered()
    private val digest = MessageDigest.getInstance("SHA-256")
    private val bufferInfo = MediaCodec.BufferInfo()
    private var presentationUs = 0L
    private var framesSinceFlush = 0

    init {
        val format = MediaFormat.createAudioFormat(
            MediaFormat.MIMETYPE_AUDIO_AAC, sampleRate, channels
        ).apply {
            setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
            setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
            setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 64 * 1024)
        }

        codec = try {
            MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC).apply {
                configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
                start()
            }
        } catch (error: Exception) {
            runCatching { stream.close() }
            throw RecorderErrors.io(error.message ?: "AAC encoder unavailable")
        }
    }

    override fun write(samples: ShortArray, frameCount: Int) {
        val index = codec.dequeueInputBuffer(DEQUEUE_TIMEOUT_US)
        if (index >= 0) {
            val input = codec.getInputBuffer(index) ?: return
            input.clear()
            input.asShortBuffer().put(samples, 0, frameCount * channels)
            codec.queueInputBuffer(index, 0, frameCount * channels * 2, presentationUs, 0)
            presentationUs += frameCount * 1_000_000L / sampleRate
        }
        drain(endOfStream = false)
    }

    override fun finish(): WriterResult {
        try {
            // The encoder holds a tail of buffered frames; without draining on
            // end-of-stream the last packets never reach the file.
            val index = codec.dequeueInputBuffer(DEQUEUE_TIMEOUT_US)
            if (index >= 0) {
                codec.queueInputBuffer(
                    index, 0, 0, presentationUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM
                )
            }
            drain(endOfStream = true)
            stream.flush()
        } finally {
            // MediaCodec instances are process-scarce: release even when the
            // drain throws, or the next start() cannot allocate an encoder.
            runCatching { codec.stop() }
            runCatching { codec.release() }
            runCatching { stream.close() }
        }

        val part = partFile
        destination.delete()
        if (!part.renameTo(destination)) {
            throw RecorderErrors.io("could not finalize ${destination.name}")
        }

        val hash = digest.digest().joinToString("") { "%02x".format(it) }
        return WriterResult(destination, bytesWritten, hash)
    }

    override fun discard() {
        runCatching { codec.stop() }
        runCatching { codec.release() }
        runCatching { stream.close() }
        runCatching { partFile.delete() }
    }

    private fun drain(endOfStream: Boolean) {
        while (true) {
            val index = codec.dequeueOutputBuffer(
                bufferInfo, if (endOfStream) DEQUEUE_TIMEOUT_US else 0
            )

            when {
                index == MediaCodec.INFO_TRY_AGAIN_LATER -> return
                index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> continue
                index < 0 -> continue
            }

            // The codec-config blob is the ASC, which ADTS carries in its own
            // header instead. Dropping it keeps the stream pure ADTS frames.
            val isConfig = bufferInfo.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0
            if (!isConfig && bufferInfo.size > 0) {
                val output = codec.getOutputBuffer(index)
                if (output != null) {
                    output.position(bufferInfo.offset)
                    output.limit(bufferInfo.offset + bufferInfo.size)
                    val frame = ByteArray(7 + bufferInfo.size)
                    adtsHeader(bufferInfo.size).copyInto(frame)
                    output.get(frame, 7, bufferInfo.size)

                    stream.write(frame)
                    digest.update(frame)
                    bytesWritten += frame.size

                    if (++framesSinceFlush >= FRAMES_BETWEEN_FLUSHES) {
                        stream.flush()
                        framesSinceFlush = 0
                    }
                }
            }

            val done = bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
            codec.releaseOutputBuffer(index, false)
            if (done) return
        }
    }

    private fun adtsHeader(payloadLength: Int): ByteArray {
        val frameLength = payloadLength + 7
        return byteArrayOf(
            0xFF.toByte(),
            0xF1.toByte(), // MPEG-4, no CRC
            (((1 shl 6) or (rateIndex shl 2) or ((channels shr 2) and 0x1))).toByte(), // AAC-LC
            ((((channels and 0x3) shl 6) or ((frameLength shr 11) and 0x3))).toByte(),
            (((frameLength shr 3) and 0xFF)).toByte(),
            ((((frameLength and 0x7) shl 5) or 0x1F)).toByte(),
            0xFC.toByte()
        )
    }
}
