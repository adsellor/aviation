package com.margelo.nitro.aviation.adapters

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem as Media3MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Player.REPEAT_MODE_OFF
import androidx.media3.common.Player.REPEAT_MODE_ONE
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.MediaSource
import okhttp3.OkHttpClient

private const val TAG = "Aviation.Decoder"
private const val TIME_UPDATE_INTERVAL_MS = 250L

/**
 * DecoderState — Domain-agnostic decoder state reported back to the bridge.
 * Maps 1:1 to the C++ DecoderState enum in PlaybackState.hpp and the
 * iOS DecoderState enum in AVPlayerDecoderAdapter.swift.
 */
enum class DecoderState {
    IDLE, LOADING, READY, BUFFERING, ENDED, ERROR
}

/**
 * Callback interface for decoder events. The bridge sets these at init
 * and receives all platform events translated into domain-agnostic form.
 */
class DecoderEventCallbacks {
    /** Called when the decoder state changes (ready, buffering, ended, error). */
    var onStateChanged: ((DecoderState) -> Unit)? = null

    /** Called on periodic time updates (~250ms during playback). */
    var onTimeUpdate: ((currentMs: Double, durationMs: Double,
                        seekableStartMs: Double, seekableEndMs: Double,
                        isLive: Boolean) -> Unit)? = null

    /** Called when the decoder encounters an error. */
    var onError: ((message: String, code: String) -> Unit)? = null

    /** Called when the observed bitrate changes. */
    var onBitrateChange: ((bitrateBps: Long) -> Unit)? = null
}

/**
 * ExoPlayerDecoderAdapter — Wraps ExoPlayer as a hexagonal decoder port.
 *
 * This adapter is the ONLY class that touches ExoPlayer for playback.
 * It has zero knowledge of the domain state machine, queue, or Nitro bridge.
 *
 * Architecture:
 *   HybridPlaybackEngine bridge receives JS commands
 *     -> Calls methods on this adapter (handleLoad, handlePlay, etc.)
 *   This adapter observes ExoPlayer via Player.Listener
 *     -> Translates platform callbacks into DecoderState events
 *     -> Reports back via DecoderEventCallbacks
 *     -> Bridge forwards to domain state machine
 *
 * Threading:
 * All ExoPlayer access happens on the main looper (ExoPlayer's default).
 * Methods called from non-main threads post to mainHandler.
 * Callback dispatch uses a dedicated background HandlerThread to avoid
 * blocking the main thread (and video rendering) with Nitro/JNI calls.
 *
 * Cached state:
 * ExoPlayer enforces single-thread access (verifyApplicationThread), so
 * property getters cannot read directly from ExoPlayer on the JS thread.
 * Instead, position/duration/buffered values are cached in @Volatile fields
 * updated on every Player.Listener callback and the periodic time timer.
 */
@OptIn(UnstableApi::class)
class ExoPlayerDecoderAdapter(private val context: Context) {

    // MARK: - Callbacks

    val callbacks = DecoderEventCallbacks()

    // MARK: - ExoPlayer

    var exoPlayer: ExoPlayer? = null
        private set

    private val mainHandler = Handler(Looper.getMainLooper())

    // MARK: - Released flag

    @Volatile
    private var released = false

    // MARK: - Callback dispatch thread

    private val callbackThread = HandlerThread("Aviation.Callbacks").apply { start() }
    private val callbackHandler = Handler(callbackThread.looper)

    // MARK: - Cached state (@Volatile for cross-thread reads)

    @Volatile var cachedCurrentTimeMs: Double = 0.0; private set
    @Volatile var cachedDurationMs: Double = 0.0; private set
    @Volatile var cachedBufferedPositionMs: Double = 0.0; private set

    // MARK: - Buffer configuration

    /**
     * Buffer config data for DefaultLoadControl.
     * Set via setBufferConfig() before the first loadAndPlay().
     * Applied during ExoPlayer build in init block.
     */
    data class BufferConfigData(
        val minBufferMs: Int?,
        val maxBufferMs: Int?,
        val playBufferMs: Int?
    )

    /**
     * Buffer configuration. Must be set before the first handleLoad() call.
     * Applied during deferred ExoPlayer creation in ensurePlayerBuilt().
     */
    var bufferConfig: BufferConfigData? = null

    // MARK: - Ads integration hooks

