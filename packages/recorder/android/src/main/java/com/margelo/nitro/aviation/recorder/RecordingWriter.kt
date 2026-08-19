package com.margelo.nitro.aviation.recorder

import java.io.File
import java.security.MessageDigest

internal data class WriterResult(
    val file: File,
    val byteSize: Long,
    val contentHash: String
)

/**
 * A sink for captured PCM. Implementations write to `<file>.part` and rename on
 * finish(), so a file at the destination is complete or absent — never half.
 */
internal interface RecordingWriter {
    val destination: File
    val bytesWritten: Long

    /** [samples] holds [frameCount] interleaved 16-bit frames. */
    fun write(samples: ShortArray, frameCount: Int)
    fun finish(): WriterResult
    fun discard()
}

internal val RecordingWriter.partFile: File get() = File(destination.path + ".part")

internal fun hexDigestOf(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { stream ->
        val chunk = ByteArray(1 shl 20)
        while (true) {
            val read = stream.read(chunk)
            if (read <= 0) break
            digest.update(chunk, 0, read)
        }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
}

/**
 * LPCM into a WAV container. Android has no CAF muxer, so `caf` falls back
 * here — the iOS-only option is documented as such in the spec.
 */
internal class WavFileWriter(
    override val destination: File,
    private val sampleRate: Int,
    private val channels: Int
) : RecordingWriter {
    override var bytesWritten: Long = 0
        private set

    private val stream = partFile.also { it.parentFile?.mkdirs() }.outputStream().buffered()

    init {
        // Length fields are patched in finish(); a truncated file still carries
        // a readable header.
        stream.write(wavHeader(0))
    }

    override fun write(samples: ShortArray, frameCount: Int) {
        val bytes = ByteArray(frameCount * channels * 2)
        for (i in 0 until frameCount * channels) {
            val value = samples[i].toInt()
            bytes[i * 2] = (value and 0xFF).toByte()
            bytes[i * 2 + 1] = ((value shr 8) and 0xFF).toByte()
        }
        stream.write(bytes)
        bytesWritten += bytes.size
    }

    override fun finish(): WriterResult {
        try {
            stream.flush()
        } finally {
            runCatching { stream.close() }
        }

        val part = partFile
        java.io.RandomAccessFile(part, "rw").use { raf ->
            raf.seek(0)
            raf.write(wavHeader(bytesWritten.toInt()))
        }

        destination.delete()
        if (!part.renameTo(destination)) throw RecorderErrors.io("could not finalize ${destination.name}")

        return WriterResult(destination, destination.length(), hexDigestOf(destination))
    }

    override fun discard() {
        runCatching { stream.close() }
        runCatching { partFile.delete() }
    }

    private fun wavHeader(dataBytes: Int): ByteArray {
        val byteRate = sampleRate * channels * 2
        val buffer = java.nio.ByteBuffer.allocate(44).order(java.nio.ByteOrder.LITTLE_ENDIAN)
        buffer.put("RIFF".toByteArray())
        buffer.putInt(36 + dataBytes)
        buffer.put("WAVE".toByteArray())
        buffer.put("fmt ".toByteArray())
        buffer.putInt(16)
        buffer.putShort(1)
        buffer.putShort(channels.toShort())
        buffer.putInt(sampleRate)
        buffer.putInt(byteRate)
        buffer.putShort((channels * 2).toShort())
        buffer.putShort(16)
        buffer.put("data".toByteArray())
        buffer.putInt(dataBytes)
        return buffer.array()
    }
}
