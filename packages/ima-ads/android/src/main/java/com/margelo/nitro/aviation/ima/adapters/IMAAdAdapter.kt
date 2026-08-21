package com.margelo.nitro.aviation.ima.adapters

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.margelo.nitro.aviation.BuildConfig
import androidx.annotation.OptIn
import androidx.media3.common.AdViewProvider
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.ima.ImaAdsLoader
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import com.margelo.nitro.aviation.adapters.ExoPlayerDecoderAdapter
import com.margelo.nitro.aviation.bridge.AviationVideoViewAttachment

private const val TAG = "Aviation.IMA"

/**
 * IMAAdAdapter — Core Android Google IMA integration using media3-exoplayer-ima.
 *
 * This adapter uses the official Media3 IMA extension (ImaAdsLoader) which
 * deeply integrates with ExoPlayer's MediaSourceFactory pipeline. Unlike the
 * standalone IMA SDK, Media3 IMA handles:
 *   - Ad/content transitions via ExoPlayer's internal ad scheduling
 *   - Content position tracking (no manual playhead tracking needed)
 *   - Seamless seek behavior during ad breaks
 *
 * Architecture (sidecar pattern):
 *   The adapter injects ImaAdsLoader into ExoPlayer's build pipeline via
 *   the playerBuilderCustomizer hook on ExoPlayerDecoderAdapter. When an ad
 *   break starts, Media3 IMA internally pauses content. The adapter observes
 *   Player.Listener events and calls attachment.contentPauseRequested() /
 *   contentResumeRequested() to keep the C++ state machine in sync.
 *
 * Threading:
 *   All ExoPlayer and IMA operations happen on the main looper.
 *   Event callbacks are dispatched on the main thread.
 */
@OptIn(UnstableApi::class)
class IMAAdAdapter(private val context: Context) {

    // MARK: - Dependencies

    private var attachment: AviationVideoViewAttachment? = null
    private var decoderAdapter: ExoPlayerDecoderAdapter? = null
    private var adViewProvider: AdViewProvider? = null

    // MARK: - IMA SDK objects

    private var imaAdsLoader: ImaAdsLoader? = null
    private var registeredPlayer: ExoPlayer? = null

    // MARK: - Configuration

    private var adTagUrl: String? = null
    private var language: String? = null
    private var enablePreroll: Boolean = true
    private var enablePostroll: Boolean = true

    // MARK: - Cue points

    private data class CuePointEntry(val timeMs: Double, val adTagUrl: String)
    private val cuePoints = mutableListOf<CuePointEntry>()
    private val firedCuePointTimes = mutableSetOf<Double>()

    // MARK: - State

    @Volatile var isPlayingAd: Boolean = false
        private set
    @Volatile var currentAdBreakInfo: AdBreakInfoSnapshot? = null
        private set
    @Volatile var currentAdInfo: AdInfoSnapshot? = null
        private set

    @Volatile private var released: Boolean = false

    data class AdBreakInfoSnapshot(
        var breakIndex: Int = 0,
        var breakTimeMs: Double = 0.0,
        var totalAdsInBreak: Int = 0
    )

    data class AdInfoSnapshot(
        var adId: String = "",
        var title: String = "",
        var durationMs: Double = 0.0,
        var currentMs: Double = 0.0,
        var adIndexInBreak: Int = 0,
        var totalAdsInBreak: Int = 0,
        var isSkippable: Boolean = false,
        var skipOffsetMs: Double = 0.0
    )

    private var adBreakCount: Int = 0
    private val mainHandler = Handler(Looper.getMainLooper())

    // MARK: - Progress timer

    private var progressRunnable: Runnable? = null

    // MARK: - Callbacks

    var onAdBreakStarted: ((AdBreakInfoSnapshot) -> Unit)? = null
    var onAdBreakEnded: ((AdBreakInfoSnapshot) -> Unit)? = null
    var onAdStarted: ((AdInfoSnapshot) -> Unit)? = null
    var onAdCompleted: ((AdInfoSnapshot) -> Unit)? = null
    var onAdProgress: ((AdInfoSnapshot) -> Unit)? = null
    var onAdSkipped: ((AdInfoSnapshot) -> Unit)? = null
    var onAdTapped: ((AdInfoSnapshot) -> Unit)? = null
    var onAdError: ((String) -> Unit)? = null
    var onAllAdsCompleted: (() -> Unit)? = null

