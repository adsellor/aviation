package com.margelo.nitro.aviation.player

import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.aviation.DrmType
import com.margelo.nitro.aviation.HybridMediaItemSpec
import com.margelo.nitro.aviation.MediaItemConfig
import com.margelo.nitro.aviation.MediaType

/**
 * HybridMediaItem — Immutable descriptor of media content.
 *
 * Mirrors iOS HybridMediaItem.swift. Stores URI, metadata, DRM config,
 * custom HTTP headers, and clipping boundaries. Passed by reference between
 * Player, Queue, and NowPlayingController (no serialization overhead).
 */
@DoNotStrip
@Keep
class HybridMediaItem : HybridMediaItemSpec {

    override val uri: String
    override val mediaType: MediaType?
    override val mimeType: String?
    override val title: String?
    override val artist: String?
    override val album: String?
    override val artworkUri: String?
    override val durationMs: Double
    override val hasDrm: Boolean
    override val drmType: DrmType?

    // Internal fields — not exposed via Nitro spec but used by Player/NowPlaying
    val headers: Map<String, String>?
    val drmLicenseUri: String?
    val drmHeaders: Map<String, String>?
    val startPositionMs: Double?
    val endPositionMs: Double?

    override val memorySize: Long
        get() {
            var size = 256L // base object
            size += uri.length * 2L
            size += (title?.length ?: 0) * 2L
            size += (artist?.length ?: 0) * 2L
            size += (album?.length ?: 0) * 2L
            size += (artworkUri?.length ?: 0) * 2L
            return size
        }

    constructor(config: MediaItemConfig) : super() {
        this.uri = config.uri
        this.mediaType = config.mediaType
        this.mimeType = config.mimeType
        this.title = config.title
        this.artist = config.artist
        this.album = config.album
        this.artworkUri = config.artworkUri
        this.durationMs = config.duration ?: 0.0
        this.drmType = config.drmType
        this.hasDrm = config.drmType != null
        this.headers = config.headers
        this.drmLicenseUri = config.drmLicenseUri
        this.drmHeaders = config.drmHeaders
        this.startPositionMs = config.startPositionMs
        this.endPositionMs = config.endPositionMs
    }

    /** Convenience constructor for a simple URI with no metadata. */
    constructor(uri: String) : super() {
        this.uri = uri
        this.mediaType = null
        this.mimeType = null
        this.title = null
        this.artist = null
        this.album = null
        this.artworkUri = null
        this.durationMs = 0.0
        this.hasDrm = false
        this.drmType = null
        this.headers = null
        this.drmLicenseUri = null
        this.drmHeaders = null
        this.startPositionMs = null
        this.endPositionMs = null
    }
}
