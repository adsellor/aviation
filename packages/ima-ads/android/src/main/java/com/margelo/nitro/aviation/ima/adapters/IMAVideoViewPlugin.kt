package com.margelo.nitro.aviation.ima.adapters

import android.util.Log
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.annotation.OptIn
import androidx.media3.common.AdOverlayInfo
import androidx.media3.common.AdViewProvider
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.PlayerView
import com.margelo.nitro.aviation.AviationVideoViewPlugin
import com.margelo.nitro.aviation.adapters.ExoPlayerDecoderAdapter
import com.margelo.nitro.aviation.bridge.HybridPlaybackEngine
import com.margelo.nitro.aviation.ima.bridge.HybridIMAdsController

private const val TAG = "AV.IMA.Plugin"

/**
 * IMAVideoViewPlugin — Hooks into the core VideoView lifecycle to
 * configure IMA ad rendering.
 *
 * When the core VideoView attaches an engine, this plugin:
 * 1. Creates an ad overlay container (FrameLayout) and adds it to the VideoView's container
 * 2. Configures the IMA adapter with the coordinator, decoder, and ad view provider
 *
 * The ExoPlayer may not exist yet when this fires (deferred creation).
 * The IMA adapter sets hooks on the decoder adapter that will be applied
 * when the player is built on the first handleLoad() call.
 *
 * When the VideoView detaches, the overlay is removed.
 *
 * Registered via AviationVideoViewPluginRegistry.register() when
 * enableIMAds() is called.
 */
@OptIn(UnstableApi::class)
class IMAVideoViewPlugin(
    private val controller: HybridIMAdsController
) : AviationVideoViewPlugin {

    private var adOverlayContainer: FrameLayout? = null

    override fun onVideoViewAttached(
        playerView: PlayerView,
        container: ViewGroup,
        engine: HybridPlaybackEngine,
        adTagUrl: String
    ) {
        val boundEngineId = controller.boundEngineId
        if (boundEngineId != null && boundEngineId != engine.engineId) {
            return
        }

        // Create ad overlay on top of the PlayerView
        val adView = FrameLayout(container.context).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        }
        container.addView(adView)
        adOverlayContainer = adView

        // Build an AdViewProvider that exposes our overlay
        val adViewProvider = object : AdViewProvider {
            override fun getAdViewGroup(): ViewGroup = adView
            override fun getAdOverlayInfos(): List<AdOverlayInfo> {
                return listOf(
                    AdOverlayInfo(adView, AdOverlayInfo.PURPOSE_OTHER)
                )
            }
        }

        Log.d(TAG, "onVideoViewAttached: configuring IMA adapter hooks")

        // Configure IMA adapter with the engine's coordinator and decoder.
        // This sets playerBuilderCustomizer, mediaItemTransformer, and
        // onPlayerReady hooks on the decoder adapter — all BEFORE the
        // first loadAndPlay() triggers ExoPlayer creation.
        val decoderAdapter = engine.decoderAdapter as? ExoPlayerDecoderAdapter ?: return
        controller.attachToEngine(
            engine = engine,
            coordinator = engine.coordinatorJNI,
            decoderAdapter = decoderAdapter,
            adViewProvider = adViewProvider,
            adTagUrl = adTagUrl
        )
    }

    override fun onVideoViewAdTagUrlChanged(
        engine: HybridPlaybackEngine,
        adTagUrl: String
    ) {
        val boundEngineId = controller.boundEngineId
        if (boundEngineId != null && boundEngineId != engine.engineId) {
            return
        }

        controller.updateAttachedAdTagUrl(engine, adTagUrl)
    }

    override fun onVideoViewDetached() {
        Log.d(TAG, "onVideoViewDetached: removing ad overlay and engine hooks")
        adOverlayContainer?.let { overlay ->
            (overlay.parent as? ViewGroup)?.removeView(overlay)
        }
        adOverlayContainer = null
        controller.detachFromEngine()
    }
}
