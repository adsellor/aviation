package com.margelo.nitro.aviation

import android.view.ViewGroup
import androidx.media3.ui.PlayerView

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
 * decoder adapter via HybridPlaybackEngine.current, not on the player
 * directly. The player is built later on the first handleLoad() call.
 */
interface AviationVideoViewPlugin {
    /**
     * Called when a VideoView attaches an engine.
     *
     * The ExoPlayer may not exist yet (deferred creation). Use
     * HybridPlaybackEngine.current to access the coordinator and
     * decoder adapter for setting up integration hooks.
     *
     * @param playerView The Media3 PlayerView rendering the player.
     * @param container The root ViewGroup of the VideoView. Plugins may add child views.
     */
    fun onVideoViewAttached(playerView: PlayerView, container: ViewGroup)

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

    /** The current ad tag URL set via VideoView's adTagUrl prop. */
    @Volatile
    var adTagUrl: String = ""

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

    internal fun notifyAttached(playerView: PlayerView, container: ViewGroup) {
        synchronized(plugins) {
            for (plugin in plugins) {
                plugin.onVideoViewAttached(playerView, container)
            }
        }
    }

    internal fun notifyDetached() {
        synchronized(plugins) {
            for (plugin in plugins) {
                plugin.onVideoViewDetached()
            }
        }
    }
}
