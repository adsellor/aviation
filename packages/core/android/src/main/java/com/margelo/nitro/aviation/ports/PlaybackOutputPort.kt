package com.margelo.nitro.aviation.ports

import com.margelo.nitro.aviation.adapters.DecoderEventCallbacks

/**
 * Media handed to an output when a load is redirected.
 *
 * Deliberately thin. [DecoderPort.handleLoad] carries DRM configuration, data
 * source factories and preloaded MediaSources — all local-playback machinery a
 * remote output has no use for and could not honour. An output gets the URI and
 * the metadata a receiver needs to display something.
 */
data class OutputMedia(
    val uri: String,
    val mimeType: String? = null,
    val title: String? = null,
    val artist: String? = null,
    val album: String? = null,
    val artworkUri: String? = null,
    val startPositionMs: Double? = null
)

/**
 * PlaybackOutputPort — hexagonal port for an output that owns playback instead
 * of the local decoder.
 *
 * When one is installed on the engine, decoder commands are redirected here
 * rather than to [DecoderPort], and this port reports position and state back
 * through the same [DecoderEventCallbacks] the decoder uses. The C coordinator
 * therefore keeps processing every command and stays authoritative: a redirected
 * play still transitions the machine to PLAYING, and everything downstream —
 * store, hooks, now-playing — is correct without knowing where audio is going.
 *
 * This is why the port exists rather than a second [DecoderPort]: that port is
 * typed against the local stack (ExoPlayer instances, Media3 MediaSources) which
 * a receiver cannot supply.
 *
 * Commands arrive on the main looper, matching [DecoderPort].
 */
interface PlaybackOutputPort {
    /** Feedback to the engine, in the vocabulary the decoder already reports. */
    val callbacks: DecoderEventCallbacks

    fun handleLoad(media: OutputMedia)
    fun handlePlay()
    fun handlePause()
    fun handleSeek(positionMs: Double)
    fun handleStop()
    fun handleSetRate(rate: Double)
    fun handleSetVolume(volume: Double)
    fun handleSetMuted(muted: Boolean)
}
