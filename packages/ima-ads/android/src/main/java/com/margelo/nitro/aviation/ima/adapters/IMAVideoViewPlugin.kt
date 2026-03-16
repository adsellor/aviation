package com.margelo.nitro.aviation.ima.adapters

import android.util.Log
import android.view.ViewGroup
import com.margelo.nitro.aviation.BuildConfig
import android.widget.FrameLayout
import androidx.annotation.OptIn
import androidx.media3.common.AdOverlayInfo
import androidx.media3.common.AdViewProvider
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.PlayerView
import com.margelo.nitro.aviation.AviationVideoViewPlugin
import com.margelo.nitro.aviation.bridge.HybridPlaybackEngine
import com.margelo.nitro.aviation.ima.bridge.HybridIMAdsController

private const val TAG = "AV.IMA.Plugin"

/**
 * IMAVideoViewPlugin — Hooks into the core VideoView lifecycle to
 * configure IMA ad rendering.
 *
 * When the core VideoView attaches a player, this plugin:
 * 1. Creates an ad overlay container (FrameLayout) and adds it to the VideoView's container
 * 2. Configures the IMA adapter with the coordinator, decoder, and ad view provider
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

    override fun onVideoViewAttached(player: Player, playerView: PlayerView, container: ViewGroup) {
        val engine = HybridPlaybackEngine.current ?: run {
            Log.w(TAG, "onVideoViewAttached: no PlaybackEngine singleton")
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
                    AdOverlayInfo.Builder(adView, AdOverlayInfo.PURPOSE_ADS).build()
                )
            }
        }

        if (BuildConfig.DEBUG) Log.d(TAG, "onVideoViewAttached: configuring IMA adapter")

        // Configure IMA adapter with the engine's coordinator and decoder
        controller.attachToEngine(
            coordinator = engine.coordinatorJNI,
            decoderAdapter = engine.decoderAdapter,
            adViewProvider = adViewProvider
        )
    }

    override fun onVideoViewDetached() {
        if (BuildConfig.DEBUG) Log.d(TAG, "onVideoViewDetached: removing ad overlay")
        adOverlayContainer?.let { overlay ->
            (overlay.parent as? ViewGroup)?.removeView(overlay)
        }
        adOverlayContainer = null
    }
}
