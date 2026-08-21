package com.margelo.nitro.aviation

import android.util.Log
import android.view.ViewGroup
import com.margelo.nitro.aviation.bridge.AviationVideoViewAttachment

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
 * Plugins bind through the [AviationVideoViewAttachment] only: it carries the
 * decoder seam, ad hooks, and subscriptions, and never exposes the engine.
 * The ExoPlayer instance may not exist yet when onVideoViewAttached fires
 * (deferred creation); decoder hooks set now are applied before the player
 * is built on the first load.
 */
interface AviationVideoViewPlugin {
    /**
     * Called when a VideoView attaches an engine.
     *
     * @param attachment Engine-scoped binding surface for this attach cycle.
     * @param container The root ViewGroup of the VideoView. Plugins may add child views.
     */
    fun onVideoViewAttached(
        attachment: AviationVideoViewAttachment,
        container: ViewGroup
    )

    /**
     * Called when a VideoView's ad tag changes after an engine is already attached.
     * [attachment.adTagUrl] already carries the new value.
     */
    fun onVideoViewAdTagUrlChanged(
        attachment: AviationVideoViewAttachment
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
        attachment: AviationVideoViewAttachment,
        container: ViewGroup
    ) {
        val snapshot = synchronized(plugins) { plugins.toList() }
        for (plugin in snapshot) {
            try {
                plugin.onVideoViewAttached(attachment, container)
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

    internal fun notifyAdTagUrlChanged(attachment: AviationVideoViewAttachment) {
        val snapshot = synchronized(plugins) { plugins.toList() }
        for (plugin in snapshot) {
            try {
                plugin.onVideoViewAdTagUrlChanged(attachment)
            } catch (error: Throwable) {
                Log.w(TAG, "VideoView plugin ad tag update callback failed", error)
            }
        }
    }
}
