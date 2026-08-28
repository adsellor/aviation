package com.margelo.nitro.aviation.recorder

import org.junit.Assert.assertEquals
import org.junit.Test

class PcmConvertTest {

    @Test
    fun `int16 encoding is two bytes per sample and float32 is four`() {
        assertEquals(2, PcmConvert.bytesPerSample(RecorderEncoding.INT16))
        assertEquals(4, PcmConvert.bytesPerSample(RecorderEncoding.FLOAT32))
    }

    @Test
    fun `full scale floats map to full scale int16`() {
        assertEquals(32767.toShort(), PcmConvert.toInt16(1f))
        assertEquals((-32767).toShort(), PcmConvert.toInt16(-1f))
        assertEquals(0.toShort(), PcmConvert.toInt16(0f))
    }

    @Test
    fun `out of range input saturates instead of wrapping`() {
        assertEquals(32767.toShort(), PcmConvert.toInt16(1.5f))
        assertEquals((-32767).toShort(), PcmConvert.toInt16(-1.5f))
        assertEquals(32767.toShort(), PcmConvert.toInt16(Float.POSITIVE_INFINITY))
        assertEquals((-32767).toShort(), PcmConvert.toInt16(Float.NEGATIVE_INFINITY))
    }

    @Test
    fun `nan does not wrap to a negative sample`() {
        val converted = PcmConvert.toInt16(Float.NaN)
        assertEquals(true, converted >= 0)
    }

    @Test
    fun `half scale round trips within one lsb`() {
        assertEquals(16383.toShort(), PcmConvert.toInt16(0.5f))
        assertEquals((-16383).toShort(), PcmConvert.toInt16(-0.5f))
    }

    @Test
    fun `int16 fits twice the frames of float32 in the same buffer`() {
        val bytes = 4096
        assertEquals(2048, PcmConvert.alignedSampleCapacity(bytes, 2, 1))
        assertEquals(1024, PcmConvert.alignedSampleCapacity(bytes, 4, 1))
    }

    @Test
    fun `capacity is rounded down to whole interleaved frames`() {
        assertEquals(1022, PcmConvert.alignedSampleCapacity(2046, 2, 2))
        assertEquals(510, PcmConvert.alignedSampleCapacity(2046, 4, 2))
    }

    @Test
    fun `a buffer too small for one frame yields no capacity`() {
        assertEquals(0, PcmConvert.alignedSampleCapacity(2, 2, 2))
        assertEquals(0, PcmConvert.alignedSampleCapacity(0, 2, 1))
        assertEquals(0, PcmConvert.alignedSampleCapacity(-1, 2, 1))
    }
}
