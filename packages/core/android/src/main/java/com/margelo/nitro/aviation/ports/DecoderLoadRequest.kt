package com.margelo.nitro.aviation.ports

import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.MediaItem as Media3MediaItem
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.source.MediaSource

/**
 * Everything the decoder needs to start presenting one item.
 *
 * The plain fields describe WHAT to play and are filled by the engine. The
 * three payload slots below describe HOW the bytes are reached; they start
 * empty and are attached by adapter-layer interceptors (DRM, cache,
 * preload) on the way through the pipeline. They are opaque cargo: the
 * engine never reads them except for TTFF bookkeeping, and only the default
 * Media3 decoder interprets them. A future non-Media3 adapter would simply
 * ignore the payloads it does not understand and play from [uri].
 */
@OptIn(UnstableApi::class)
class DecoderLoadRequest(
    val uri: String,
    val mimeType: String? = null,
    val headers: Map<String, String>? = null,
    val startPositionMs: Double? = null,
    val endPositionMs: Double? = null,
    val title: String? = null,
    val artist: String? = null,
    val album: String? = null,
    val artworkUri: String? = null
) {
    /** Attached by the DRM interceptor when the item carries DRM metadata. */
    var drmConfiguration: Media3MediaItem.DrmConfiguration? = null

    /** Attached by the cache interceptor to route reads through disk cache. */
    var dataSourceFactory: DataSource.Factory? = null

    /**
     * Attached by the preload interceptor when this item came from the warm
     * pool. When set, it supersedes [uri]: the decoder plays this source
     * directly instead of building one from scratch.
     */
    var preparedMediaSource: MediaSource? = null
}