    // MARK: - Player listener for ad state tracking

    private val playerListener = object : Player.Listener {
        override fun onIsPlayingChanged(isPlaying: Boolean) {
            val player = decoderAdapter?.exoPlayer ?: return
            updateAdState(player)
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            val player = decoderAdapter?.exoPlayer ?: return
            updateAdState(player)
        }

        override fun onPositionDiscontinuity(
            oldPosition: Player.PositionInfo,
            newPosition: Player.PositionInfo,
            reason: Int
        ) {
            val player = decoderAdapter?.exoPlayer ?: return

            // Detect ad break transitions via period changes
            if (reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION ||
                reason == Player.DISCONTINUITY_REASON_SEEK) {
                updateAdState(player)
            }
        }
    }

    // MARK: - Configuration

    /**
     * Configure the adapter. Must be called before the first loadAndPlay.
     *
     * This sets up three integration hooks on the decoder adapter:
     * 1. playerBuilderCustomizer — injects ImaAdsLoader into ExoPlayer's
     *    MediaSourceFactory at build time.
     * 2. mediaItemTransformer — attaches AdsConfiguration to content
     *    MediaItems so Media3 IMA triggers ad requests automatically.
     * 3. onPlayerReady — receives the ExoPlayer reference for
     *    ImaAdsLoader.setPlayer() once the player is built.
     *
     * ExoPlayer creation is deferred until the first handleLoad() call,
     * so all hooks are guaranteed to be applied before the player is built.
     */
    fun configure(
        decoderAdapter: ExoPlayerDecoderAdapter,
        adViewProvider: AdViewProvider,
        attachment: AviationVideoViewAttachment
    ) {
        detachFromDecoder(preserveCuePoints = true)

        released = false
        this.attachment = attachment
        this.decoderAdapter = decoderAdapter
        this.adViewProvider = adViewProvider

        // Create ImaAdsLoader
        val loader = ImaAdsLoader.Builder(context)
            .setAdEventListener { adEvent ->
                handleAdEvent(adEvent)
            }
            .setAdErrorListener { adErrorEvent ->
                val message = adErrorEvent.error?.message ?: "Unknown IMA error"
                Log.e(TAG, "Ad error: $message")
                isPlayingAd = false
                stopProgressTimer()
                onAdError?.invoke(message)
                emitAdDomainEvent(AdEventTypes.EVT_AD_ERROR, errorMessage = message)
                attachment.contentResumeRequested()
            }
            .build()

        imaAdsLoader = loader

        // Hook 1: Inject IMA into the ExoPlayer build pipeline.
        // Because ExoPlayer creation is deferred until the first handleLoad(),
        // this customizer is guaranteed to be applied before .build().
        decoderAdapter.playerBuilderCustomizer = { builder ->
            val mediaSourceFactory = DefaultMediaSourceFactory(context)
                .setLocalAdInsertionComponents({ loader }, adViewProvider)
            builder.setMediaSourceFactory(mediaSourceFactory)
        }

        // Hook 2: Attach AdsConfiguration to content MediaItems.
        // Media3 IMA requires the MediaItem to carry the ad tag URL so
        // the ImaAdsLoader knows to request ads for that content.
        decoderAdapter.mediaItemTransformer = { item ->
            val tagUrl = adTagUrl
            if (!tagUrl.isNullOrEmpty()) {
                item.buildUpon()
                    .setAdsConfiguration(
                        MediaItem.AdsConfiguration.Builder(android.net.Uri.parse(tagUrl)).build()
                    )
                    .build()
            } else {
                item
            }
        }

        // Hook 3: Receive the ExoPlayer reference once it's built.
        // ImaAdsLoader.setPlayer() must be called before the first ad request.
        decoderAdapter.onPlayerReady = { player ->
            if (!released) {
                registeredPlayer?.removeListener(playerListener)
                registeredPlayer = player
                player.addListener(playerListener)
                loader.setPlayer(player)
                if (BuildConfig.DEBUG) Log.d(TAG, "Player ready — listener attached, IMA player set")
            }
        }
    }

