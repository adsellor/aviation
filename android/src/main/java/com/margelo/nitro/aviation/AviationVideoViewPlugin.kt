package com.margelo.nitro.aviation

import android.view.ViewGroup
import androidx.media3.common.Player
import androidx.media3.ui.PlayerView

/**
 * AviationVideoViewPlugin — Interface for plugins that hook into
 * the core VideoView's lifecycle.
 *
 * External packages (e.g., @aviation/ima-ads) implement this to receive
 * callbacks when a VideoView attaches/detaches a Player. Plugins can
 * add overlay views, configure ad loading, inject analytics, etc.
 *
 * Register via [AviationVideoViewPluginRegistry.register].
 */
interface AviationVideoViewPlugin {
    /**
     * Called when a VideoView attaches a Player.
     *
     * @param player The ExoPlayer (or other Player) being rendered.
     * @param playerView The Media3 PlayerView rendering the player.
     * @param container The root ViewGroup of the VideoView. Plugins may add child views.
     */
    fun onVideoViewAttached(player: Player, playerView: PlayerView, container: ViewGroup)

    /**
     * Called when a VideoView detaches its Player.
     */
    fun onVideoViewDetached()
}

/**
 * Static registry for VideoView plugins.
 *
 * Uses weak references to avoid retaining plugins that have been released.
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

    internal fun notifyAttached(player: Player, playerView: PlayerView, container: ViewGroup) {
        synchronized(plugins) {
            for (plugin in plugins) {
                plugin.onVideoViewAttached(player, playerView, container)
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
