package com.margelo.nitro.aviation.recorder

internal object PcmConvert {

    const val BYTES_PER_INT16 = 2
    const val BYTES_PER_FLOAT32 = 4

    fun bytesPerSample(encoding: RecorderEncoding): Int =
        if (encoding == RecorderEncoding.INT16) BYTES_PER_INT16 else BYTES_PER_FLOAT32

    fun toInt16(sample: Float): Short =
        (maxOf(-1f, minOf(1f, sample)) * 32767f).toInt().toShort()

    fun alignedSampleCapacity(bufferBytes: Int, bytesPerSample: Int, channels: Int): Int {
        if (bufferBytes <= 0 || bytesPerSample <= 0 || channels <= 0) return 0
        return (bufferBytes / bytesPerSample) / channels * channels
    }
}
