package com.margelo.nitro.aviation.recorder

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class FrameRingTest {

    private fun ringOf(capacity: Int) = FrameRing(capacity)

    @Test
    fun `reads back what was written newest last`() {
        val ring = ringOf(8)
        ring.write(floatArrayOf(1f, 2f, 3f), 3)

        val out = FloatArray(8)
        assertEquals(3, ring.read(out, 8))
        assertArrayEquals(floatArrayOf(1f, 2f, 3f), out.copyOf(3), 0f)
    }

    @Test
    fun `read drains so a second read returns nothing new`() {
        val ring = ringOf(8)
        ring.write(floatArrayOf(1f, 2f), 2)

        val out = FloatArray(8)
        assertEquals(2, ring.read(out, 8))
        assertEquals(0, ring.read(out, 8))
    }

    @Test
    fun `writes wrap around the ring and keep the newest samples`() {
        val ring = ringOf(4)
        ring.write(floatArrayOf(1f, 2f, 3f), 3)
        ring.write(floatArrayOf(4f, 5f), 2)

        val out = FloatArray(4)
        assertEquals(4, ring.read(out, 4))
        assertArrayEquals(floatArrayOf(2f, 3f, 4f, 5f), out, 0f)
    }

    @Test
    fun `no reader means overwriting is not counted as an overrun`() {
        val ring = ringOf(4)
        repeat(10) { ring.write(floatArrayOf(1f, 2f, 3f, 4f), 4) }

        assertEquals(0, ring.overruns)
    }

    @Test
    fun `overwriting unread samples after a read is counted`() {
        val ring = ringOf(4)
        ring.write(floatArrayOf(1f, 2f), 2)

        val out = FloatArray(4)
        ring.read(out, 4)
        assertEquals(0, ring.overruns)

        ring.write(floatArrayOf(1f, 2f, 3f, 4f), 4)
        ring.write(floatArrayOf(5f, 6f, 7f, 8f), 4)
        assertEquals(1, ring.overruns)
    }

    @Test
    fun `a write larger than the whole ring counts as an overrun`() {
        val ring = ringOf(4)
        val out = FloatArray(4)
        ring.write(floatArrayOf(1f), 1)
        ring.read(out, 4)

        ring.write(floatArrayOf(1f, 2f, 3f, 4f, 5f, 6f), 6)
        assertEquals(1, ring.overruns)

        assertEquals(4, ring.read(out, 4))
        assertArrayEquals(floatArrayOf(3f, 4f, 5f, 6f), out, 0f)
    }

    @Test
    fun `a consumer that keeps up never overruns`() {
        val ring = ringOf(8)
        val out = FloatArray(8)
        ring.read(out, 8)

        repeat(20) {
            ring.write(floatArrayOf(1f, 2f, 3f, 4f), 4)
            assertEquals(4, ring.read(out, 8))
        }
        assertEquals(0, ring.overruns)
    }
}
