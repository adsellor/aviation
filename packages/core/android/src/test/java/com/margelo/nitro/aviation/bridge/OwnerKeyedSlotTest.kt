package com.margelo.nitro.aviation.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Owner-keying is what stops two plugin packages — IMA and the recorder,
 * say — from stripping each other's command guard or playback output.
 * Clearing with a foreign owner must be a no-op, never a silent steal.
 */
class OwnerKeyedSlotTest {

    @Test
    fun `set then get returns the value`() {
        val slot = OwnerKeyedSlot<String>()
        val owner = Any()

        slot.set(owner, "guard")

        assertEquals("guard", slot.get())
    }

    @Test
    fun `the owner can clear its own slot`() {
        val slot = OwnerKeyedSlot<String>()
        val owner = Any()
        slot.set(owner, "guard")

        assertEquals("guard", slot.clear(owner))
        assertNull(slot.get())
    }

    @Test
    fun `clearing with a foreign owner is a no-op`() {
        val slot = OwnerKeyedSlot<String>()
        val owner = Any()
        val foreign = Any()
        slot.set(owner, "guard")

        assertNull(slot.clear(foreign))
        assertEquals("guard", slot.get())
    }

    @Test
    fun `reinstall replaces owner and value`() {
        val slot = OwnerKeyedSlot<String>()
        val first = Any()
        val second = Any()
        slot.set(first, "a")
        slot.set(second, "b")

        assertNull(slot.clear(first))
        assertEquals("b", slot.clear(second))
    }

    @Test
    fun `clear on an empty slot is a no-op for anyone`() {
        val slot = OwnerKeyedSlot<String>()

        assertNull(slot.clear(Any()))
        assertNull(slot.get())
    }
}
