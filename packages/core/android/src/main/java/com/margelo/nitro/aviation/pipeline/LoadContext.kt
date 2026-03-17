package com.margelo.nitro.aviation.pipeline

import androidx.media3.common.MediaItem as Media3MediaItem
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.source.MediaSource
import com.margelo.nitro.aviation.MediaType
import com.margelo.nitro.aviation.player.HybridMediaItem

class LoadContext(
    // Source data (immutable)
    val uri: String,
    val mediaType: Int,
    val nativeItem: HybridMediaItem?,

    // Derived flags (immutable)
    val hasDrm: Boolean,
    val isLive: Boolean,

    // Mutable state set by interceptors
    var drmConfiguration: Media3MediaItem.DrmConfiguration? = null,
    var dataSourceFactory: DataSource.Factory? = null,
    var cacheHit: Boolean = false,
    var preloadedMediaSource: MediaSource? = null
) {
    companion object {
        fun fromCommandEvent(
            uri: String,
            mediaType: Int,
            currentItem: Any?
        ): LoadContext {
            val mediaItem = currentItem as? HybridMediaItem
            val hasDrm = mediaItem?.drmType != null
            val isLive = mediaItem?.mediaType == MediaType.AUDIOLIVE ||
                         mediaItem?.mediaType == MediaType.VIDEOLIVE
            return LoadContext(
                uri = uri,
                mediaType = mediaType,
                nativeItem = mediaItem,
                hasDrm = hasDrm,
                isLive = isLive
            )
        }
    }
}
