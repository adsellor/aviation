package com.margelo.nitro.aviation.recorder

/**
 * Fixed-capacity history of the most recently captured frames, sized once at
 * start. The capture thread writes; readFrames on the JS thread reads.
 *
 * The iOS counterpart is FrameRing.swift. Same trade: a short lock rather than
 * lock-free indices, because the critical section is a bounded array copy and
 * the capture loop is not a realtime callback.
 */
internal class FrameRing(capacity: Int) {
    private val capacity = if (capacity > 0) capacity else 1
    private val storage = FloatArray(this.capacity)
    private var writeIndex = 0
    private var written = 0
    private var hasReader = false
    private val lock = Any()

    @Volatile var overruns = 0
        private set

    fun write(source: FloatArray, count: Int) {
        if (count <= 0) return

        synchronized(lock) {
            val dropped = maxOf(0, count - capacity)
            val overwritten = maxOf(0, written + minOf(count, capacity) - capacity)
            if (hasReader && (dropped > 0 || overwritten > 0)) overruns++

            var remaining = count - dropped
            var readCursor = dropped

            while (remaining > 0) {
                val chunk = minOf(capacity - writeIndex, remaining)
                System.arraycopy(source, readCursor, storage, writeIndex, chunk)
                writeIndex = (writeIndex + chunk) % capacity
                readCursor += chunk
                remaining -= chunk
            }

            written = minOf(written + count - dropped, capacity)
        }
    }

    /** Copies the newest frames into [destination], newest last. */
    fun read(destination: FloatArray, destinationCapacity: Int): Int = synchronized(lock) {
        hasReader = true
        val count = minOf(written, destinationCapacity)
        if (count <= 0) return 0

        var start = writeIndex - count
        if (start < 0) start += capacity

        val firstChunk = minOf(count, capacity - start)
        System.arraycopy(storage, start, destination, 0, firstChunk)
        if (firstChunk < count) {
            System.arraycopy(storage, 0, destination, firstChunk, count - firstChunk)
        }

        written -= count
        return count
    }
}
