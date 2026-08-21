package com.margelo.nitro.aviation.bridge

/**
 * A single-slot reference whose current owner is the only caller allowed to
 * take it away: two plugin packages cannot strip each other's command guard
 * or playback output, and clearing with a foreign owner is a no-op rather
 * than a silent steal. Mirrors the iOS installX(owner:)/clearX(owner:)
 * contract (`ios/bridge/HybridPlaybackEngine+Access.swift`).
 */
class OwnerKeyedSlot<T : Any> {
    private var owner: Any? = null
    private var value: T? = null

    fun set(owner: Any, value: T) {
        synchronized(this) {
            this.owner = owner
            this.value = value
        }
    }

    /** Returns the removed value, or null when [caller] does not own the slot. */
    fun clear(caller: Any): T? {
        synchronized(this) {
            if (owner !== caller) return null
            val removed = value
            owner = null
            value = null
            return removed
        }
    }

    fun get(): T? = synchronized(this) { value }
}