    private fun detachFromDecoder(preserveCuePoints: Boolean) {
        registeredPlayer?.removeListener(playerListener)
        registeredPlayer = null

        decoderAdapter?.playerBuilderCustomizer = null
        decoderAdapter?.mediaItemTransformer = null
        decoderAdapter?.onPlayerReady = null

        stopProgressTimer()
        imaAdsLoader?.release()
        imaAdsLoader = null

        attachment = null
        decoderAdapter = null
        adViewProvider = null

        isPlayingAd = false
        currentAdBreakInfo = null
        currentAdInfo = null
        adBreakCount = 0
        firedCuePointTimes.clear()

        if (!preserveCuePoints) {
            cuePoints.clear()
        }
    }

    fun setAdTagUrl(url: String) {
        this.adTagUrl = url
    }

    fun setConfig(
        adTagUrl: String?,
        enablePreroll: Boolean,
        enablePostroll: Boolean,
        language: String?,
    ) {
        this.adTagUrl = adTagUrl
        this.enablePreroll = enablePreroll
        this.enablePostroll = enablePostroll
        this.language = language
    }

    // MARK: - Cue Points

    fun addCuePoint(timeMs: Double, adTagUrl: String) {
        cuePoints.add(CuePointEntry(timeMs, adTagUrl))
    }

    fun removeCuePoint(timeMs: Double) {
        cuePoints.removeAll { it.timeMs == timeMs }
        firedCuePointTimes.remove(timeMs)
    }

    fun clearCuePoints() {
        cuePoints.clear()
        firedCuePointTimes.clear()
    }

    // MARK: - Manual Control

    fun skipAd() {
        // Media3 IMA handles skip internally via the ad UI overlay.
        // This is a no-op; the skip button in IMA's UI does the work.
        if (BuildConfig.DEBUG) Log.d(TAG, "skipAd() — handled by IMA UI overlay")
    }

    fun pauseAd() {
        if (released) return
        // On Android with Media3 IMA extension, the ExoPlayer controls
        // both content and ad playback. Pausing the player pauses the ad.
        if (BuildConfig.DEBUG) Log.d(TAG, "pauseAd()")
        decoderAdapter?.exoPlayer?.pause()
    }

    fun resumeAd() {
        if (released) return
        // Resume the player which resumes the current ad.
        if (BuildConfig.DEBUG) Log.d(TAG, "resumeAd()")
        decoderAdapter?.exoPlayer?.play()
    }

    fun requestAd(adTagUrl: String) {
        if (released) return
        // For manual mid-roll requests, we need to set the tag and
        // let the next content load include the ad configuration.
        this.adTagUrl = adTagUrl
        if (BuildConfig.DEBUG) Log.d(TAG, "requestAd: $adTagUrl — will take effect on next content load")
    }

    // MARK: - Lifecycle

    fun release() {
        if (released) return
        released = true

        val cleanup = Runnable {
            detachFromDecoder(preserveCuePoints = false)
        }

        if (Looper.myLooper() == Looper.getMainLooper()) {
            cleanup.run()
        } else {
            mainHandler.post(cleanup)
        }
    }

    // MARK: - Event-Driven Ad Requests

    /**
     * Called when EVT_CURRENT_ITEM_CHANGED fires.
     *
     * On Android with Media3 IMA, ad requests are triggered automatically
     * when ExoPlayer prepares a MediaItem with AdsConfiguration (attached
     * by the mediaItemTransformer hook). This callback resets fired cue
     * points for the new content item and logs the state for debugging.
     */
    fun onCurrentItemChanged() {
        if (released) return

        // Reset fired cue points for the new content item
        firedCuePointTimes.clear()

        val tagUrl = adTagUrl
        if (tagUrl.isNullOrEmpty()) {
            if (BuildConfig.DEBUG) Log.d(TAG, "No ad tag URL configured — skipping ad request on item change")
            return
        }
        if (BuildConfig.DEBUG) Log.d(TAG, "Item changed with ad tag configured — IMA will request ads via AdsConfiguration on MediaItem")
    }

