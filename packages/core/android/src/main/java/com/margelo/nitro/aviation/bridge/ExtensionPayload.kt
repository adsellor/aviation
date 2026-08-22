package com.margelo.nitro.aviation.bridge

/**
 * Typed core fields of one coordinator domain event, marshalled from JNI.
 */
internal data class DomainEventData(
    val type: Int,
    val oldState: Int,
    val newState: Int,
    val posCurrentMs: Long,
    val posDurationMs: Long,
    val posSeekableStartMs: Long,
    val posSeekableEndMs: Long,
    val posIsLive: Boolean,
    val itemSource: Int,
    val queueIndex: Int,
    val errorMessage: String,
    val errorCode: String,
    val rate: Double,
    val volume: Double,
    val muted: Boolean,
    val videoBitrateBps: Long,
    val audioBitrateBps: Long,
    val interruptionBegan: Boolean,
    val interruptionShouldResume: Boolean,
    val interruptionPolicy: Int,
)

/**
 * The adapter-layer EXTENSION slot of a domain event, decoded per [ExtCodes].
 *
 * Slot conventions are documented in aviation_extension_events.h and pinned
 * by crossLanguageParity.test.ts; both platform bridges must encode/decode
 * identically.
 */
internal data class ExtensionEventData(
    val code: Int,
    val flags: Int,
    val values: LongArray,
    val text: String,
    val detail: String,
    val aux: String,
) {
    fun value(slot: Int): Long = values.getOrElse(slot) { 0L }

    companion object {
        // Slot indices — must match aviation_extension_events.h.
        const val V0 = 0
        const val V1 = 1
        const val V2 = 2
        const val V3 = 3
        const val V4 = 4
        const val V5 = 5
        const val V6 = 6
        const val V7 = 7

        const val FLAG_AD_SKIPPABLE = 1
    }
}
