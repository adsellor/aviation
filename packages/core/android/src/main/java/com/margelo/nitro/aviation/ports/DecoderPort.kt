package com.margelo.nitro.aviation.ports

import androidx.media3.common.AudioAttributes
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.common.MediaItem as Media3MediaItem
import com.margelo.nitro.aviation.adapters.DecoderEventCallbacks

/**
 * DecoderPort — Hexagonal port interface for platform decoder adapters.
 *
 * The engine calls command methods (handleLoad, handlePlay, etc.) and
 * receives feedback via [DecoderEventCallbacks]. The adapter
 * implementation is the ONLY code that touches platform playback APIs.
 *
 * The default implementation is ExoPlayerDecoderAdapter. Future adapters
 * (e.g., web audio, test doubles) implement this same interface.
 *
 * Threading: all methods are posted to the main looper by the bridge.
 */
@UnstableApi
interface DecoderPort {
    /** Callbacks for reporting decoder events back to the engine. */
    val callbacks: DecoderEventCallbacks

    /** The underlying ExoPlayer instance, or null if not yet built. */
    val exoPlayer: ExoPlayer?

    // -- Playback Commands --

    /** Load media from URI. Called by the adapter pipeline terminal. */
    fun handleLoad(
        uri: String,
        mimeType: String? = null,
        headers: Map<String, String>? = null,
        startPositionMs: Double? = null,
        endPositionMs: Double? = null,
        drmConfiguration: Media3MediaItem.DrmConfiguration? = null,
        dataSourceFactory: DataSource.Factory? = null,
        title: String? = null,
        artist: String? = null,
        album: String? = null,
        artworkUri: String? = null
    )

    /** Load a pre-built MediaSource directly (used by cache/preload). */
    fun handleLoadMediaSource(
        mediaSource: Any,
        startPositionMs: Double? = null,
        endPositionMs: Double? = null,
        title: String? = null,
        artist: String? = null,
        album: String? = null,
        artworkUri: String? = null
    )

    fun handlePlay()
    fun handlePause()
    fun handleSeek(positionMs: Double)
    fun handleStop()
    fun handleDestroy()

    // -- Property Commands --

    fun handleSetRate(rate: Double)
    fun handleSetVolume(volume: Double)
    fun handleSetMuted(muted: Boolean, currentVolume: Double)
    fun setLoop(enabled: Boolean)
    fun setAudioAttributes(attrs: AudioAttributes)
}
