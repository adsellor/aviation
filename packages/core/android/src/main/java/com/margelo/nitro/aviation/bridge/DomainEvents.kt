package com.margelo.nitro.aviation.bridge

// Generated from cpp/core/aviation_types.h by scripts/generate-domain-events.mjs.
// Do not edit by hand; add the event to the header and regenerate.

/**
 * Core domain-event vocabulary shared by the engine's fan-out switch, the
 * generic JS forwarder, and native sidecars. The JS-side union lives in
 * packages/core/src/specs/types.nitro.ts and must stay name-compatible;
 * a bun test asserts the two agree by re-parsing the header.
 *
 * Adapter-layer feature telemetry rides under [EXTENSION] and is decoded
 * per [ExtCodes]; it intentionally has no direct JS type name.
 */
object DomainEvents {
    const val STATE_CHANGED = 0
    const val POSITION_UPDATED = 1
    const val BUFFERING_STARTED = 2
    const val BUFFERING_ENDED = 3
    const val CURRENT_ITEM_CHANGED = 4
    const val PLAYBACK_ENDED = 5
    const val QUEUE_END = 6
    const val QUEUE_ITEM_CHANGED = 7
    const val ERROR_OCCURRED = 8
    const val RATE_CHANGED = 9
    const val VOLUME_CHANGED = 10
    const val MUTED_CHANGED = 11
    const val BITRATE_CHANGED = 12
    const val INTERRUPTION = 13
    const val EXTENSION = 14

    /** camelCase name used on the JS surface, or null for unknown types. */
    fun jsName(type: Int): String? = when (type) {
            0 -> "stateChanged"
            1 -> "positionUpdated"
            2 -> "bufferingStarted"
            3 -> "bufferingEnded"
            4 -> "currentItemChanged"
            5 -> "playbackEnded"
            6 -> "queueEnd"
            7 -> "queueItemChanged"
            8 -> "errorOccurred"
            9 -> "rateChanged"
            10 -> "volumeChanged"
            11 -> "mutedChanged"
            12 -> "bitrateChanged"
            13 -> "interruption"
            14 -> null // EXTENSION — decoded per ExtCodes
        else -> null
    }
}