    /**
     * Optional customizer for the ExoPlayer builder.
     *
     * Set by ads adapters (e.g., IMA) before the first loadAndPlay() to
     * inject ad-aware components (like ImaAdsLoader) into the ExoPlayer
     * build pipeline.
     *
     * Must be set before the first handleLoad() call. ExoPlayer creation
     * is deferred until the first load, so the customizer is guaranteed
     * to be applied if set during the VideoView attachment phase.
     */
    var playerBuilderCustomizer: ((ExoPlayer.Builder) -> ExoPlayer.Builder)? = null

    /**
     * Optional transformer for MediaItems during handleLoad().
     *
     * Set by ads adapters (e.g., IMA) to attach AdsConfiguration to
     * content MediaItems. Called on the main thread during handleLoad()
     * after buildMedia3Item() and before creating the MediaSource.
     *
     * The transformer receives the plain MediaItem and returns a
     * (possibly wrapped) MediaItem with AdsConfiguration if ads are
     * configured for the current content.
     */
    var mediaItemTransformer: ((Media3MediaItem) -> Media3MediaItem)? = null

    /**
     * Optional callback invoked once ExoPlayer is built.
     *
     * Set by ads adapters (e.g., IMA) to receive the ExoPlayer reference
     * for setPlayer() calls. Fires on the main thread immediately after
     * player creation. Only fires once per adapter lifetime.
     */
    var onPlayerReady: ((ExoPlayer) -> Unit)? = null

    // MARK: - Internal state

    private var currentRate: Double = 1.0
    private var loopEnabled = false
    private var itemIsReady = false

    @Volatile
    private var lastReportedBitrate: Long = 0L

    // MARK: - Time update timer

    private var timeUpdateRunnable: Runnable? = null

    // MARK: - Shared OkHttp client

    companion object {
        private val sharedOkHttpClient: OkHttpClient by lazy { OkHttpClient.Builder().build() }
    }

    // MARK: - ExoPlayer listener

    private val playerListener = object : Player.Listener {
        override fun onPlaybackStateChanged(playbackState: Int) {
            syncCachedPositions()
            when (playbackState) {
                Player.STATE_BUFFERING -> {
                    dispatchStateChanged(DecoderState.BUFFERING)
                }

                Player.STATE_READY -> {
                    if (!itemIsReady) {
                        itemIsReady = true
                        dispatchStateChanged(DecoderState.READY)
                    }
                    reportBitrateIfChanged()
                }

                Player.STATE_ENDED -> {
                    stopTimeUpdates()
                    val player = exoPlayer ?: return
                    if (player.repeatMode == REPEAT_MODE_ONE) return
                    dispatchStateChanged(DecoderState.ENDED)
                }

                Player.STATE_IDLE -> {
                    // No-op — fires after stop() or release().
                }
            }
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            syncCachedPositions()
            if (isPlaying) {
                // Decoder is actively playing — report READY (decoder providing frames).
                dispatchStateChanged(DecoderState.READY)
                startTimeUpdates()
            } else {
                stopTimeUpdates()
                // Don't report pause — pause is command-driven from the bridge.
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            syncCachedPositions()
            stopTimeUpdates()
            val msg = error.localizedMessage ?: "Playback error"
            val code = "PLAYER_ERROR_${error.errorCode}"
            callbackHandler.post {
                callbacks.onError?.invoke(msg, code)
            }
            dispatchStateChanged(DecoderState.ERROR)
        }

        override fun onPositionDiscontinuity(
            oldPosition: Player.PositionInfo,
            newPosition: Player.PositionInfo,
            reason: Int
        ) {
            syncCachedPositions()
        }

        override fun onEvents(player: Player, events: Player.Events) {
            if (events.contains(Player.EVENT_VIDEO_SIZE_CHANGED) ||
                events.contains(Player.EVENT_TRACKS_CHANGED)) {
                reportBitrateIfChanged()
            }
        }
    }

    // MARK: - Deferred player creation

    private var playerBuilt = false

    /**
     * Pending audio attributes to apply when the player is built.
     * setAudioAttributes() may be called before the first load, so we
     * cache the value and apply it during ensurePlayerBuilt().
     */
    private var pendingAudioAttributes: androidx.media3.common.AudioAttributes? = null

    /**
     * Build the ExoPlayer instance if not already built.
     *
     * Player creation is deferred until the first handleLoad() call to
     * guarantee that all customizers (ads, buffer config) have been set.
     * This eliminates the timing race where ExoPlayer was built in init
     * before ads adapters could inject their MediaSourceFactory.
     *
     * Must be called on the main thread.
     */
    private fun ensurePlayerBuilt() {
        if (playerBuilt || released) return
        playerBuilt = true

        val renderersFactory = DefaultRenderersFactory(context)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)
            .setEnableDecoderFallback(true)
            .forceEnableMediaCodecAsynchronousQueueing()
        var builder = ExoPlayer.Builder(context, renderersFactory)
            .setVideoScalingMode(C.VIDEO_SCALING_MODE_SCALE_TO_FIT)
            .setHandleAudioBecomingNoisy(true)

        // Apply buffer config if set before player creation
        val loadControl = bufferConfig?.let { config ->
            DefaultLoadControl.Builder()
                .setBufferDurationsMs(
                    config.minBufferMs
                        ?: DefaultLoadControl.DEFAULT_MIN_BUFFER_MS,
                    config.maxBufferMs
                        ?: DefaultLoadControl.DEFAULT_MAX_BUFFER_MS,
                    config.playBufferMs
                        ?: DefaultLoadControl.DEFAULT_BUFFER_FOR_PLAYBACK_MS,
                    DefaultLoadControl
                        .DEFAULT_BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS
                )
                .build()
        } ?: DefaultLoadControl()
        builder = builder.setLoadControl(loadControl)

        // Apply ads customizer if set (e.g., for IMA integration).
        // Because player creation is deferred until the first load,
        // the customizer is guaranteed to be set by now.
        playerBuilderCustomizer?.let { customizer ->
            builder = customizer(builder)
        }

        val player = builder.build()
        player.addListener(playerListener)

        // Apply any pending audio attributes
        pendingAudioAttributes?.let { player.setAudioAttributes(it, false) }

        // Apply pending loop mode
        player.repeatMode = if (loopEnabled) REPEAT_MODE_ONE else REPEAT_MODE_OFF

        exoPlayer = player

        // Notify ads adapters that the player is ready (for ImaAdsLoader.setPlayer())
        onPlayerReady?.invoke(player)
    }

