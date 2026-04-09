package com.margelo.nitro.aviation.ima.bridge

import android.content.Context
import android.util.Log
import androidx.annotation.Keep
import androidx.annotation.OptIn
import androidx.media3.common.AdViewProvider
import androidx.media3.common.util.UnstableApi
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.aviation.ima.AdBreakInfo
import com.margelo.nitro.aviation.ima.AdInfo
import com.margelo.nitro.aviation.ima.AdsConfig
import com.margelo.nitro.aviation.ima.HybridIMAdsControllerSpec
import com.margelo.nitro.aviation.bridge.HybridPlaybackEngine
import com.margelo.nitro.aviation.bridge.PlaybackCoordinatorJNI
import com.margelo.nitro.aviation.adapters.ExoPlayerDecoderAdapter
import com.margelo.nitro.aviation.AviationVideoViewPluginRegistry
import com.margelo.nitro.aviation.bridge.CommandGuard
import com.margelo.nitro.aviation.ima.adapters.IMAAdAdapter
import com.margelo.nitro.aviation.ima.adapters.IMACommandInterceptor
import com.margelo.nitro.aviation.ima.adapters.IMAVideoViewPlugin
import com.margelo.nitro.NitroModules.Promise

private const val TAG = "Aviation.IMA.Controller"

@DoNotStrip
@Keep
@OptIn(UnstableApi::class)
class HybridIMAdsController(private val context: Context) : HybridIMAdsControllerSpec() {

    companion object {
        // Most-recently-created controller, looked up by HybridIMAdsVideoView.attachEngine()
        // to avoid cross-package HybridObject passing.
        @JvmStatic
        var current: HybridIMAdsController? = null
            internal set
    }

    override val memorySize: Long get() = 256L

    // MARK: - Adapter

    val adapter = IMAAdAdapter(context)

    var videoViewPlugin: IMAVideoViewPlugin? = null
    private var commandInterceptor: IMACommandInterceptor? = null
    private var adStateUnsub: (() -> Unit)? = null

    // MARK: - Promise tracking for async ad requests

    private var adRequestPromise: Promise<Unit>? = null

    // MARK: - State

    override val isPlayingAd: Boolean get() = adapter.isPlayingAd

    override val currentAdBreakInfo: AdBreakInfo?
        get() {
            val snap = adapter.currentAdBreakInfo ?: return null
            return AdBreakInfo(
                breakIndex = snap.breakIndex.toDouble(),
                breakTimeMs = snap.breakTimeMs,
                totalAdsInBreak = snap.totalAdsInBreak.toDouble()
            )
        }

    override val currentAdInfo: AdInfo?
        get() {
            val snap = adapter.currentAdInfo ?: return null
            return AdInfo(
                adId = snap.adId,
                title = snap.title,
                durationMs = snap.durationMs,
                currentMs = snap.currentMs,
                adIndexInBreak = snap.adIndexInBreak.toDouble(),
                totalAdsInBreak = snap.totalAdsInBreak.toDouble(),
                isSkippable = snap.isSkippable,
                skipOffsetMs = snap.skipOffsetMs
            )
        }

    // MARK: - Configuration

    override fun configure(config: AdsConfig) {
        adapter.setConfig(
            adTagUrl = config.adTagUrl,
            enablePreroll = config.enablePreroll ?: true,
            enablePostroll = config.enablePostroll ?: true,
            language = config.language,
        )

        config.cuePoints?.forEach { cp ->
            adapter.addCuePoint(cp.timeMs, cp.adTagUrl)
        }
    }

    override fun setAdTagUrl(url: String) {
        adapter.setAdTagUrl(url)
    }

    // MARK: - Cue Points

    override fun addCuePoint(timeMs: Double, adTagUrl: String) {
        adapter.addCuePoint(timeMs, adTagUrl)
    }

    override fun removeCuePoint(timeMs: Double) {
        adapter.removeCuePoint(timeMs)
    }

    override fun clearCuePoints() {
        adapter.clearCuePoints()
    }

    // MARK: - Manual Control

    override fun requestAd(adTagUrl: String): Promise<Unit> {
        adRequestPromise?.reject(RuntimeException("New ad request superseded previous one"))

        val promise = Promise<Unit>()
        adRequestPromise = promise
        adapter.requestAd(adTagUrl)
        return promise
    }

    override fun skipAd() {
        adapter.skipAd()
    }

    override fun pauseAd() {
        adapter.pauseAd()
    }

    override fun resumeAd() {
        adapter.resumeAd()
    }

    // MARK: - Events

    override fun onAdBreakStarted(callback: (info: AdBreakInfo) -> Unit) {
        adapter.onAdBreakStarted = { snap ->
            callback(AdBreakInfo(
                breakIndex = snap.breakIndex.toDouble(),
                breakTimeMs = snap.breakTimeMs,
                totalAdsInBreak = snap.totalAdsInBreak.toDouble()
            ))
        }
    }

    override fun onAdBreakEnded(callback: (info: AdBreakInfo) -> Unit) {
        adapter.onAdBreakEnded = { snap ->
            adRequestPromise?.resolve(Unit)
            adRequestPromise = null

            callback(AdBreakInfo(
                breakIndex = snap.breakIndex.toDouble(),
                breakTimeMs = snap.breakTimeMs,
                totalAdsInBreak = snap.totalAdsInBreak.toDouble()
            ))
        }
    }

