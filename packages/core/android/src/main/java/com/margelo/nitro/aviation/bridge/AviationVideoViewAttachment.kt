package com.margelo.nitro.aviation.bridge

import android.view.ViewGroup
import com.margelo.nitro.aviation.adapters.ExoPlayerDecoderAdapter

/**
 * Per-engine attachment passed to VideoView sidecars such as IMA.
 * Adds the rendering surface, the decoder pipeline seam, and the ad hooks
 * to the engine-scoped base. Mirrors iOS AviationVideoViewAttachment
 * (`ios/bridge/AviationEngineRegistry.h`).
 *
 * [decoderAdapter] is the deliberate ads integration point: its
 * playerBuilderCustomizer / mediaItemTransformer / onPlayerReady hooks are
 * applied before the lazily built ExoPlayer, and `exoPlayer` is null until
 * the first load builds it.
 */
class AviationVideoViewAttachment internal constructor(
    engineId: String,
    engine: HybridPlaybackEngine,
    val container: ViewGroup,
    val decoderAdapter: ExoPlayerDecoderAdapter,
    adTagUrl: String
) : AviationEngineAttachment(engineId, engine) {

    var adTagUrl: String = adTagUrl
        internal set

    fun contentPauseRequested() {
        engine.contentPauseRequested()
    }

    fun contentResumeRequested() {
        engine.contentResumeRequested()
    }

    /** Plays through the engine pipeline so command guards and outputs apply. */
    fun transportPlay() {
        engine.play()
    }

    fun emitAdDomainEvent(
        type: Int,
        breakIndex: Int,
        breakTimeMs: Double,
        totalAdsInBreak: Int,
        adId: String?,
        title: String?,
        durationMs: Double,
        currentMs: Double,
        adIndexInBreak: Int,
        adTotalAdsInBreak: Int,
        isSkippable: Boolean,
        skipOffsetMs: Double,
        errorMessage: String?
    ) {
        engine.emitAdDomainEvent(
            type = type,
            breakIndex = breakIndex,
            breakTimeMs = breakTimeMs,
            totalAdsInBreak = totalAdsInBreak,
            adId = adId,
            title = title,
            durationMs = durationMs,
            currentMs = currentMs,
            adIndexInBreak = adIndexInBreak,
            adTotalAdsInBreak = adTotalAdsInBreak,
            isSkippable = isSkippable,
            skipOffsetMs = skipOffsetMs,
            errorMessage = errorMessage
        )
    }
}
