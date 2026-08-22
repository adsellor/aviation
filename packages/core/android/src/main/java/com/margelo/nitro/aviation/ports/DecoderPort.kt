package com.margelo.nitro.aviation.ports

import androidx.media3.common.AudioAttributes
import androidx.media3.common.util.UnstableApi
import com.margelo.nitro.aviation.AudioTrackSelection
import com.margelo.nitro.aviation.SubtitleTrackSelection
import com.margelo.nitro.aviation.VideoTrackSelection
import com.margelo.nitro.aviation.adapters.DecoderEventCallbacks

/**
 * DecoderPort — Hexagonal port interface for platform decoder adapters.
 *
 * The engine calls command methods (handleLoad, handlePlay, etc.) and
 * receives feedback via [DecoderEventCallbacks]. The adapter
 * implementation is the ONLY code that touches platform playback APIs;
 * everything crossing this interface speaks the domain's vocabulary —
 * URIs, milliseconds, selection policies. One deliberate exception:
 * [DecoderLoadRequest]'s interceptor cargo slots are Media3-typed. They
 * are opaque cargo attached by adapter-layer interceptors and read only
 * by the default Media3 decoder; see its class doc.
 *
 * The default implementation is ExoPlayerDecoderAdapter. Future adapters
 * (e.g., web audio, test doubles) implement this same interface. Code that
 * genuinely needs Media3 objects (ads SDKs, video surfaces) takes them from
 * the concrete [com.margelo.nitro.aviation.adapters.ExoPlayerDecoderAdapter],
 * not from this port.
 *
 * Threading: all methods are posted to the main looper by the bridge.
 */
@UnstableApi
interface DecoderPort {
    /** Callbacks for reporting decoder events back to the engine. */
    val callbacks: DecoderEventCallbacks

    /**
     * Load media per [request]. Interceptor payloads on the request take
     * precedence over building a source from [DecoderLoadRequest.uri].
     */
    fun handleLoad(request: DecoderLoadRequest)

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

    /**
     * Apply output routing preferences derived from the session config.
     * Kept platform-typed deliberately: both the producer (HybridAudioSession)
     * and sole consumer (ExoPlayerDecoderAdapter) are adapter-layer, and the
     * attribute semantics are defined by the platform, not by Aviation.
     */
    fun setAudioAttributes(attrs: AudioAttributes)

    // -- Track Selection (policies live in the adapter, not the engine) --

    fun handleSelectVideoTrack(selection: VideoTrackSelection)
    fun handleSelectSubtitleTrack(selection: SubtitleTrackSelection)
    fun handleSelectAudioTrack(selection: AudioTrackSelection)
}