    override fun onAdStarted(callback: (info: AdInfo) -> Unit) {
        adapter.onAdStarted = { snap ->
            callback(AdInfo(
                adId = snap.adId,
                title = snap.title,
                durationMs = snap.durationMs,
                currentMs = snap.currentMs,
                adIndexInBreak = snap.adIndexInBreak.toDouble(),
                totalAdsInBreak = snap.totalAdsInBreak.toDouble(),
                isSkippable = snap.isSkippable,
                skipOffsetMs = snap.skipOffsetMs
            ))
        }
    }

    override fun onAdCompleted(callback: (info: AdInfo) -> Unit) {
        adapter.onAdCompleted = { snap ->
            callback(AdInfo(
                adId = snap.adId,
                title = snap.title,
                durationMs = snap.durationMs,
                currentMs = snap.currentMs,
                adIndexInBreak = snap.adIndexInBreak.toDouble(),
                totalAdsInBreak = snap.totalAdsInBreak.toDouble(),
                isSkippable = snap.isSkippable,
                skipOffsetMs = snap.skipOffsetMs
            ))
        }
    }

    override fun onAdProgress(callback: (info: AdInfo) -> Unit) {
        adapter.onAdProgress = { snap ->
            callback(AdInfo(
                adId = snap.adId,
                title = snap.title,
                durationMs = snap.durationMs,
                currentMs = snap.currentMs,
                adIndexInBreak = snap.adIndexInBreak.toDouble(),
                totalAdsInBreak = snap.totalAdsInBreak.toDouble(),
                isSkippable = snap.isSkippable,
                skipOffsetMs = snap.skipOffsetMs
            ))
        }
    }

    override fun onAdSkipped(callback: (info: AdInfo) -> Unit) {
        adapter.onAdSkipped = { snap ->
            // Treat skip as completion for the in-flight requestAd promise.
            adRequestPromise?.resolve(Unit)
            adRequestPromise = null

            callback(AdInfo(
                adId = snap.adId,
                title = snap.title,
                durationMs = snap.durationMs,
                currentMs = snap.currentMs,
                adIndexInBreak = snap.adIndexInBreak.toDouble(),
                totalAdsInBreak = snap.totalAdsInBreak.toDouble(),
                isSkippable = snap.isSkippable,
                skipOffsetMs = snap.skipOffsetMs
            ))
        }
    }

    override fun onAdTapped(callback: (info: AdInfo) -> Unit) {
        adapter.onAdTapped = { snap ->
            callback(AdInfo(
                adId = snap.adId,
                title = snap.title,
                durationMs = snap.durationMs,
                currentMs = snap.currentMs,
                adIndexInBreak = snap.adIndexInBreak.toDouble(),
                totalAdsInBreak = snap.totalAdsInBreak.toDouble(),
                isSkippable = snap.isSkippable,
                skipOffsetMs = snap.skipOffsetMs
            ))
        }
    }

    override fun onAdError(callback: (error: String) -> Unit) {
        adapter.onAdError = { message ->
            adRequestPromise?.reject(RuntimeException(message))
            adRequestPromise = null
            callback(message)
        }
    }

    override fun onAllAdsCompleted(callback: () -> Unit) {
        adapter.onAllAdsCompleted = {
            callback()
        }
    }

    // MARK: - Lifecycle

    override fun release() {
        adStateUnsub?.invoke()
        adStateUnsub = null
        HybridPlaybackEngine.current?.commandGuard = null
        HybridPlaybackEngine.current?.imaItemChangedCallback = null
        commandInterceptor = null
        adapter.release()
        videoViewPlugin?.let { AviationVideoViewPluginRegistry.unregister(it) }
        videoViewPlugin = null
    }

    // MARK: - Internal: Engine attachment

    fun attachToEngine(
        coordinator: PlaybackCoordinatorJNI,
        decoderAdapter: ExoPlayerDecoderAdapter,
        adViewProvider: AdViewProvider
    ) {
        adStateUnsub?.invoke()
        adStateUnsub = null

        adapter.configure(coordinator, decoderAdapter, adViewProvider)

        val interceptor = IMACommandInterceptor(adapter)
        val engine = HybridPlaybackEngine.current
        engine?.commandGuard = object : CommandGuard {
            override fun shouldSuppressCommand(commandType: Int): Boolean {
                return interceptor.shouldSuppressCommand(commandType)
            }
        }
        this.commandInterceptor = interceptor
        engine?.imaItemChangedCallback = { adapter.onCurrentItemChanged() }

        // Pre-roll sequence: when engine reaches 'ready' and a tag is set,
        // run the ad request. CONTENT_RESUME_REQUESTED fires engine.play() after.
        if (engine != null) {
            val unsub = engine.onStateChange { state ->
                if (state != com.margelo.nitro.aviation.PlaybackState.READY) return@onStateChange
                val tag = AviationVideoViewPluginRegistry.adTagUrl
                if (tag.isEmpty()) {
                    engine.play()
                    return@onStateChange
                }
                Log.d(TAG, "Pre-roll sequence triggered for tag: $tag")
                adapter.setAdTagUrl(tag)
                adapter.requestAd(tag)
            }
            adStateUnsub = unsub
        }
    }
}