    // MARK: - Domain Event Emission

    // Ad event type constants from aviation_types.h
    private object AdEventTypes {
        const val EVT_AD_BREAK_STARTED = 12
        const val EVT_AD_BREAK_ENDED = 13
        const val EVT_AD_STARTED = 14
        const val EVT_AD_COMPLETED = 15
        const val EVT_AD_PROGRESS = 16
        const val EVT_AD_SKIPPED = 17
        const val EVT_AD_TAPPED = 18
        const val EVT_AD_ERROR = 19
        const val EVT_AD_BUFFERING = 20
        const val EVT_ALL_ADS_COMPLETED = 21
    }

    private fun emitAdDomainEvent(
        type: Int,
        breakInfo: AdBreakInfoSnapshot? = null,
        adInfo: AdInfoSnapshot? = null,
        errorMessage: String? = null
    ) {
        if (released) return

        attachment?.emitAdDomainEvent(
            type = type,
            breakIndex = breakInfo?.breakIndex ?: 0,
            breakTimeMs = breakInfo?.breakTimeMs ?: 0.0,
            totalAdsInBreak = breakInfo?.totalAdsInBreak ?: 0,
            adId = adInfo?.adId,
            title = adInfo?.title,
            durationMs = adInfo?.durationMs ?: 0.0,
            currentMs = adInfo?.currentMs ?: 0.0,
            adIndexInBreak = adInfo?.adIndexInBreak ?: 0,
            adTotalAdsInBreak = adInfo?.totalAdsInBreak ?: 0,
            isSkippable = adInfo?.isSkippable ?: false,
            skipOffsetMs = adInfo?.skipOffsetMs ?: 0.0,
            errorMessage = errorMessage
        )
    }

    // MARK: - Private: Ad event handling

