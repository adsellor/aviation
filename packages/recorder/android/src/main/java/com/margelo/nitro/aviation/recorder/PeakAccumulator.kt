package com.margelo.nitro.aviation.recorder

import kotlin.math.min
import kotlin.math.sqrt

/** Builds the RMS envelope during capture so nothing decodes the file later. */
internal class PeakAccumulator(sampleRate: Int, peaksPerSecond: Int, channels: Int) {
    /**
     * Counted in samples, not frames: append is fed interleaved data, so a
     * bucket has to span `channels` samples per frame to stay time-based.
     */
    private val samplesPerBucket =
        maxOf(sampleRate / maxOf(peaksPerSecond, 1), 1) * maxOf(channels, 1)
    private var bucketSamples = 0
    private var bucketSum = 0.0
    private val peaks = ArrayList<Byte>(peaksPerSecond * 600)

    var lastLevel = 0f
        private set

    fun append(samples: FloatArray, count: Int) {
        for (index in 0 until count) {
            val sample = samples[index]
            bucketSum += (sample * sample).toDouble()
            bucketSamples++
            if (bucketSamples == samplesPerBucket) flushBucket()
        }
    }

    fun finish(): ByteArray {
        if (bucketSamples > 0) flushBucket()
        return peaks.toByteArray()
    }

    private fun flushBucket() {
        val rms = sqrt(bucketSum / bucketSamples).toFloat()
        lastLevel = min(if (rms.isNaN()) 0f else rms, 1f)
        peaks.add((lastLevel * 255).toInt().toByte())
        bucketSum = 0.0
        bucketSamples = 0
    }
}
