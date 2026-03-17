package com.margelo.nitro.aviation.adapters

import android.util.Log
import androidx.media3.common.C
import com.margelo.nitro.aviation.BuildConfig
import androidx.media3.common.MediaItem as Media3MediaItem
import com.margelo.nitro.aviation.DrmType
import com.margelo.nitro.aviation.HybridMediaItemSpec
import com.margelo.nitro.aviation.pipeline.CommandInterceptor
import com.margelo.nitro.aviation.pipeline.LoadContext
import com.margelo.nitro.aviation.player.HybridMediaItem

/**
 * DRMAdapter — Pipeline interceptor for Widevine/ClearKey DRM configuration.
 *
 * Builds a Media3 DrmConfiguration from the HybridMediaItem's DRM properties
 * and stores it in LoadContext.drmConfiguration. The decoder never touches
 * DRM APIs — it receives a ready-to-use DrmConfiguration from the pipeline.
 *
 * Pre-acquisition: When the bridge calls [preAcquireForNextItem] on
 * EVT_CURRENT_ITEM_CHANGED / EVT_QUEUE_ITEM_CHANGED, this adapter pre-builds
 * the DrmConfiguration for the next queue item. On subsequent [intercept],
 * the pre-built config is consumed (avoiding redundant construction).
 *
 * Non-DRM content passes through untouched.
 */
class DRMAdapter : CommandInterceptor {

    /** Pre-built DRM configurations: keyed by content URI. */
    private val preBuiltConfigs = mutableMapOf<String, Media3MediaItem.DrmConfiguration>()

    override fun intercept(uri: String, mediaType: Int, context: LoadContext, next: () -> Unit) {
        val item = context.nativeItem
        if (!context.hasDrm || item?.drmType == null) {
            next()
            return
        }

        // Check for pre-built configuration
        val preBuilt = preBuiltConfigs.remove(uri)
        if (preBuilt != null) {
            context.drmConfiguration = preBuilt
            next()
            return
        }

        // Build DRM configuration inline
        val drmUuid = when (item.drmType) {
            DrmType.WIDEVINE -> C.WIDEVINE_UUID
            DrmType.CLEARKEY -> C.CLEARKEY_UUID
            else -> C.WIDEVINE_UUID
        }
        val builder = Media3MediaItem.DrmConfiguration.Builder(drmUuid)
            .setLicenseUri(item.drmLicenseUri)
        item.drmHeaders?.let { builder.setLicenseRequestHeaders(it) }

        context.drmConfiguration = builder.build()
        next()
    }

    /**
     * Pre-build DRM configuration for the next queue item.
     * Called by the bridge on EVT_CURRENT_ITEM_CHANGED and EVT_QUEUE_ITEM_CHANGED.
     * Failure is silent (Log.w only, no JS-visible error).
     */
    fun preAcquireForNextItem(nextItem: HybridMediaItemSpec?) {
        if (nextItem == null) return
        if (!nextItem.hasDrm || nextItem.drmType == null) return

        // Cast to concrete type for DRM-specific fields (drmLicenseUri, drmHeaders)
        val mediaItem = nextItem as? HybridMediaItem ?: return
        val uri = nextItem.uri

        // Already pre-built for this URI?
        if (preBuiltConfigs.containsKey(uri)) return

        try {
            val drmUuid = when (nextItem.drmType) {
                DrmType.WIDEVINE -> C.WIDEVINE_UUID
                DrmType.CLEARKEY -> C.CLEARKEY_UUID
                else -> C.WIDEVINE_UUID
            }
            val builder = Media3MediaItem.DrmConfiguration.Builder(drmUuid)
                .setLicenseUri(mediaItem.drmLicenseUri)
            mediaItem.drmHeaders?.let { builder.setLicenseRequestHeaders(it) }

            preBuiltConfigs[uri] = builder.build()
            if (BuildConfig.DEBUG) Log.d("Aviation", "DRM pre-built config for next item: $uri")
        } catch (e: Exception) {
            Log.w("Aviation", "DRM pre-acquisition failed for $uri: ${e.message}")
            // Silent failure per user decision — will be acquired inline on play
        }
    }

    fun teardown() {
        preBuiltConfigs.clear()
    }
}