    private fun handleAdEvent(adEvent: com.google.ads.interactivemedia.v3.api.AdEvent) {
        if (released) return

        if (BuildConfig.DEBUG) Log.d(TAG, "Ad event: ${adEvent.type}")

        when (adEvent.type) {
            com.google.ads.interactivemedia.v3.api.AdEvent.AdEventType.LOADED -> {
                // Ad loaded, playback will start automatically
            }

            com.google.ads.interactivemedia.v3.api.AdEvent.AdEventType.STARTED -> {
                isPlayingAd = true
                attachment?.contentPauseRequested()

                val ad = adEvent.ad
                if (ad != null) {
                    val breakInfo = AdBreakInfoSnapshot(
                        breakIndex = adBreakCount,
                        breakTimeMs = ad.adPodInfo?.timeOffset?.times(1000.0) ?: 0.0,
                        totalAdsInBreak = ad.adPodInfo?.totalAds ?: 1
                    )
                    currentAdBreakInfo = breakInfo

                    // Fire ad break started for the first ad in the pod
                    if ((ad.adPodInfo?.adPosition ?: 1) == 1) {
                        onAdBreakStarted?.invoke(breakInfo)
                        emitAdDomainEvent(AdEventTypes.EVT_AD_BREAK_STARTED, breakInfo = breakInfo)
                    }

                    val adInfo = AdInfoSnapshot(
                        adId = ad.adId ?: "",
                        title = ad.title ?: "",
                        durationMs = ad.duration * 1000.0,
                        currentMs = 0.0,
                        adIndexInBreak = (ad.adPodInfo?.adPosition ?: 1) - 1,
                        totalAdsInBreak = ad.adPodInfo?.totalAds ?: 1,
                        isSkippable = ad.isSkippable,
                        skipOffsetMs = ad.skipTimeOffset * 1000.0
                    )
                    currentAdInfo = adInfo
                    onAdStarted?.invoke(adInfo)
                    emitAdDomainEvent(AdEventTypes.EVT_AD_STARTED, breakInfo = breakInfo, adInfo = adInfo)
                }

                startProgressTimer()
            }

            com.google.ads.interactivemedia.v3.api.AdEvent.AdEventType.COMPLETED -> {
                stopProgressTimer()

                currentAdInfo?.let { info ->
                    val completedInfo = info.copy(currentMs = info.durationMs)
                    onAdCompleted?.invoke(completedInfo)
                    emitAdDomainEvent(AdEventTypes.EVT_AD_COMPLETED, breakInfo = currentAdBreakInfo, adInfo = completedInfo)
                }
                currentAdInfo = null
            }

            com.google.ads.interactivemedia.v3.api.AdEvent.AdEventType.AD_BREAK_ENDED -> {
                isPlayingAd = false
                stopProgressTimer()

                currentAdBreakInfo?.let { breakInfo ->
                    onAdBreakEnded?.invoke(breakInfo)
                    emitAdDomainEvent(AdEventTypes.EVT_AD_BREAK_ENDED, breakInfo = breakInfo)
                    adBreakCount++
                }

                currentAdBreakInfo = null
                currentAdInfo = null

                attachment?.contentResumeRequested()
            }

            com.google.ads.interactivemedia.v3.api.AdEvent.AdEventType.SKIPPED -> {
                stopProgressTimer()
                currentAdInfo?.let {
                    onAdSkipped?.invoke(it)
                    emitAdDomainEvent(AdEventTypes.EVT_AD_SKIPPED, breakInfo = currentAdBreakInfo, adInfo = it)
                }
            }

            com.google.ads.interactivemedia.v3.api.AdEvent.AdEventType.CLICKED -> {
                currentAdInfo?.let {
                    onAdTapped?.invoke(it)
                    emitAdDomainEvent(AdEventTypes.EVT_AD_TAPPED, breakInfo = currentAdBreakInfo, adInfo = it)
                }
            }

            com.google.ads.interactivemedia.v3.api.AdEvent.AdEventType.ALL_ADS_COMPLETED -> {
                isPlayingAd = false
                stopProgressTimer()
                onAllAdsCompleted?.invoke()
                emitAdDomainEvent(AdEventTypes.EVT_ALL_ADS_COMPLETED)
            }

            com.google.ads.interactivemedia.v3.api.AdEvent.AdEventType.AD_PROGRESS -> {
                val ad = adEvent.ad ?: return
                val adData = adEvent.adData ?: return
                val currentTime = adData["currentTime"]?.toDoubleOrNull() ?: return
                val duration = adData["duration"]?.toDoubleOrNull() ?: ad.duration

                currentAdInfo?.let { info ->
                    val updatedInfo = info.copy(
                        currentMs = currentTime * 1000.0,
                        durationMs = duration * 1000.0
                    )
                    currentAdInfo = updatedInfo
                    onAdProgress?.invoke(updatedInfo)
                    emitAdDomainEvent(AdEventTypes.EVT_AD_PROGRESS, breakInfo = currentAdBreakInfo, adInfo = updatedInfo)
                }
            }

            else -> {
                // Other events we don't need to handle
            }
        }
    }

    // MARK: - Private: Ad state tracking

    private fun updateAdState(player: ExoPlayer) {
        if (released) return

        val wasPlayingAd = isPlayingAd
        val nowPlayingAd = player.isPlayingAd

        if (nowPlayingAd && !wasPlayingAd) {
            // Entered ad break
            isPlayingAd = true
        } else if (!nowPlayingAd && wasPlayingAd) {
            // Exited ad break
            isPlayingAd = false
        }
    }

    // MARK: - Private: Progress timer

    private fun startProgressTimer() {
        if (released) return

        stopProgressTimer()
        val runnable = object : Runnable {
            override fun run() {
                if (released) return
                if (!isPlayingAd) return
                val player = decoderAdapter?.exoPlayer ?: return

                currentAdInfo?.let { info ->
                    val currentPos = player.currentPosition.toDouble()
                    val updatedInfo = info.copy(currentMs = currentPos)
                    currentAdInfo = updatedInfo
                    onAdProgress?.invoke(updatedInfo)
                }

                mainHandler.postDelayed(this, 250)
            }
        }
        progressRunnable = runnable
        mainHandler.postDelayed(runnable, 250)
    }

    private fun stopProgressTimer() {
        progressRunnable?.let { mainHandler.removeCallbacks(it) }
        progressRunnable = null
    }
}
