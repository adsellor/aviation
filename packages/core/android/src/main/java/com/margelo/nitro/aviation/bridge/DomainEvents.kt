package com.margelo.nitro.aviation.bridge

// Generated from cpp/core/aviation_types.h by scripts/generate-domain-events.mjs.
// Do not edit by hand; add the event to the header and regenerate.

/**
 * Domain-event vocabulary shared by the engine's fan-out switch, the generic
 * JS forwarder, and native sidecars. The JS-side union lives in
 * packages/core/src/specs/types.nitro.ts and must stay name-compatible;
 * a bun test asserts the two agree by re-parsing the header.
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
    const val AD_BREAK_STARTED = 12
    const val AD_BREAK_ENDED = 13
    const val AD_STARTED = 14
    const val AD_COMPLETED = 15
    const val AD_PROGRESS = 16
    const val AD_SKIPPED = 17
    const val AD_TAPPED = 18
    const val AD_ERROR = 19
    const val AD_BUFFERING = 20
    const val ALL_ADS_COMPLETED = 21
    const val CACHE_HIT = 22
    const val CACHE_MISS = 23
    const val PRELOAD_STARTED = 24
    const val PRELOAD_COMPLETED = 25
    const val TTFF = 26
    const val BITRATE_CHANGED = 27
    const val INTERRUPTION = 28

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
            12 -> "adBreakStarted"
            13 -> "adBreakEnded"
            14 -> "adStarted"
            15 -> "adCompleted"
            16 -> "adProgress"
            17 -> "adSkipped"
            18 -> "adTapped"
            19 -> "adError"
            20 -> "adBuffering"
            21 -> "allAdsCompleted"
            22 -> "cacheHit"
            23 -> "cacheMiss"
            24 -> "preloadStarted"
            25 -> "preloadCompleted"
            26 -> "ttff"
            27 -> "bitrateChanged"
            28 -> "interruption"
        else -> null
    }
}
