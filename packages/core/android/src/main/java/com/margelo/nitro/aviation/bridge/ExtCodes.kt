package com.margelo.nitro.aviation.bridge

// Generated from cpp/core/aviation_extension_events.h by scripts/generate-domain-events.mjs.
// Do not edit by hand; add the code to the header and regenerate.

/**
 * Adapter-layer feature telemetry codes — the Kotlin mirror of
 * AviationExtensionCode in aviation_extension_events.h. The engine bridge
 * decodes these into the JS ad/cache/preload/ttff payload shapes.
 */
object ExtCodes {
    const val AD_BREAK_STARTED = 0
    const val AD_BREAK_ENDED = 1
    const val AD_STARTED = 2
    const val AD_COMPLETED = 3
    const val AD_PROGRESS = 4
    const val AD_SKIPPED = 5
    const val AD_TAPPED = 6
    const val AD_ERROR = 7
    const val AD_BUFFERING = 8
    const val ALL_ADS_COMPLETED = 9
    const val CACHE_HIT = 10
    const val CACHE_MISS = 11
    const val PRELOAD_STARTED = 12
    const val PRELOAD_COMPLETED = 13
    const val TTFF = 14
}
