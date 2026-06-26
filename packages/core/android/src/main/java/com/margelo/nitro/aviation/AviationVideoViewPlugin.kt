package com.margelo.nitro.aviation

import android.util.Log
import android.view.ViewGroup
import androidx.media3.ui.PlayerView
import com.margelo.nitro.aviation.bridge.HybridPlaybackEngine

private const val TAG = "AV.VideoPluginRegistry"

/**
 * AviationVideoViewPlugin — Interface for plugins that hook into
 * the core VideoView's lifecycle.
 *
 * External packages (e.g., @aviation/ima-ads) implement this to receive
 * callbacks when a VideoView attaches/detaches an engine. Plugins can
 * add overlay views, configure ad loading, inject analytics, etc.
 *
 * Register via [AviationVideoViewPluginRegistry.register].
 *
 * Note: The ExoPlayer instance may not exist yet when onVideoViewAttached
 * fires (deferred creation). Plugins should set up hooks on the engine's
 * decoder adapter on the engine passed to the callback. The player is built
 * later on the first handleLoad() call.
 */
interface AviationVideoViewPlugin {
    /**
     * Called when a VideoView attaches an engine.
     *
     * The ExoPlayer may not exist yet (deferred creation). Use
     * @param playerView The Media3 PlayerView rendering the player.
     * @param container The root ViewGroup of the VideoView. Plugins may add child views.
     * @param engine The playback engine attached to this VideoView.
     * @param adTagUrl Optional VAST/VMAP tag configured on this VideoView.
     */
    fun onVideoViewAttached(
        playerView: PlayerView,
        container: ViewGroup,
        engine: HybridPlaybackEngine,
        adTagUrl: String
    )

    /**
     * Called when a VideoView's ad tag changes after an engine is already attached.
     */
    fun onVideoViewAdTagUrlChanged(
        engine: HybridPlaybackEngine,
        adTagUrl: String
    ) = Unit

    /**
     * Called when a VideoView detaches its engine.
     */
    fun onVideoViewDetached()
}

/**
 * Static registry for VideoView plugins.
 *
 * Thread-safe via synchronized access.
 */
object AviationVideoViewPluginRegistry {
    private val plugins = mutableListOf<AviationVideoViewPlugin>()

    fun register(plugin: AviationVideoViewPlugin) {
        synchronized(plugins) {
            if (!plugins.contains(plugin)) {
                plugins.add(plugin)
            }
        }
    }

    fun unregister(plugin: AviationVideoViewPlugin) {
        synchronized(plugins) {
            plugins.remove(plugin)
        }
    }

    internal fun notifyAttached(
        playerView: PlayerView,
        container: ViewGroup,
        engine: HybridPlaybackEngine,
        adTagUrl: String
    ) {
        val snapshot = synchronized(plugins) { plugins.toList() }
        for (plugin in snapshot) {
            try {
                plugin.onVideoViewAttached(playerView, container, engine, adTagUrl)
            } catch (error: Throwable) {
                Log.w(TAG, "VideoView plugin attach callback failed", error)
            }
        }
    }

    internal fun notifyDetached() {
        val snapshot = synchronized(plugins) { plugins.toList() }
        for (plugin in snapshot) {
            try {
                plugin.onVideoViewDetached()
            } catch (error: Throwable) {
                Log.w(TAG, "VideoView plugin detach callback failed", error)
            }
        }
    }

    internal fun notifyAdTagUrlChanged(
        engine: HybridPlaybackEngine,
        adTagUrl: String
    ) {
        val snapshot = synchronized(plugins) { plugins.toList() }
        for (plugin in snapshot) {
            try {
                plugin.onVideoViewAdTagUrlChanged(engine, adTagUrl)
            } catch (error: Throwable) {
                Log.w(TAG, "VideoView plugin ad tag update callback failed", error)
            }
        }
    }
}