    // MARK: - Command handlers

    /**
     * DECODER_LOAD — Load a new media item.
     *
     * Creates a Media3 MediaItem from the URI, applies headers/DRM/clipping/metadata,
     * and prepares ExoPlayer. Does NOT start playback.
     */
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
    ) {
        mainHandler.post {
            if (released) return@post
            ensurePlayerBuilt()
            val player = exoPlayer ?: return@post

            // Reset ready flag
            itemIsReady = false
            stopTimeUpdates()

            // Reset cached positions
            cachedCurrentTimeMs = 0.0
            cachedDurationMs = 0.0
            cachedBufferedPositionMs = 0.0

            // Reset ExoPlayer
            if (player.playbackState == Player.STATE_ENDED || player.isPlaying) {
                player.pause()
            }
            player.seekTo(0)

            // Build Media3 MediaItem
            var media3Item = buildMedia3Item(
                uri = uri, mimeType = mimeType,
                startPositionMs = startPositionMs, endPositionMs = endPositionMs,
                drmConfiguration = drmConfiguration,
                title = title, artist = artist, album = album, artworkUri = artworkUri
            )

            // Allow ads adapters to attach AdsConfiguration to the MediaItem
            mediaItemTransformer?.let { transformer ->
                media3Item = transformer(media3Item)
            }

            // Build upstream OkHttp factory (always — headers may be present)
            val upstream = OkHttpDataSource.Factory(sharedOkHttpClient)
            headers?.takeIf { it.isNotEmpty() }?.let { upstream.setDefaultRequestProperties(it) }

            // Use injected factory (cache-aware) or upstream directly
            val effectiveFactory = dataSourceFactory ?: upstream
            val mediaSourceFactory = DefaultMediaSourceFactory(effectiveFactory)
            player.setMediaSource(mediaSourceFactory.createMediaSource(media3Item))
            player.prepare()
        }
    }

    /**
     * Load a pre-constructed MediaSource directly (warm pool path).
     * Skips item/source construction — the MediaSource is already prepared
     * by PreloadAdapter through the full DRM+Cache pipeline.
     */
    fun handleLoadMediaSource(
        mediaSource: MediaSource,
        title: String? = null,
        artist: String? = null,
        album: String? = null,
        artworkUri: String? = null
    ) {
        mainHandler.post {
            if (released) return@post
            ensurePlayerBuilt()
            val player = exoPlayer ?: return@post

            // Reset ready flag
            itemIsReady = false
            stopTimeUpdates()

            // Reset cached positions
            cachedCurrentTimeMs = 0.0
            cachedDurationMs = 0.0
            cachedBufferedPositionMs = 0.0

            // Reset ExoPlayer
            if (player.playbackState == Player.STATE_ENDED || player.isPlaying) {
                player.pause()
            }
            player.seekTo(0)

            // Set the pre-built MediaSource directly
            player.setMediaSource(mediaSource)
            player.prepare()
        }
    }

    /** DECODER_PLAY — Start or resume playback. */
    fun handlePlay() {
        mainHandler.post {
            if (released) return@post
            val player = exoPlayer ?: return@post
            player.setPlaybackSpeed(currentRate.toFloat())
            player.play()
        }
    }

    /** DECODER_PAUSE — Pause playback. */
    fun handlePause() {
        mainHandler.post {
            if (released) return@post
            exoPlayer?.pause()
            syncCachedPositions()
        }
    }

    /** DECODER_SEEK — Seek to a position in milliseconds. */
    fun handleSeek(positionMs: Double) {
        mainHandler.post {
            if (released) return@post
            exoPlayer?.seekTo(positionMs.toLong())
        }
    }

    /** DECODER_STOP — Stop playback and clear the current item. */
    fun handleStop() {
        mainHandler.post {
            if (released) return@post
            stopTimeUpdates()
            exoPlayer?.stop()
            exoPlayer?.clearMediaItems()
            itemIsReady = false
            lastReportedBitrate = 0L
            cachedCurrentTimeMs = 0.0
            cachedDurationMs = 0.0
            cachedBufferedPositionMs = 0.0
        }
    }

    /** DECODER_DESTROY — Tear down all resources. */
    fun handleDestroy() {
        released = true
        mainHandler.post {
            stopTimeUpdates()
            callbackThread.quitSafely()
            exoPlayer?.removeListener(playerListener)
            exoPlayer?.release()
            exoPlayer = null
            itemIsReady = false
            lastReportedBitrate = 0L
        }
    }

    /** DECODER_SET_RATE — Update the playback rate. */
    fun handleSetRate(rate: Double) {
        currentRate = rate
        mainHandler.post {
            if (released) return@post
            val player = exoPlayer ?: return@post
            if (player.isPlaying) {
                player.setPlaybackSpeed(rate.toFloat())
            }
        }
    }

    /** DECODER_SET_VOLUME — Update volume. */
    fun handleSetVolume(volume: Double) {
        mainHandler.post {
            if (released) return@post
            exoPlayer?.volume = volume.toFloat()
        }
    }

    /** DECODER_SET_MUTED — Update muted state. */
    fun handleSetMuted(muted: Boolean, currentVolume: Double) {
        mainHandler.post {
            if (released) return@post
            exoPlayer?.volume = if (muted) 0f else currentVolume.toFloat()
        }
    }

    /** Set loop mode. */
    fun setLoop(enabled: Boolean) {
        loopEnabled = enabled
        mainHandler.post {
            if (released) return@post
            exoPlayer?.repeatMode = if (enabled) REPEAT_MODE_ONE else REPEAT_MODE_OFF
        }
    }

    /** Set audio attributes from AudioSession. */
    fun setAudioAttributes(attrs: androidx.media3.common.AudioAttributes) {
        pendingAudioAttributes = attrs
        mainHandler.post {
            if (released) return@post
            exoPlayer?.setAudioAttributes(attrs, false)
        }
    }

    // MARK: - Sync property reads (for bridge getters)

    /** Whether the current item is a live stream. */
    val isLiveStream: Boolean
        get() {
            val dur = exoPlayer?.duration ?: return false
            return dur == C.TIME_UNSET || dur == Long.MAX_VALUE
        }

    /** Seekable range start in milliseconds. */
    val seekableStartMs: Double
        get() {
            val player = exoPlayer ?: return 0.0
            val window = player.currentTimeline
            if (window.isEmpty) return 0.0
            val w = androidx.media3.common.Timeline.Window()
            player.currentTimeline.getWindow(player.currentMediaItemIndex, w)
            return if (w.isSeekable) (w.defaultPositionMs).toDouble() else 0.0
        }

    /** Seekable range end in milliseconds. */
    val seekableEndMs: Double
        get() {
            val player = exoPlayer ?: return cachedDurationMs
            val dur = player.duration
            return if (dur == C.TIME_UNSET) cachedDurationMs else dur.toDouble()
        }

    // MARK: - Private: state dispatch

    private fun dispatchStateChanged(state: DecoderState) {
        callbackHandler.post {
            callbacks.onStateChanged?.invoke(state)
        }
    }

    // MARK: - Private: cached position sync

    /** Sync cached positions from ExoPlayer. Must be called on main thread. */
    private fun syncCachedPositions() {
        val player = exoPlayer ?: return
        cachedCurrentTimeMs = player.currentPosition.toDouble()
        val dur = player.duration
        cachedDurationMs = if (dur == C.TIME_UNSET) 0.0 else dur.toDouble()
        cachedBufferedPositionMs = player.bufferedPosition.toDouble()
    }

    // MARK: - Private: time updates

    private fun startTimeUpdates() {
        stopTimeUpdates()
        val runnable = object : Runnable {
            override fun run() {
                if (released) return
                val player = exoPlayer ?: return
                val pos = player.currentPosition.toDouble()
                val dur = if (player.duration == C.TIME_UNSET) 0.0 else player.duration.toDouble()
                cachedCurrentTimeMs = pos
                cachedDurationMs = dur
                cachedBufferedPositionMs = player.bufferedPosition.toDouble()

                val isLive = isLiveStream
                val seekStart = seekableStartMs
                val seekEnd = seekableEndMs

                if (pos.isFinite() && dur.isFinite()) {
                    callbackHandler.post {
                        callbacks.onTimeUpdate?.invoke(pos, dur, seekStart, seekEnd, isLive)
                    }
                }
                mainHandler.postDelayed(this, TIME_UPDATE_INTERVAL_MS)
            }
        }
        timeUpdateRunnable = runnable
        mainHandler.postDelayed(runnable, TIME_UPDATE_INTERVAL_MS)
    }

    private fun stopTimeUpdates() {
        timeUpdateRunnable?.let { mainHandler.removeCallbacks(it) }
        timeUpdateRunnable = null
    }

    // MARK: - Private: bitrate change detection

    /**
     * Check if the observed bitrate has changed and report if so.
     * Must be called on the main thread (ExoPlayer's thread).
     */
    private fun reportBitrateIfChanged() {
        val player = exoPlayer ?: return
        val bitrate = player.videoFormat?.bitrate?.toLong()
            ?: player.audioFormat?.bitrate?.toLong()
            ?: return
        if (bitrate > 0 && bitrate != lastReportedBitrate) {
            lastReportedBitrate = bitrate
            callbackHandler.post {
                callbacks.onBitrateChange?.invoke(bitrate)
            }
        }
    }

    // MARK: - Private: build Media3 MediaItem

    @OptIn(UnstableApi::class)
    private fun buildMedia3Item(
        uri: String,
        mimeType: String? = null,
        startPositionMs: Double? = null,
        endPositionMs: Double? = null,
        drmConfiguration: Media3MediaItem.DrmConfiguration? = null,
        title: String? = null,
        artist: String? = null,
        album: String? = null,
        artworkUri: String? = null
    ): Media3MediaItem {
        val builder = Media3MediaItem.Builder()
            .setUri(Uri.parse(uri))

        mimeType?.let { builder.setMimeType(it) }

        // Clipping
        if (startPositionMs != null || endPositionMs != null) {
            val clipping = Media3MediaItem.ClippingConfiguration.Builder()
            startPositionMs?.let { clipping.setStartPositionMs(it.toLong()) }
            endPositionMs?.let { clipping.setEndPositionMs(it.toLong()) }
            builder.setClippingConfiguration(clipping.build())
        }

        // DRM configuration provided by pipeline DRM interceptor
        drmConfiguration?.let { builder.setDrmConfiguration(it) }

        // Metadata (for MediaSession/notification)
        val metadata = MediaMetadata.Builder()
        title?.let { metadata.setTitle(it) }
        artist?.let { metadata.setArtist(it) }
        album?.let { metadata.setAlbumTitle(it) }
        artworkUri?.let { metadata.setArtworkUri(Uri.parse(it)) }
        builder.setMediaMetadata(metadata.build())

        return builder.build()
    }
}
