package com.margelo.nitro.aviation.bridge

import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.util.Log
import androidx.annotation.Keep
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.aviation.ContextHolder
import com.margelo.nitro.aviation.DomainEvent
import com.margelo.nitro.aviation.DomainEventType
import com.margelo.nitro.aviation.HybridAudioSessionSpec
import com.margelo.nitro.aviation.HybridMediaItemSpec
import com.margelo.nitro.aviation.HybridPlaybackEngineSpec
import com.margelo.nitro.aviation.ItemSource
import com.margelo.nitro.aviation.MediaPosition
import com.margelo.nitro.aviation.NowPlayingInfo
import com.margelo.nitro.aviation.PlaybackMetricEvent
import com.margelo.nitro.aviation.PlaybackMetricType
import com.margelo.nitro.aviation.PlaybackState
import com.margelo.nitro.aviation.SubtitleTrack
import com.margelo.nitro.aviation.AudioTrack
import com.margelo.nitro.aviation.AvailableTracks
import com.margelo.nitro.aviation.AudioTrackSelection
import com.margelo.nitro.aviation.AudioTrackSelectionType
import com.margelo.nitro.aviation.SubtitleTrackSelection
import com.margelo.nitro.aviation.SubtitleTrackSelectionType
import com.margelo.nitro.aviation.VideoTrackSelection
import com.margelo.nitro.aviation.VideoTrackSelectionType
import com.margelo.nitro.aviation.RemoteCommand
import com.margelo.nitro.aviation.RemoteCommandEvent
import com.margelo.nitro.aviation.RepeatMode
import com.margelo.nitro.aviation.MediaType
import android.content.ComponentCallbacks2
import android.content.res.Configuration
import android.os.SystemClock
import com.margelo.nitro.aviation.AviationInterruptionMode
import com.margelo.nitro.aviation.BecomingNoisyBehavior
import com.margelo.nitro.aviation.BuildConfig
import com.margelo.nitro.aviation.TtffSource
import com.margelo.nitro.aviation.adapters.CacheAdapter
import com.margelo.nitro.aviation.adapters.DRMAdapter
import com.margelo.nitro.aviation.adapters.DecoderState
import com.margelo.nitro.aviation.adapters.ExoPlayerDecoderAdapter
import com.margelo.nitro.aviation.adapters.Media3SessionAdapter
import com.margelo.nitro.aviation.adapters.PreloadAdapter
import com.margelo.nitro.aviation.pipeline.AdapterPipeline
import com.margelo.nitro.aviation.pipeline.LoadContext
import okhttp3.OkHttpClient
import java.lang.ref.WeakReference
import com.margelo.nitro.aviation.player.HybridAudioSession
import com.margelo.nitro.aviation.player.HybridMediaItem
import com.margelo.nitro.core.Promise

private const val TAG = "Aviation.Engine"

/** Safely resolve a Nitro Promise, catching double-resolve exceptions. */
private fun Promise<Unit>.safeResolve() {
    try { resolve(Unit) } catch (e: Exception) {
        Log.w(TAG, "Promise already settled, ignoring resolve: ${e.message}")
    }
}

/** Safely reject a Nitro Promise, catching double-resolve exceptions. */
private fun <T> Promise<T>.safeReject(error: Throwable) {
    try { reject(error) } catch (e: Exception) {
        Log.w(TAG, "Promise already settled, ignoring reject: ${e.message}")
    }
}

/**
 * HybridPlaybackEngine — Unified playback interface for Android.
 *
 * Implements the Nitro HybridPlaybackEngineSpec. This is the single
 * HybridObject that JS interacts with for all playback operations.
 *
 * Architecture:
 *   JS -> HybridPlaybackEngine (this class)
 *       -> PlaybackCoordinatorJNI (Kotlin wrapper for C coordinator via JNI)
 *       -> Pure C AviationCoordinator (state machine, event bus, context, queue)
 *       -> Command events emitted on C EventBus
 *       -> This bridge subscribes and forwards to ExoPlayerDecoderAdapter
 *       -> Decoder reports back via callbacks
 *       -> This bridge translates to coordinator.onDecoderEvent()
 *       -> Domain events emitted on C EventBus
 *       -> This bridge subscribes and fires JS callbacks
 *
 * The C coordinator is the SINGLE SOURCE OF TRUTH for:
 * - Playback state machine (state transitions)
 * - Auto-play logic
 * - Interruption handling
 * - Playback properties (rate, volume, muted, loop)
 * - Queue management (items, shuffle, repeat, navigation, auto-advance)
 *
 * This bridge layer manages:
 * - Promise tracking (Nitro-level concern)
 * - Media session (Media3SessionAdapter)
 * - Threading (main looper for ExoPlayer, callback thread for JS)
 * - JS callback registration and dispatch
 * - HybridMediaItem <-> C AviationMediaItem conversion
 *
 * Threading:
 * ExoPlayer access happens on the main looper. Nitro calls from JS thread.
 * Property getters use @Volatile cached values. Callbacks dispatched on a
 * dedicated background HandlerThread to avoid blocking video rendering.
 * The C coordinator is thread-safe (internal pthread_mutex).
 */
/** Command guard interface for suppressing commands during ad breaks. */
interface CommandGuard {
    fun shouldSuppressCommand(commandType: Int): Boolean
}

@DoNotStrip
@Keep
@OptIn(UnstableApi::class)
class HybridPlaybackEngine : HybridPlaybackEngineSpec() {

    companion object {
        // Decoder command ordinals live in DecoderCommandRouting, next to the
        // policy that routes them.

        // Remaining CommandType ordinals (from aviation_types.h)
        private const val CMD_AUDIO_SESSION_ACTIVATE = 9
        private const val CMD_AUDIO_SESSION_DEACTIVATE = 10
        private const val CMD_VIDEO_SURFACE_ATTACH = 14
        private const val CMD_VIDEO_SURFACE_DETACH = 15

        // DomainEventType ordinals are generated in DomainEvents.kt, from the
        // same header that drives the C event bus.
    }

    // MARK: - Context

    private val context = ContextHolder.appContext
        ?: throw IllegalStateException("ContextHolder.appContext is null — ensure AviationInitProvider ran")

    override val engineId: String = java.util.UUID.randomUUID().toString()

    // MARK: - C Domain Core (via JNI bridge)

    private val coordinator = PlaybackCoordinatorJNI.create()

    // MARK: - Adapters

    private val okHttpClient = OkHttpClient()
    private var decoder: com.margelo.nitro.aviation.ports.DecoderPort? = null
    private var pendingAudioAttributes: androidx.media3.common.AudioAttributes? = null
    private val sessionAdapter: com.margelo.nitro.aviation.ports.NowPlayingPort = Media3SessionAdapter(context)
    private val cacheAdapter = CacheAdapter(context, okHttpClient)
    private var boundAudioSession: HybridAudioSession? = null

    // MARK: - Pipeline

    private val pipeline = AdapterPipeline()
    private val drmAdapter = DRMAdapter()
    private lateinit var preloadAdapter: PreloadAdapter

    // MARK: - Plugin hooks

    /**
     * Owner-keyed so two plugin packages — IMA and the recorder, say — cannot
     * strip each other's guard. A bare slot would let whichever unbinds last
     * clear a guard it never installed, silently un-suppressing play and seek
     * mid-ad-break. Mirrors the iOS installCommandGuard(owner:)/
     * clearCommandGuard(owner:) contract.
     */
    private val commandGuardSlot = OwnerKeyedSlot<CommandGuard>()

    fun installCommandGuard(owner: Any, guard: CommandGuard) {
        commandGuardSlot.set(owner, guard)
    }

    /** No-op unless [owner] still holds the guard. */
    fun clearCommandGuard(owner: Any) {
        commandGuardSlot.clear(owner)
    }

    private fun shouldSuppressCommand(commandType: Int): Boolean =
        commandGuardSlot.get()?.shouldSuppressCommand(commandType) == true

    /**
     * The output that currently owns playback, if any. Owner-keyed on the same
     * reasoning as the command guard: whichever package installed it is the only
     * one that may take it away.
     */
    private val outputSlot = OwnerKeyedSlot<com.margelo.nitro.aviation.ports.PlaybackOutputPort>()

    fun installPlaybackOutput(
        owner: Any,
        port: com.margelo.nitro.aviation.ports.PlaybackOutputPort
    ) {
        outputSlot.set(owner, port)
        wireOutputCallbacks(port)
    }

    /** No-op unless [owner] still holds the output. */
    fun clearPlaybackOutput(owner: Any) {
        outputSlot.clear(owner)?.let { detachCallbacks(it.callbacks) }
    }

    // MARK: - VideoView sidecar attachments

    /**
     * Builds the per-attach attachment handed to AviationVideoViewPlugin
     * implementations. Mirrors iOS notifyVideoViewAttachedWithAttachment:
     * plugins bind through the attachment and never see this engine.
     */
    fun createVideoViewAttachment(
        container: android.view.ViewGroup,
        adTagUrl: String
    ): AviationVideoViewAttachment = AviationVideoViewAttachment(
        engineId = engineId,
        engine = this,
        container = container,
        decoderAdapter = decoder as ExoPlayerDecoderAdapter,
        adTagUrl = adTagUrl
    )

    fun contentPauseRequested() = coordinator.contentPauseRequested()

    fun contentResumeRequested() = coordinator.contentResumeRequested()

    fun emitAdDomainEvent(
        type: Int,
        breakIndex: Int,
        breakTimeMs: Double,
        totalAdsInBreak: Int,
        adId: String?,
        title: String?,
        durationMs: Double,
        currentMs: Double,
        adIndexInBreak: Int,
        adTotalAdsInBreak: Int,
        isSkippable: Boolean,
        skipOffsetMs: Double,
        errorMessage: String?
    ) {
        coordinator.emitDomainAdEvent(
            type = type,
            breakIndex = breakIndex,
            breakTimeMs = breakTimeMs,
            totalAdsInBreak = totalAdsInBreak,
            adId = adId,
            title = title,
            durationMs = durationMs,
            currentMs = currentMs,
            adIndexInBreak = adIndexInBreak,
            adTotalAdsInBreak = adTotalAdsInBreak,
            isSkippable = isSkippable,
            skipOffsetMs = skipOffsetMs,
            errorMessage = errorMessage
        )
    }

    // MARK: - Threading

    private val mainHandler = Handler(Looper.getMainLooper())
    private val callbackThread = HandlerThread("Aviation.EngineCallbacks").apply { start() }
    private val callbackHandler = Handler(callbackThread.looper)

    // MARK: - Domain state (cached from C domain events for sync reads)

    @Volatile private var _state: PlaybackState = PlaybackState.IDLE
    @Volatile private var _currentItem: HybridMediaItemSpec? = null
    @Volatile private var _currentItemSource: ItemSource = ItemSource.NONE
    @Volatile private var _isLive: Boolean = false
    @Volatile private var _mediaPosition: MediaPosition = MediaPosition(
        currentMs = 0.0, durationMs = 0.0, seekableStartMs = 0.0, seekableEndMs = 0.0,
        isLive = false, progress = 0.0, liveEdgeOffsetMs = 0.0, isAtLiveEdge = false
    )

    // Player properties (cached for sync reads; source of truth is C coordinator)
    @Volatile private var _volume: Double = 1.0
    @Volatile private var _rate: Double = 1.0
    @Volatile private var _muted: Boolean = false
    @Volatile private var _loop: Boolean = false

    // Queue: Keep Kotlin-side array of HybridMediaItemSpec references for JS access.
    // The C core owns the queue data (items, index, shuffle, repeat).
    // We mirror items here so we can return HybridMediaItemSpec objects to JS.
    private val _queueItemRefs = mutableListOf<HybridMediaItemSpec>()

    // MARK: - TTFF tracking

    private var ttffTotalStart: Long = 0
    private var ttffDecoderStart: Long = 0
    private var ttffSource: String = "cold"
    private var ttffUri: String = ""
    private var ttffPending: Boolean = false

    // MARK: - Promise tracking

    private var loadPromise: Promise<Unit>? = null
    private var playPromise: Promise<Unit>? = null
    private var seekPromise: Promise<Unit>? = null

    /** Last decoder error details for promise rejections. */
    private var lastErrorMessage: String? = null
    private var lastErrorCode: String? = null

    // MARK: - EventBus subscription IDs

    private var commandSubId: Int = 0
    private var domainSubId: Int = 0

    // MARK: - Released flag

    @Volatile private var released = false

    internal val isReleased: Boolean
        get() = released

    // MARK: - Listener generation

    @Volatile private var listenerGeneration: Int = 0

    // MARK: - JS callbacks

    // Single shared lock for all 8 callback arrays.
    // Acquired briefly for snapshot-copy or clear — never held during callback invocation.
    private val callbackLock = Any()

    // Subscription-ID tracking (mirrors C event bus pattern, per D-04)
    private var nextCallbackId: Int = 1

     private val stateChangeCallbacks = LinkedHashMap<Int, (PlaybackState) -> Unit>()
    private val mediaPositionChangeCallbacks = ArrayList<(MediaPosition) -> Unit>()
    private val currentItemChangeCallbacks = ArrayList<(HybridMediaItemSpec?, ItemSource) -> Unit>()
    private val remoteCommandCallbacks = ArrayList<(RemoteCommandEvent) -> Unit>()
    private val errorCallbacks = ArrayList<(String, String) -> Unit>()
    private val playbackEndedCallbacks = ArrayList<() -> Unit>()
    private val queueEndCallbacks = ArrayList<() -> Unit>()
    private val queueChangeCallbacks = ArrayList<() -> Unit>()
    private val playbackMetricCallbacks = ArrayList<(PlaybackMetricEvent) -> Unit>()
    private val domainEventCallbacks = ArrayList<(DomainEvent) -> Unit>()
    private val tracksAvailableCallbacks = ArrayList<(AvailableTracks) -> Unit>()
    private val itemChangeCallbacks = ArrayList<() -> Unit>()

    // MARK: - Track state (cached for sync property reads)

    @Volatile private var _availableSubtitleTracks: Array<SubtitleTrack> = emptyArray()
    @Volatile private var _availableAudioTracks: Array<AudioTrack> = emptyArray()

    // MARK: - Session attached flag

    private var sessionAttached = false

    override val memorySize: Long get() = 512L

    // MARK: - Initialization

    init {
        pipeline.addInterceptor(drmAdapter) // DRM is first in chain
        // Cache interceptor — after DRM so it can check ctx.hasDrm
        cacheAdapter.cacheEventEmitter = { type, uri, bytes ->
            coordinator.emitDomainCacheEvent(type, uri, bytes)
            val metricType = if (type == DomainEvents.CACHE_HIT) PlaybackMetricType.CACHEHIT else PlaybackMetricType.CACHEMISS
            val metric = PlaybackMetricEvent(
                type = metricType,
                uri = uri,
                bytes = if (type == DomainEvents.CACHE_HIT) bytes.toDouble() else null,
                layer = null,
                durationMs = null,
                source = null,
                error = null
            )
            callbackHandler.post {
                val snapshot: List<(PlaybackMetricEvent) -> Unit>
                synchronized(callbackLock) { snapshot = ArrayList(playbackMetricCallbacks) }
                for (cb in snapshot) cb(metric)
            }
        }
        pipeline.addInterceptor(cacheAdapter) // Cache is second in chain

        // Preload adapter — after DRM and Cache so warm items go through full pipeline
        preloadAdapter = PreloadAdapter(
            cacheAdapter = cacheAdapter,
            drmAdapter = drmAdapter,
            pipeline = WeakReference(pipeline),
            okHttpClient = okHttpClient,
            preloadEventEmitter = { type, uri, layer, durationMs, error ->
                coordinator.emitDomainPreloadEvent(type, uri, layer, durationMs, error)
            },
            metricCallback = { metric ->
                callbackHandler.post {
                    val snapshot: List<(PlaybackMetricEvent) -> Unit>
                    synchronized(callbackLock) { snapshot = ArrayList(playbackMetricCallbacks) }
                    for (cb in snapshot) cb(metric)
                }
            }
        )
        pipeline.addInterceptor(preloadAdapter) // Preload is third in chain

        wireSessionCallbacks()
        subscribeToCoordinatorEvents()
    }

    // MARK: - Decoder Registration

    /**
     * Activate the default platform decoder (ExoPlayer).
     * Called by plugins during setup. Core never creates a decoder itself.
     */
    override fun activateDefaultDecoder() {
        if (decoder != null) return // already activated
        registerDecoder(ExoPlayerDecoderAdapter(context))
    }

    /**
     * Register a decoder adapter. Wires callbacks to the C coordinator.
     */
    fun registerDecoder(newDecoder: com.margelo.nitro.aviation.ports.DecoderPort) {
        decoder = newDecoder
        wireDecoderCallbacks()
        pendingAudioAttributes?.let { newDecoder.setAudioAttributes(it) }
    }

    // MARK: - Memory pressure callbacks

    private val memoryCallbacks = object : ComponentCallbacks2 {
        override fun onTrimMemory(level: Int) {
            if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) {
                preloadAdapter.handleTrimMemory()
            }
        }
        override fun onConfigurationChanged(newConfig: Configuration) {}
        override fun onLowMemory() { preloadAdapter.handleTrimMemory() }
    }

    init {
        // Register for memory pressure events (must be after memoryCallbacks is initialized)
        context.registerComponentCallbacks(memoryCallbacks)

        // Last init block on purpose: the registry is global, so `this` must be
        // fully constructed before anything can look it up.
        AviationEngineRegistry.register(this)
    }

    /**
     * Wire an output's callbacks into the coordinator. Position and state from a
     * remote output must reach the state machine exactly as the decoder's do, or
     * the machine would keep reporting whatever the (idle) local decoder last said.
     */
    private fun wireOutputCallbacks(
        port: com.margelo.nitro.aviation.ports.PlaybackOutputPort
    ) {
        port.callbacks.onStateChanged = { decoderState ->
            coordinator.onDecoderStateChanged(decoderState.ordinal)
        }
        port.callbacks.onTimeUpdate = { currentMs, durationMs, seekStart, seekEnd, isLive ->
            coordinator.onDecoderTimeUpdate(
                currentMs = currentMs.toLong(),
                durationMs = if (isLive) Long.MAX_VALUE else durationMs.toLong(),
                seekableStartMs = seekStart.toLong(),
                seekableEndMs = seekEnd.toLong(),
                isLive = isLive
            )
        }
        port.callbacks.onError = { message, code ->
            coordinator.onDecoderError(message, code)
        }
    }

    private fun detachCallbacks(callbacks: com.margelo.nitro.aviation.adapters.DecoderEventCallbacks) {
        callbacks.onStateChanged = null
        callbacks.onTimeUpdate = null
        callbacks.onError = null
    }

    /** Wire the decoder adapter's callbacks to feed into the C coordinator. */
    private fun wireDecoderCallbacks() {
        val decoder = this.decoder ?: return
        decoder.callbacks.onStateChanged = { decoderState ->
            coordinator.onDecoderStateChanged(decoderState.ordinal)
        }

        decoder.callbacks.onTimeUpdate = { currentMs, durationMs, seekStart, seekEnd, isLive ->
            coordinator.onDecoderTimeUpdate(
                currentMs = currentMs.toLong(),
                durationMs = if (isLive) Long.MAX_VALUE else durationMs.toLong(),
                seekableStartMs = seekStart.toLong(),
                seekableEndMs = seekEnd.toLong(),
                isLive = isLive
            )
        }

        decoder.callbacks.onError = { message, code ->
            coordinator.onDecoderError(message, code)
        }

        decoder.callbacks.onBitrateChange = { bitrateBps ->
            coordinator.onDecoderBitrateChanged(bitrateBps)
        }

        decoder.callbacks.onTracksDiscovered = { subtitleTracks, audioTracks ->
            // Cache for sync property reads (volatile ensures visibility)
            _availableSubtitleTracks = subtitleTracks
            _availableAudioTracks = audioTracks

            // Fire JS callbacks (already on callbackHandler thread from decoder)
            val tracks = AvailableTracks(subtitleTracks = subtitleTracks, audioTracks = audioTracks)
            val snapshot: List<(AvailableTracks) -> Unit>
            synchronized(callbackLock) { snapshot = ArrayList(tracksAvailableCallbacks) }
            for (cb in snapshot) cb(tracks)
        }
    }

    /** Subscribe to the C coordinator's EventBus for command and domain events. */
    private fun subscribeToCoordinatorEvents() {
        // Subscribe to COMMAND events — execute decoder adapter operations
        commandSubId = coordinator.subscribeCommands(object : PlaybackCoordinatorJNI.CommandEventCallback {
            override fun onCommandEvent(
                type: Int, uri: String, mediaType: Int,
                positionMs: Long, rate: Double, volume: Double,
                muted: Boolean, nativeHandle: Long
            ) {
                mainHandler.post {
                    handleCommandEvent(type, uri, mediaType, positionMs, rate, volume, muted, nativeHandle)
                }
            }
        })

        // Subscribe to DOMAIN events — update cached state and fire JS callbacks
        domainSubId = coordinator.subscribeDomain(object : PlaybackCoordinatorJNI.DomainEventCallback {
            override fun onDomainEvent(
                type: Int, oldState: Int, newState: Int,
                posCurrentMs: Long, posDurationMs: Long,
                posSeekableStartMs: Long, posSeekableEndMs: Long,
                posIsLive: Boolean,
                itemSource: Int, queueIndex: Int,
                errorMessage: String, errorCode: String,
                rate: Double, volume: Double, muted: Boolean,
                videoBitrateBps: Long, audioBitrateBps: Long,
                cacheUri: String, cacheBytes: Long,
                preloadUri: String, preloadLayer: Int,
                preloadDurationMs: Long, preloadError: String,
                ttffMs: Long, ttffSource: String, ttffUri: String,
                adBreakIndex: Int, adBreakTimeMs: Double, breakTotalAds: Int,
                adId: String?, adTitle: String?,
                adDurationMs: Double, adCurrentMs: Double,
                adIndexInBreak: Int, adTotalAdsInBreak: Int,
                isSkippable: Boolean, skipOffsetMs: Double,
                adErrorMessage: String?,
                interruptionBegan: Boolean, interruptionShouldResume: Boolean,
                interruptionPolicy: Int
            ) {
                mainHandler.post {
                    handleDomainEvent(type, oldState, newState,
                        posCurrentMs, posDurationMs, posSeekableStartMs, posSeekableEndMs, posIsLive,
                        itemSource, queueIndex, errorMessage, errorCode, rate, volume, muted,
                        videoBitrateBps, audioBitrateBps,
                        cacheUri, cacheBytes, preloadUri, preloadLayer, preloadDurationMs, preloadError,
                        ttffMs, ttffSource, ttffUri,
                        adBreakIndex, adBreakTimeMs, breakTotalAds, adId, adTitle,
                        adDurationMs, adCurrentMs, adIndexInBreak, adTotalAdsInBreak,
                        isSkippable, skipOffsetMs, adErrorMessage,
                        interruptionBegan, interruptionShouldResume, interruptionPolicy)
                }
            }
        })
    }

    private fun wireSessionCallbacks() {
        sessionAdapter.onRemoteCommand = { command, positionMs, intervalMs ->
            // Execute default action if not overridden
            if (!sessionAdapter.isCommandOverridden(command)) {
                executeDefaultRemoteAction(command, positionMs, intervalMs)
            }
            // Always notify JS
            val event = RemoteCommandEvent(command = command, positionMs = positionMs, intervalMs = intervalMs)
            callbackHandler.post {
                val snapshot: List<(RemoteCommandEvent) -> Unit>
                synchronized(callbackLock) { snapshot = ArrayList(remoteCommandCallbacks) }
                for (cb in snapshot) cb(event)
            }
        }
    }

    // MARK: - Command Event Handler (from C coordinator via EventBus)

    /** Handle command events from the C state machine. */
    private fun handleCommandEvent(
        type: Int, uri: String, mediaType: Int,
        positionMs: Long, rate: Double, volume: Double,
        muted: Boolean, nativeHandle: Long
    ) {
        if (released) return  // Guard: no event processing after release()
        // Decoder commands require a registered decoder. Non-decoder commands
        // (audio session, etc.) are handled below regardless.
        val decoder = this.decoder
        val output = outputSlot.get()

        // One decision, taken in one place. routeDecoderCommand owns which
        // commands consult the guard and which may be redirected; everything
        // below only marshals arguments to the sink it names.
        if (type in DecoderCommand.ALL) {
            when (routeDecoderCommand(type, output != null, ::shouldSuppressCommand)) {
                CommandSink.SUPPRESSED -> {
                    if (BuildConfig.DEBUG) Log.d(TAG, "Command $type suppressed by command guard")
                }
                CommandSink.OUTPUT -> dispatchToOutput(type, output!!, uri, positionMs, rate, volume, muted)
                CommandSink.DECODER -> dispatchToDecoder(type, decoder, uri, mediaType, positionMs, rate, volume, muted)
            }
            return
        }

        when (type) {
            CMD_AUDIO_SESSION_ACTIVATE -> {
                // Android handles audio focus via AudioAttributes on the ExoPlayer instance.
                // No explicit session activate needed — AudioAttributes.USAGE_MEDIA is set.
                if (BuildConfig.DEBUG) Log.d(TAG, "Audio session activate — no-op on Android (AudioAttributes handles focus)")
            }
            CMD_AUDIO_SESSION_DEACTIVATE -> {
                // Android handles audio focus release via ExoPlayer lifecycle.
                if (BuildConfig.DEBUG) Log.d(TAG, "Audio session deactivate — no-op on Android")
            }
            CMD_VIDEO_SURFACE_ATTACH -> {
                // Video surface attachment handled by HybridVideoView directly
                if (BuildConfig.DEBUG) Log.d(TAG, "Video surface attach — handled by HybridVideoView")
            }
            CMD_VIDEO_SURFACE_DETACH -> {
                // Video surface detachment handled by HybridVideoView directly
                if (BuildConfig.DEBUG) Log.d(TAG, "Video surface detach — handled by HybridVideoView")
            }
            else -> {
                Log.w(TAG, "Unhandled command type: $type")
            }
        }
    }

    /**
     * Marshals a command to an output. No policy here — routeDecoderCommand
     * already decided this command belongs to the output.
     */
    private fun dispatchToOutput(
        type: Int,
        output: com.margelo.nitro.aviation.ports.PlaybackOutputPort,
        uri: String,
        positionMs: Long,
        rate: Double,
        volume: Double,
        muted: Boolean
    ) {
        when (type) {
            DecoderCommand.LOAD -> {
                // The load pipeline is local-playback machinery — cache, warm
                // pool, DRM, data source factories. None of it applies to a
                // remote output, which takes the URI and metadata as-is.
                val item = _currentItem as? com.margelo.nitro.aviation.player.HybridMediaItem
                output.handleLoad(
                    com.margelo.nitro.aviation.ports.OutputMedia(
                        uri = uri,
                        mimeType = item?.mimeType,
                        title = item?.title,
                        artist = item?.artist,
                        album = item?.album,
                        artworkUri = item?.artworkUri,
                        startPositionMs = item?.startPositionMs
                    )
                )
            }
            DecoderCommand.PLAY -> output.handlePlay()
            DecoderCommand.PAUSE -> output.handlePause()
            DecoderCommand.SEEK -> output.handleSeek(positionMs.toDouble())
            DecoderCommand.STOP -> output.handleStop()
            DecoderCommand.SET_RATE -> output.handleSetRate(rate)
            DecoderCommand.SET_VOLUME -> output.handleSetVolume(volume)
            DecoderCommand.SET_MUTED -> output.handleSetMuted(muted)
        }
    }

    /** Marshals a command to the local decoder. */
    private fun dispatchToDecoder(
        type: Int,
        decoder: com.margelo.nitro.aviation.ports.DecoderPort?,
        uri: String,
        mediaType: Int,
        positionMs: Long,
        rate: Double,
        volume: Double,
        muted: Boolean
    ) {
        when (type) {
            DecoderCommand.LOAD -> {
                if (decoder == null) {
                    Log.w(TAG, "DECODER_LOAD — no decoder registered. Call activateDefaultDecoder() first.")
                    return
                }
                // TTFF: capture total start time
                ttffTotalStart = SystemClock.elapsedRealtime()
                ttffPending = true

                val context = LoadContext.fromCommandEvent(uri, mediaType, _currentItem)

                pipeline.dispatchLoad(
                    uri = uri,
                    mediaType = mediaType,
                    context = context
                ) { ctx ->
                    // TTFF: determine source and capture decoder start
                    ttffSource = when {
                        ctx.preloadedMediaSource != null -> "warm_pool"
                        ctx.cacheHit -> "cache_hit"
                        else -> "cold"
                    }
                    ttffUri = ctx.uri
                    ttffDecoderStart = SystemClock.elapsedRealtime()

                    // Reset stale track state from previous item
                    _availableSubtitleTracks = emptyArray()
                    _availableAudioTracks = emptyArray()

                    // Check for warm pool MediaSource first
                    val preloadedMediaSource = ctx.preloadedMediaSource
                    if (preloadedMediaSource != null) {
                        decoder.handleLoadMediaSource(
                            mediaSource = preloadedMediaSource,
                            title = ctx.nativeItem?.title,
                            artist = ctx.nativeItem?.artist,
                            album = ctx.nativeItem?.album,
                            artworkUri = ctx.nativeItem?.artworkUri
                        )
                    } else {
                        // Existing path: build from URI + DRM config + dataSourceFactory
                        decoder.handleLoad(
                            uri = ctx.uri,
                            mimeType = ctx.nativeItem?.mimeType,
                            headers = ctx.nativeItem?.headers,
                            startPositionMs = ctx.nativeItem?.startPositionMs,
                            endPositionMs = ctx.nativeItem?.endPositionMs,
                            drmConfiguration = ctx.drmConfiguration,
                            dataSourceFactory = ctx.dataSourceFactory,
                            title = ctx.nativeItem?.title,
                            artist = ctx.nativeItem?.artist,
                            album = ctx.nativeItem?.album,
                            artworkUri = ctx.nativeItem?.artworkUri
                        )
                    }
                    ensureSessionAttached()
                }
            }
            DecoderCommand.PLAY -> decoder?.handlePlay()
            DecoderCommand.PAUSE -> decoder?.handlePause()
            DecoderCommand.SEEK -> decoder?.handleSeek(positionMs.toDouble())
            DecoderCommand.STOP -> decoder?.handleStop()
            DecoderCommand.DESTROY -> decoder?.handleDestroy()
            DecoderCommand.SET_RATE -> decoder?.handleSetRate(rate)
            DecoderCommand.SET_VOLUME -> decoder?.handleSetVolume(volume)
            DecoderCommand.SET_MUTED -> decoder?.handleSetMuted(muted, volume)
        }
    }

    // MARK: - Domain Event Handler (from C coordinator via EventBus)

    /** Handle domain events from the C coordinator. */
    private fun handleDomainEvent(
        type: Int, oldState: Int, newState: Int,
        posCurrentMs: Long, posDurationMs: Long,
        posSeekableStartMs: Long, posSeekableEndMs: Long,
        posIsLive: Boolean,
        itemSource: Int, queueIndex: Int,
        errorMessage: String, errorCode: String,
        rate: Double, volume: Double, muted: Boolean,
        videoBitrateBps: Long, audioBitrateBps: Long,
        cacheUri: String, cacheBytes: Long,
        preloadUri: String, preloadLayer: Int,
        preloadDurationMs: Long, preloadError: String,
        ttffMs: Long, ttffSource: String, ttffUri: String,
        adBreakIndex: Int, adBreakTimeMs: Double, breakTotalAds: Int,
        adId: String?, adTitle: String?,
        adDurationMs: Double, adCurrentMs: Double,
        adIndexInBreak: Int, adTotalAdsInBreak: Int,
        isSkippable: Boolean, skipOffsetMs: Double,
        adErrorMessage: String?,
        interruptionBegan: Boolean, interruptionShouldResume: Boolean, interruptionPolicy: Int
    ) {
        if (released) return  // Guard: no event processing after release()

        // Generic lossless forwarder — every event reaches JS subscribers,
        // including types the per-type switch below does not handle (ads).
        if (domainEventCallbacks.isNotEmpty()) {
            val jsEvent = buildJsDomainEvent(
                type, oldState, newState,
                posCurrentMs, posDurationMs, posSeekableStartMs, posSeekableEndMs, posIsLive,
                itemSource, queueIndex, errorMessage, errorCode, rate, volume, muted,
                videoBitrateBps, audioBitrateBps,
                cacheUri, cacheBytes, preloadUri, preloadLayer, preloadDurationMs, preloadError,
                ttffMs, ttffSource, ttffUri,
                adBreakIndex, adBreakTimeMs, breakTotalAds, adId, adTitle,
                adDurationMs, adCurrentMs, adIndexInBreak, adTotalAdsInBreak,
                isSkippable, skipOffsetMs, adErrorMessage,
                interruptionBegan, interruptionShouldResume, interruptionPolicy
            )
            if (jsEvent != null) {
                callbackHandler.post {
                    val snapshot: List<(DomainEvent) -> Unit>
                    synchronized(callbackLock) { snapshot = ArrayList(domainEventCallbacks) }
                    for (cb in snapshot) cb(jsEvent)
                }
            }
        }

        when (type) {
            DomainEvents.STATE_CHANGED -> {
                val newPlaybackState = intToPlaybackState(newState)
                val oldPlaybackState = intToPlaybackState(oldState)
                _state = newPlaybackState
                if (BuildConfig.DEBUG) Log.d(TAG, "State: $oldPlaybackState -> $newPlaybackState")

                // TTFF: emit on first playing state after load
                if (newPlaybackState == PlaybackState.PLAYING && ttffPending) {
                    val now = SystemClock.elapsedRealtime()
                    val ttffTotalMs = now - ttffTotalStart
                    val ttffDecoderMs = now - ttffDecoderStart
                    ttffPending = false

                    // Emit via JNI to C event bus
                    coordinator.emitDomainTtffEvent(ttffTotalMs, ttffSource, ttffUri)

                    // Map source string to TtffSource enum
                    val sourceEnum = when (ttffSource) {
                        "warm_pool" -> TtffSource.WARMPOOL
                        "cache_hit" -> TtffSource.CACHEHIT
                        else -> TtffSource.COLD
                    }

                    // Emit via onPlaybackMetric callbacks
                    val totalMetric = PlaybackMetricEvent(
                        type = PlaybackMetricType.TTFFTOTAL,
                        uri = ttffUri,
                        durationMs = ttffTotalMs.toDouble(),
                        source = sourceEnum,
                        bytes = null, layer = null, error = null
                    )
                    val decoderMetric = PlaybackMetricEvent(
                        type = PlaybackMetricType.TTFFDECODER,
                        uri = ttffUri,
                        durationMs = ttffDecoderMs.toDouble(),
                        source = sourceEnum,
                        bytes = null, layer = null, error = null
                    )
                    callbackHandler.post {
                        val snapshot: List<(PlaybackMetricEvent) -> Unit>
                        synchronized(callbackLock) { snapshot = ArrayList(playbackMetricCallbacks) }
                        for (cb in snapshot) {
                            cb(totalMetric)
                            cb(decoderMetric)
                        }
                    }
                }

                // Reset TTFF on error
                if (newPlaybackState == PlaybackState.ERROR) {
                    ttffPending = false
                }

                val stateSnapshot: List<(PlaybackState) -> Unit>
                synchronized(callbackLock) { stateSnapshot = ArrayList(stateChangeCallbacks.values) }
                if (stateSnapshot.isNotEmpty()) {
                    callbackHandler.post {
                        for (cb in stateSnapshot) cb(newPlaybackState)
                    }
                }

                // Resolve/reject promises based on state transitions
                handlePromisesForStateChange(oldPlaybackState, newPlaybackState)
            }

            DomainEvents.POSITION_UPDATED -> {
                _isLive = posIsLive

                val progress: Double = if (posIsLive || posDurationMs <= 0) {
                    0.0
                } else {
                    (posCurrentMs.toDouble() / posDurationMs.toDouble()).coerceIn(0.0, 1.0)
                }

                val liveEdgeOffset: Double
                val atLiveEdge: Boolean
                if (posIsLive) {
                    liveEdgeOffset = maxOf(0.0, (posSeekableEndMs - posCurrentMs).toDouble())
                    atLiveEdge = liveEdgeOffset < 15000
                } else {
                    liveEdgeOffset = 0.0
                    atLiveEdge = false
                }

                val jsDurationMs = if (posIsLive) Double.POSITIVE_INFINITY else posDurationMs.toDouble()

                _mediaPosition = MediaPosition(
                    currentMs = posCurrentMs.toDouble(),
                    durationMs = jsDurationMs,
                    seekableStartMs = posSeekableStartMs.toDouble(),
                    seekableEndMs = posSeekableEndMs.toDouble(),
                    isLive = posIsLive,
                    progress = progress,
                    liveEdgeOffsetMs = liveEdgeOffset,
                    isAtLiveEdge = atLiveEdge
                )

                val posSnapshot: List<(MediaPosition) -> Unit>
                synchronized(callbackLock) { posSnapshot = ArrayList(mediaPositionChangeCallbacks) }
                if (posSnapshot.isNotEmpty()) {
                    val pos = _mediaPosition
                    callbackHandler.post {
                        for (cb in posSnapshot) cb(pos)
                    }
                }
            }

            DomainEvents.CURRENT_ITEM_CHANGED -> {
                if (queueIndex >= 0) {
                    synchronized(_queueItemRefs) {
                        // A queue mutation can race this event, making the event's index
                        // stale — fall back to the coordinator's live index, and never
                        // leave _currentItem = null with source = QUEUE.
                        val item = _queueItemRefs.getOrNull(queueIndex)
                            ?: _queueItemRefs.getOrNull(coordinator.queueGetIndex())
                        if (item != null) {
                            _currentItem = item
                            _currentItemSource = ItemSource.QUEUE
                        }
                    }
                }
                fireCurrentItemChangeCallbacks()

                // Pre-acquire DRM for next item
                val nextIndex = queueIndex.toInt() + 1
                synchronized(_queueItemRefs) {
                    if (nextIndex in 0 until _queueItemRefs.size) {
                        drmAdapter.preAcquireForNextItem(_queueItemRefs[nextIndex])
                    }
                }

                // Trigger preload for upcoming items
                val upcomingItems = resolveUpcomingItems(preloadAdapter.itemCount)
                preloadAdapter.preloadUpcomingItems(upcomingItems)

                // Native sidecars (e.g. IMA) re-arm on item change
                val itemChangeSnapshot: List<() -> Unit>
                synchronized(callbackLock) { itemChangeSnapshot = ArrayList(itemChangeCallbacks) }
                if (itemChangeSnapshot.isNotEmpty()) {
                    callbackHandler.post {
                        for (cb in itemChangeSnapshot) cb()
                    }
                }
            }

            DomainEvents.QUEUE_ITEM_CHANGED -> {
                val queueChangeSnapshot: List<() -> Unit>
                synchronized(callbackLock) { queueChangeSnapshot = ArrayList(queueChangeCallbacks) }
                if (queueChangeSnapshot.isNotEmpty()) {
                    callbackHandler.post {
                        for (cb in queueChangeSnapshot) cb()
                    }
                }

                // Queue mutation may change the next item — re-check pre-acquisition
                val nextIdx = queueIndex.toInt() + 1
                synchronized(_queueItemRefs) {
                    if (nextIdx in 0 until _queueItemRefs.size) {
                        drmAdapter.preAcquireForNextItem(_queueItemRefs[nextIdx])
                    }
                }

                // Trigger preload for upcoming items
                val upcomingItemsQ = resolveUpcomingItems(preloadAdapter.itemCount)
                preloadAdapter.preloadUpcomingItems(upcomingItemsQ)
            }

            DomainEvents.PLAYBACK_ENDED -> {
                val endedSnapshot: List<() -> Unit>
                synchronized(callbackLock) { endedSnapshot = ArrayList(playbackEndedCallbacks) }
                callbackHandler.post {
                    for (cb in endedSnapshot) cb()
                }
                // Auto-advance queue via C coordinator
                handleQueueAutoAdvance()
            }

            DomainEvents.ERROR_OCCURRED -> {
                // Capture for promise rejections — fires before state change to ERROR
                lastErrorMessage = errorMessage
                lastErrorCode = errorCode
                val errorSnapshot: List<(String, String) -> Unit>
                synchronized(callbackLock) { errorSnapshot = ArrayList(errorCallbacks) }
                callbackHandler.post {
                    for (cb in errorSnapshot) cb(errorMessage, errorCode)
                }
            }

            DomainEvents.RATE_CHANGED -> {
                _rate = rate
            }

            DomainEvents.VOLUME_CHANGED -> {
                _volume = volume
            }

            DomainEvents.MUTED_CHANGED -> {
                _muted = muted
            }

            DomainEvents.QUEUE_END -> {
                val queueEndSnapshot: List<() -> Unit>
                synchronized(callbackLock) { queueEndSnapshot = ArrayList(queueEndCallbacks) }
                callbackHandler.post {
                    for (cb in queueEndSnapshot) cb()
                }
            }

            DomainEvents.BITRATE_CHANGED -> {
                if (BuildConfig.DEBUG) Log.d(TAG, "Bitrate changed: video=$videoBitrateBps audio=$audioBitrateBps")
                // Phase 4 will wire this to JS onBitrateChange callbacks
            }
        }
    }

    /** C ordinal -> generated JSI enum, via the shared camelCase vocabulary. */
    private fun domainEventTypeOf(type: Int): DomainEventType? =
        DomainEvents.jsName(type)?.let { DomainEventType.valueOf(it.uppercase()) }

    /**
     * Defaults-carrying constructor so per-type builders only pass the fields
     * their event populates. The nitrogen data class has no default values.
     */
    @Suppress("LongParameterList")
    private fun jsDomainEvent(
        type: DomainEventType,
        queueIndex: Double? = null,
        oldState: PlaybackState? = null,
        newState: PlaybackState? = null,
        position: MediaPosition? = null,
        itemSource: ItemSource? = null,
        errorMessage: String? = null,
        errorCode: String? = null,
        rate: Double? = null,
        volume: Double? = null,
        muted: Boolean? = null,
        uri: String? = null,
        bytes: Double? = null,
        layer: Double? = null,
        durationMs: Double? = null,
        source: TtffSource? = null,
        error: String? = null,
        videoBitrateBps: Double? = null,
        audioBitrateBps: Double? = null,
        adBreakIndex: Double? = null,
        adBreakTimeMs: Double? = null,
        totalAdsInBreak: Double? = null,
        adId: String? = null,
        adTitle: String? = null,
        adDurationMs: Double? = null,
        adCurrentMs: Double? = null,
        adIndexInBreak: Double? = null,
        isSkippable: Boolean? = null,
        skipOffsetMs: Double? = null,
        began: Boolean? = null,
        shouldResume: Boolean? = null,
        resumePolicy: AviationInterruptionMode? = null
    ): DomainEvent = DomainEvent(
        type, queueIndex, oldState, newState, position, itemSource,
        errorMessage, errorCode, rate, volume, muted,
        uri, bytes, layer, durationMs, source, error,
        videoBitrateBps, audioBitrateBps,
        adBreakIndex, adBreakTimeMs, totalAdsInBreak, adId, adTitle,
        adDurationMs, adCurrentMs, adIndexInBreak, isSkippable, skipOffsetMs,
        began, shouldResume, resumePolicy
    )

    @Suppress("LongMethod", "LongParameterList")
    private fun buildJsDomainEvent(
        type: Int, oldState: Int, newState: Int,
        posCurrentMs: Long, posDurationMs: Long,
        posSeekableStartMs: Long, posSeekableEndMs: Long,
        posIsLive: Boolean,
        itemSource: Int, queueIndex: Int,
        errorMessage: String, errorCode: String,
        rate: Double, volume: Double, muted: Boolean,
        videoBitrateBps: Long, audioBitrateBps: Long,
        cacheUri: String, cacheBytes: Long,
        preloadUri: String, preloadLayer: Int,
        preloadDurationMs: Long, preloadError: String,
        ttffMs: Long, ttffSource: String, ttffUri: String,
        adBreakIndex: Int, adBreakTimeMs: Double, breakTotalAds: Int,
        adId: String?, adTitle: String?,
        adDurationMs: Double, adCurrentMs: Double,
        adIndexInBreak: Int, adTotalAdsInBreak: Int,
        isSkippable: Boolean, skipOffsetMs: Double,
        adErrorMessage: String?,
        interruptionBegan: Boolean, interruptionShouldResume: Boolean, interruptionPolicy: Int
    ): DomainEvent? {
        val eventType = domainEventTypeOf(type) ?: return null
        return when (type) {
            DomainEvents.STATE_CHANGED -> jsDomainEvent(
                type = eventType,
                oldState = intToPlaybackState(oldState),
                newState = intToPlaybackState(newState)
            )

            DomainEvents.POSITION_UPDATED -> {
                val progress = if (posIsLive || posDurationMs <= 0) 0.0
                else (posCurrentMs.toDouble() / posDurationMs.toDouble()).coerceIn(0.0, 1.0)
                val liveEdgeOffset =
                    if (posIsLive) maxOf(0.0, (posSeekableEndMs - posCurrentMs).toDouble()) else 0.0
                jsDomainEvent(
                    type = eventType,
                    position = MediaPosition(
                        currentMs = posCurrentMs.toDouble(),
                        durationMs = if (posIsLive) Double.POSITIVE_INFINITY else posDurationMs.toDouble(),
                        seekableStartMs = posSeekableStartMs.toDouble(),
                        seekableEndMs = posSeekableEndMs.toDouble(),
                        isLive = posIsLive,
                        progress = progress,
                        liveEdgeOffsetMs = liveEdgeOffset,
                        isAtLiveEdge = posIsLive && liveEdgeOffset < 15000
                    )
                )
            }

            DomainEvents.CURRENT_ITEM_CHANGED -> jsDomainEvent(
                type = eventType,
                queueIndex = queueIndex.toDouble(),
                itemSource = ItemSource.entries.getOrNull(itemSource)
            )

            DomainEvents.ERROR_OCCURRED -> jsDomainEvent(
                type = eventType,
                errorMessage = errorMessage,
                errorCode = errorCode
            )

            DomainEvents.RATE_CHANGED -> jsDomainEvent(type = eventType, rate = rate)
            DomainEvents.VOLUME_CHANGED -> jsDomainEvent(type = eventType, volume = volume)
            DomainEvents.MUTED_CHANGED -> jsDomainEvent(type = eventType, muted = muted)

            DomainEvents.CACHE_HIT, DomainEvents.CACHE_MISS ->
                jsDomainEvent(
                    type = eventType,
                    uri = cacheUri,
                    bytes = cacheBytes.takeIf { it > 0 }?.toDouble()
                )

            DomainEvents.PRELOAD_STARTED, DomainEvents.PRELOAD_COMPLETED ->
                jsDomainEvent(
                    type = eventType,
                    uri = preloadUri,
                    layer = preloadLayer.toDouble(),
                    durationMs = preloadDurationMs.takeIf { it > 0 }?.toDouble()
                )

            DomainEvents.TTFF -> jsDomainEvent(
                type = eventType,
                uri = ttffUri,
                durationMs = ttffMs.toDouble(),
                source = when (ttffSource) {
                    "warm_pool" -> TtffSource.WARMPOOL
                    "cache_hit" -> TtffSource.CACHEHIT
                    else -> TtffSource.COLD
                }
            )

            DomainEvents.BITRATE_CHANGED -> jsDomainEvent(
                type = eventType,
                videoBitrateBps = videoBitrateBps.takeIf { it > 0 }?.toDouble(),
                audioBitrateBps = audioBitrateBps.takeIf { it > 0 }?.toDouble()
            )

            DomainEvents.INTERRUPTION -> jsDomainEvent(
                type = eventType,
                began = interruptionBegan,
                shouldResume = interruptionShouldResume,
                resumePolicy = when (interruptionPolicy) {
                    0 -> AviationInterruptionMode.RESUME
                    1 -> AviationInterruptionMode.PAUSE
                    else -> AviationInterruptionMode.IGNORE
                }
            )

            else -> jsDomainEvent(
                type = eventType,
                queueIndex = queueIndex.toDouble(),
                adBreakIndex = adBreakIndex.toDouble(),
                adBreakTimeMs = adBreakTimeMs,
                totalAdsInBreak = breakTotalAds.toDouble(),
                adId = adId?.takeIf { it.isNotEmpty() },
                adTitle = adTitle?.takeIf { it.isNotEmpty() },
                adDurationMs = adDurationMs,
                adCurrentMs = adCurrentMs,
                adIndexInBreak = adIndexInBreak.toDouble(),
                isSkippable = isSkippable,
                skipOffsetMs = skipOffsetMs,
                error = adErrorMessage?.takeIf { it.isNotEmpty() }
            )
        }
    }

    /** Resolve or reject pending promises based on state transitions from the C coordinator. */
    private fun handlePromisesForStateChange(oldState: PlaybackState, newState: PlaybackState) {        when {
            oldState == PlaybackState.LOADING && newState == PlaybackState.READY -> {
                loadPromise?.safeResolve()
                loadPromise = null
            }
            newState == PlaybackState.PLAYING -> {
                playPromise?.safeResolve()
                playPromise = null
                loadPromise?.safeResolve()
                loadPromise = null
            }
            newState == PlaybackState.ERROR -> {
                val desc = lastErrorMessage ?: "Playback error"
                val errCode = lastErrorCode ?: "UNKNOWN"
                val error = RuntimeException("$desc [$errCode]")
                lastErrorMessage = null
                lastErrorCode = null
                loadPromise?.safeReject(error)
                loadPromise = null
                playPromise?.safeReject(error)
                playPromise = null
                // CRSH-04: Also reject seekPromise on error
                seekPromise?.safeReject(error)
                seekPromise = null
            }
            newState == PlaybackState.STOPPED -> {
                seekPromise?.safeResolve()
                seekPromise = null
            }
        }
    }

    // MARK: - Playback State (sync reads — cached from domain events)

    override val state: PlaybackState get() = _state

    override val mediaPosition: MediaPosition get() = _mediaPosition

    override val currentItem: HybridMediaItemSpec? get() = _currentItem

    override val currentItemSource: ItemSource get() = _currentItemSource

    override val isLive: Boolean get() = _isLive

    override val isPlaying: Boolean get() = _state == PlaybackState.PLAYING

    override val isPaused: Boolean get() = _state == PlaybackState.PAUSED

    override val isLoaded: Boolean
        get() {
            val s = _state
            return s == PlaybackState.READY || s == PlaybackState.PLAYING ||
                   s == PlaybackState.PAUSED || s == PlaybackState.BUFFERING
        }

    override val availableSubtitleTracks: Array<SubtitleTrack> get() = _availableSubtitleTracks

    override val availableAudioTracks: Array<AudioTrack> get() = _availableAudioTracks

    // MARK: - Player Properties (sync get/set — C coordinator is source of truth)

    override var volume: Double
        get() = _volume
        set(value) {
            _volume = value
            coordinator.setVolume(value)
        }

    override var rate: Double
        get() = _rate
        set(value) {
            _rate = value
            coordinator.setRate(value)
        }

    override var muted: Boolean
        get() = _muted
        set(value) {
            _muted = value
            coordinator.setMuted(value)
        }

    override var loop: Boolean
        get() = _loop
        set(value) {
            _loop = value
            coordinator.setLoop(value)
            decoder?.setLoop(value)
        }

    // MARK: - Playback Commands (routed through C coordinator)

    override fun load(item: HybridMediaItemSpec): Promise<Unit> {
        val promise = Promise<Unit>()

        mainHandler.post {
            if (released) {
                promise.safeReject(RuntimeException("Engine released"))
                return@post
            }

            resolvePendingPromises() // superseded by this newer load

            // Update Kotlin-side item tracking
            _currentItem = item
            _currentItemSource = ItemSource.DIRECT

            loadPromise = promise

            // Build item params for C coordinator
            val mediaItem = item as? HybridMediaItem
            coordinator.load(
                itemId = item.uri,
                uri = item.uri,
                mediaType = mediaItem?.mediaType?.ordinal ?: 0,
                title = mediaItem?.title,
                artist = mediaItem?.artist,
                album = mediaItem?.album,
                artworkUri = mediaItem?.artworkUri,
                durationHintMs = 0,
                nativeHandle = 0, // Not using native handle on Android (using _currentItem ref instead)
                source = ItemSource.DIRECT.ordinal,
                queueIndex = -1
            )
        }

        return promise
    }

    override fun loadAndPlay(item: HybridMediaItemSpec): Promise<Unit> {
        val promise = Promise<Unit>()

        mainHandler.post {
            if (released) {
                promise.safeReject(RuntimeException("Engine released"))
                return@post
            }

            resolvePendingPromises() // superseded by this newer loadAndPlay

            // Update Kotlin-side item tracking
            _currentItem = item
            _currentItemSource = ItemSource.DIRECT

            loadPromise = promise

            // Build item params for C coordinator
            val mediaItem = item as? HybridMediaItem
            coordinator.loadAndPlay(
                itemId = item.uri,
                uri = item.uri,
                mediaType = mediaItem?.mediaType?.ordinal ?: 0,
                title = mediaItem?.title,
                artist = mediaItem?.artist,
                album = mediaItem?.album,
                artworkUri = mediaItem?.artworkUri,
                durationHintMs = 0,
                nativeHandle = 0, // Not using native handle on Android (using _currentItem ref instead)
                source = ItemSource.DIRECT.ordinal,
                queueIndex = -1
            )
        }

        return promise
    }

    override fun play(): Promise<Unit> {
        val promise = Promise<Unit>()

        mainHandler.post {
            if (released) {
                promise.safeReject(RuntimeException("Engine released"))
                return@post
            }

            val currentState = _state
            if (currentState == PlaybackState.PLAYING) {
                promise.safeResolve()
                return@post
            }

            // Idle — need to load first.
            if (currentState == PlaybackState.IDLE) {
                promise.safeReject(RuntimeException("Cannot play: no media loaded"))
                return@post
            }
            // Buffering = auto-resumes when data arrives.
            if (currentState == PlaybackState.BUFFERING) {
                promise.safeResolve()
                return@post
            }
            if (currentState != PlaybackState.READY &&
                currentState != PlaybackState.PAUSED &&
                currentState != PlaybackState.LOADING &&
                currentState != PlaybackState.ERROR &&
                currentState != PlaybackState.STOPPED
            ) {
                promise.safeReject(RuntimeException("Cannot play from state '${currentState.name.lowercase()}'"))
                return@post
            }

            playPromise?.safeResolve() // superseded by this newer play()
            playPromise = promise

            // Route through C coordinator — it will emit DECODER_PLAY command
            coordinator.play()
        }

        return promise
    }

    override fun pause(): Promise<Unit> {
        val promise = Promise<Unit>()
        mainHandler.post {
            if (released) {
                promise.safeReject(RuntimeException("Engine released"))
                return@post
            }
            coordinator.pause()
            promise.safeResolve()
        }
        return promise
    }

    override fun stop(): Promise<Unit> {
        val promise = Promise<Unit>()
        mainHandler.post {
            if (released) {
                promise.safeReject(RuntimeException("Engine released"))
                return@post
            }
            rejectPendingPromises("Engine stopped")
            coordinator.stop()
            _currentItem = null
            _currentItemSource = ItemSource.NONE
            fireCurrentItemChangeCallbacks()
            _mediaPosition = MediaPosition(
                currentMs = 0.0, durationMs = 0.0, seekableStartMs = 0.0, seekableEndMs = 0.0,
                isLive = false, progress = 0.0, liveEdgeOffsetMs = 0.0, isAtLiveEdge = false
            )
            promise.safeResolve()
        }
        return promise
    }

    override fun seekTo(positionMs: Double): Promise<Unit> {
        val promise = Promise<Unit>()
        mainHandler.post {
            if (released) {
                promise.safeReject(RuntimeException("Engine released"))
                return@post
            }
            seekPromise?.safeResolve()
            seekPromise = promise

            coordinator.seekTo(positionMs.toLong())

            mainHandler.postDelayed({
                if (seekPromise === promise) {
                    seekPromise = null
                    promise.safeResolve()
                }
            }, 100)
        }
        return promise
    }

    override fun release() {
        released = true
        AviationEngineRegistry.unregister(engineId)
        rejectPendingPromises("Engine released")
        listenerGeneration++
        boundAudioSession = null
        clearAllCallbacks()

        mainHandler.post {
            preloadAdapter.teardown()
            drmAdapter.teardown()
            try { context.unregisterComponentCallbacks(memoryCallbacks) } catch (_: Exception) {}
            coordinator.destroy()
            decoder?.handleDestroy()
            sessionAdapter.detach()
            // OkHttp cleanup: dispatched to background thread — evictAll() closes
            // sockets which throws NetworkOnMainThreadException on main thread.
            callbackHandler.post {
                okHttpClient.dispatcher.executorService.shutdown()
                okHttpClient.connectionPool.evictAll()
            }
            callbackThread.quitSafely()
        }
    }

    // MARK: - Queue (delegated to C coordinator via JNI)

    override fun setQueue(items: Array<HybridMediaItemSpec>) {
        synchronized(_queueItemRefs) {
            _queueItemRefs.clear()
            _queueItemRefs.addAll(items)
        }

        val n = items.size
        val itemIds = Array(n) { items[it].uri }
        val uris = Array(n) { items[it].uri }
        val mediaTypes = IntArray(n) { (items[it] as? HybridMediaItem)?.mediaType?.ordinal ?: 0 }
        val titles = Array<String?>(n) { (items[it] as? HybridMediaItem)?.title }
        val artists = Array<String?>(n) { (items[it] as? HybridMediaItem)?.artist }
        val albums = Array<String?>(n) { (items[it] as? HybridMediaItem)?.album }
        val artworkUris = Array<String?>(n) { (items[it] as? HybridMediaItem)?.artworkUri }
        val durationHints = LongArray(n) { 0L }

        coordinator.queueSet(itemIds, uris, mediaTypes, titles, artists, albums, artworkUris, durationHints, n)
    }

    override fun addToQueue(item: HybridMediaItemSpec) {
        synchronized(_queueItemRefs) {
            _queueItemRefs.add(item)
        }
        val mediaItem = item as? HybridMediaItem
        coordinator.queueAdd(
            itemId = item.uri, uri = item.uri,
            mediaType = mediaItem?.mediaType?.ordinal ?: 0,
            title = mediaItem?.title, artist = mediaItem?.artist,
            album = mediaItem?.album, artworkUri = mediaItem?.artworkUri,
            durationHintMs = 0
        )
    }

    override fun insertInQueue(item: HybridMediaItemSpec, afterIndex: Double) {
        val idx = afterIndex.toInt()
        synchronized(_queueItemRefs) {
            if (idx < 0 || idx >= _queueItemRefs.size) return
            _queueItemRefs.add(idx + 1, item)
        }
        val mediaItem = item as? HybridMediaItem
        coordinator.queueInsertAfter(
            itemId = item.uri, uri = item.uri,
            mediaType = mediaItem?.mediaType?.ordinal ?: 0,
            title = mediaItem?.title, artist = mediaItem?.artist,
            album = mediaItem?.album, artworkUri = mediaItem?.artworkUri,
            durationHintMs = 0, afterIndex = idx
        )
    }

    override fun removeFromQueue(index: Double) {
        val idx = index.toInt()
        synchronized(_queueItemRefs) {
            if (idx < 0 || idx >= _queueItemRefs.size) return
            _queueItemRefs.removeAt(idx)
        }
        coordinator.queueRemove(idx)
    }

    override fun moveInQueue(fromIndex: Double, toIndex: Double) {
        val from = fromIndex.toInt()
        val to = toIndex.toInt()
        synchronized(_queueItemRefs) {
            if (from < 0 || from >= _queueItemRefs.size) return
            if (to < 0 || to >= _queueItemRefs.size) return
            val item = _queueItemRefs.removeAt(from)
            _queueItemRefs.add(to, item)
        }
        coordinator.queueMove(from, to)
    }

    override fun clearQueue() {
        synchronized(_queueItemRefs) {
            _queueItemRefs.clear()
        }
        coordinator.queueClear()
    }

    override fun skipToNext(): Promise<Unit> {
        val promise = Promise<Unit>()
        mainHandler.post {
            if (released) {
                promise.safeReject(RuntimeException("Engine released"))
                return@post
            }
            resolvePendingPromises() // superseded by this newer navigation
            loadPromise = promise

            val newIndex = coordinator.skipNext()
            if (newIndex < 0) {
                loadPromise = null
                promise.safeReject(RuntimeException("Queue ended"))
                return@post
            }
        }
        return promise
    }

    override fun skipToPrevious(): Promise<Unit> {
        val promise = Promise<Unit>()
        mainHandler.post {
            if (released) {
                promise.safeReject(RuntimeException("Engine released"))
                return@post
            }
            resolvePendingPromises() // superseded by this newer navigation
            loadPromise = promise

            val newIndex = coordinator.skipPrevious()
            if (newIndex < 0) {
                loadPromise = null
                promise.safeReject(RuntimeException("No previous item"))
                return@post
            }
        }
        return promise
    }

    override fun skipToIndex(index: Double, autoPlay: Boolean): Promise<Unit> {
        val idx = index.toInt()
        synchronized(_queueItemRefs) {
            if (idx < 0 || idx >= _queueItemRefs.size) {
                val promise = Promise<Unit>()
                promise.safeReject(RuntimeException("Index $idx out of range"))
                return promise
            }
        }

        val promise = Promise<Unit>()
        mainHandler.post {
            if (released) {
                promise.safeReject(RuntimeException("Engine released"))
                return@post
            }
            resolvePendingPromises() // superseded by this newer navigation
            loadPromise = promise

            val result = coordinator.skipToIndex(idx, autoPlay)
            if (result < 0) {
                loadPromise = null
                promise.safeReject(RuntimeException("Index $idx out of range"))
                return@post
            }
        }
        return promise
    }

    override val queueItems: Array<HybridMediaItemSpec>
        get() = synchronized(_queueItemRefs) { _queueItemRefs.toTypedArray() }

    override val queueIndex: Double get() = coordinator.queueGetIndex().toDouble()

    override val queueCount: Double get() = coordinator.queueGetCount().toDouble()

    override var repeatMode: RepeatMode
        get() {
            return when (coordinator.queueGetRepeat()) {
                0 -> RepeatMode.OFF
                1 -> RepeatMode.ONE
                2 -> RepeatMode.ALL
                else -> RepeatMode.OFF
            }
        }
        set(value) {
            coordinator.queueSetRepeat(value.ordinal)
        }

    override var shuffleEnabled: Boolean
        get() = coordinator.queueGetShuffle()
        set(value) {
            coordinator.queueSetShuffle(value)
        }

    // MARK: - Now Playing / Remote Commands

    override fun setEnabledCommands(commands: Array<RemoteCommand>) {
        sessionAdapter.setEnabledCommands(commands.toSet())
    }

    override fun setCompactCommands(commands: Array<RemoteCommand>) {
        // Android: Media3 manages compact view layout automatically.
    }

    override fun setSkipIntervalMs(intervalMs: Double) {
        sessionAdapter.setSkipInterval(intervalMs)
    }

    override fun updateNowPlaying(info: NowPlayingInfo) {
        sessionAdapter.updateNowPlayingInfo(info)
    }

    override fun overrideRemoteCommand(command: RemoteCommand) {
        sessionAdapter.overrideCommand(command)
    }

    override fun clearRemoteCommandOverride(command: RemoteCommand) {
        sessionAdapter.clearCommandOverride(command)
    }

    // MARK: - Imperative Preload

    override fun preload(items: Array<HybridMediaItemSpec>) {
        preloadAdapter.preloadItems(items.toList())
    }

    // MARK: - Preload Configuration

    override fun setPreloadConfig(config: com.margelo.nitro.aviation.PreloadConfig) {
        config.itemCount?.let { count ->
            preloadAdapter.itemCount = count.toInt().coerceIn(1, 5)
        }
        config.ttlSeconds?.let { ttl ->
            preloadAdapter.ttlMs = (maxOf(30.0, ttl) * 1000).toLong()
        }
    }

    // MARK: - Buffer Configuration

    override fun setBufferConfig(config: com.margelo.nitro.aviation.BufferConfig) {
        val bufferData = ExoPlayerDecoderAdapter.BufferConfigData(
            minBufferMs = config.minBufferMs?.toInt(),
            maxBufferMs = config.maxBufferMs?.toInt(),
            playBufferMs = config.playBufferMs?.toInt()
        )
        (decoder as? ExoPlayerDecoderAdapter)?.bufferConfig = bufferData
    }

    // MARK: - Cache Max Size

    override fun setCacheMaxSize(sizeBytes: Double) {
        cacheAdapter.setCacheMaxSize(sizeBytes.toLong())
    }

    // MARK: - Preload Enable/Disable

    override fun setPreloadEnabled(enabled: Boolean) {
        preloadAdapter.enabled = enabled
    }

    // MARK: - Cache Management

    override fun clearCache(): Promise<Unit> {
        val promise = Promise<Unit>()
        Thread {
            cacheAdapter.clearCache()
            promise.safeResolve()
        }.start()
        return promise
    }

    override fun getCacheSize(): Double {
        return cacheAdapter.getCacheSizeBytes().toDouble()
    }

    override fun isCached(uri: String): Boolean {
        return cacheAdapter.isCached(uri)
    }

    override fun setCacheEnabled(enabled: Boolean) {
        cacheAdapter.cacheEnabled = enabled
    }

    // MARK: - Audio Session

    override fun setAudioSession(session: HybridAudioSessionSpec) {
        val audioSession = session as? HybridAudioSession ?: return
        // Retained: the engine is the interruption sensor's canonical
        // consumer, forwarding focus loss/gain into the C coordinator so the
        // default pause/resume path works headlessly and flows through the
        // same state machine as every other transport change. The sensor
        // forwards through a weak reference — a session outliving its engine
        // must not pin it. Last binder wins: sessions are process-scoped
        // (F2), so a second player binding the same session takes over.
        boundAudioSession = audioSession
        val engineRef = WeakReference(this)
        audioSession.onInterruption { began, shouldResume ->
            engineRef.get()?.let { engine ->
                engine.coordinator.onInterruption(began, shouldResume)
            }
        }
        audioSession.audioAttributes?.let { attrs ->
            pendingAudioAttributes = attrs
            decoder?.setAudioAttributes(attrs)
        }
    }

    // MARK: - Events (callback registration)

    // Synchronous callback registration: previously each method posted to
    // mainHandler, which created a race where the C coordinator could
    // emit an event before main-handler had run the registration post.
    // Now we register under callbackLock immediately so events emitted
    // right after registration always see the new entries.
    /**
     * Register a state-change listener guarded by the current listener
     * generation, returning a removal closure. Shared by onStateChange and
     * subscribeToStateChanges, which differ only in whether they expose the
     * removal closure.
     *
     * The id is allocated under the lock: JS and native sidecars register
     * concurrently, and a duplicate id would silently overwrite a subscriber.
     */
    private fun addStateChangeListener(callback: (PlaybackState) -> Unit): () -> Unit {
        val gen = listenerGeneration
        val wrapped: (PlaybackState) -> Unit = { s ->
            if (listenerGeneration == gen) callback(s)
        }
        val id: Int
        synchronized(callbackLock) {
            id = nextCallbackId++
            stateChangeCallbacks[id] = wrapped
        }
        return {
            synchronized(callbackLock) { stateChangeCallbacks.remove(id) }
        }
    }

    override fun onStateChange(callback: (state: PlaybackState) -> Unit) {
        addStateChangeListener(callback)
    }

    /**
     * Internal state-change subscription for native sidecars (e.g. IMA).
     * Not part of the Nitro spec: unlike onStateChange, it returns a
     * removal closure so the sidecar can detach without clearCallbacks().
     */
    fun subscribeToStateChanges(callback: (state: PlaybackState) -> Unit): () -> Unit =
        addStateChangeListener(callback)

    /**
     * Internal item-change subscription for native sidecars. Fires on every
     * DomainEvents.CURRENT_ITEM_CHANGED; returns a removal closure.
     */
    fun subscribeToItemChanges(callback: () -> Unit): () -> Unit {
        val gen = listenerGeneration
        val wrapped: () -> Unit = { if (listenerGeneration == gen) callback() }
        synchronized(callbackLock) { itemChangeCallbacks.add(wrapped) }
        return {
            synchronized(callbackLock) { itemChangeCallbacks.remove(wrapped) }
        }
    }

    /**
     * Domain-event subscription for native sidecars, one C-bus listener per
     * caller. Mirrors iOS subscribeToDomainEvents: only type and queueIndex
     * cross the boundary, delivered on the main thread.
     */
    fun subscribeToDomainEvents(callback: (type: Int, queueIndex: Int) -> Unit): Int =
        coordinator.subscribeDomain(object : PlaybackCoordinatorJNI.DomainEventCallback {
            override fun onDomainEvent(
                type: Int, oldState: Int, newState: Int,
                posCurrentMs: Long, posDurationMs: Long,
                posSeekableStartMs: Long, posSeekableEndMs: Long,
                posIsLive: Boolean,
                itemSource: Int, queueIndex: Int,
                errorMessage: String, errorCode: String,
                rate: Double, volume: Double, muted: Boolean,
                videoBitrateBps: Long, audioBitrateBps: Long,
                cacheUri: String, cacheBytes: Long,
                preloadUri: String, preloadLayer: Int,
                preloadDurationMs: Long, preloadError: String,
                ttffMs: Long, ttffSource: String, ttffUri: String,
                adBreakIndex: Int, adBreakTimeMs: Double, breakTotalAds: Int,
                adId: String?, adTitle: String?,
                adDurationMs: Double, adCurrentMs: Double,
                adIndexInBreak: Int, adTotalAdsInBreak: Int,
                isSkippable: Boolean, skipOffsetMs: Double,
                adErrorMessage: String?,
                interruptionBegan: Boolean, interruptionShouldResume: Boolean,
                interruptionPolicy: Int
            ) {
                mainHandler.post { callback(type, queueIndex) }
            }
        })

    fun unsubscribeFromDomainEvents(subscriptionId: Int) {
        coordinator.unsubscribeDomain(subscriptionId)
    }

    /**
     * Register a callback into [list] under the lock, capturing the current
     * listener generation so a callback wrapped before a clearCallbacks()
     * generation bump goes silent. [wrap] receives an isCurrentGeneration
     * predicate it must consult. Centralizes the generation-guard + lock
     * scaffolding every ArrayList-backed onX registration previously repeated.
     */
    private fun <F> registerCallback(
        list: MutableList<F>,
        wrap: (isCurrentGeneration: () -> Boolean) -> F,
    ) {
        val gen = listenerGeneration
        val isCurrent = { listenerGeneration == gen }
        synchronized(callbackLock) { list.add(wrap(isCurrent)) }
    }

    override fun onMediaPositionChange(callback: (position: MediaPosition) -> Unit) {
        registerCallback(mediaPositionChangeCallbacks) { isCurrent ->
            { pos -> if (isCurrent()) callback(pos) }
        }
    }

    override fun onCurrentItemChange(callback: (item: HybridMediaItemSpec?, source: ItemSource) -> Unit) {
        registerCallback(currentItemChangeCallbacks) { isCurrent ->
            { item, source -> if (isCurrent()) callback(item, source) }
        }
    }

    override fun onRemoteCommand(callback: (event: RemoteCommandEvent) -> Unit) {
        registerCallback(remoteCommandCallbacks) { isCurrent ->
            { event -> if (isCurrent()) callback(event) }
        }
    }

    override fun onError(callback: (message: String, code: String) -> Unit) {
        registerCallback(errorCallbacks) { isCurrent ->
            { msg, code -> if (isCurrent()) callback(msg, code) }
        }
    }

    override fun onPlaybackEnded(callback: () -> Unit) {
        registerCallback(playbackEndedCallbacks) { isCurrent ->
            { if (isCurrent()) callback() }
        }
    }

    override fun onQueueEnd(callback: () -> Unit) {
        registerCallback(queueEndCallbacks) { isCurrent ->
            { if (isCurrent()) callback() }
        }
    }

    override fun onQueueChange(callback: () -> Unit) {
        registerCallback(queueChangeCallbacks) { isCurrent ->
            { if (isCurrent()) callback() }
        }
    }

    override fun onPlaybackMetric(callback: (PlaybackMetricEvent) -> Unit) {
        registerCallback(playbackMetricCallbacks) { isCurrent ->
            { event -> if (isCurrent()) callback(event) }
        }
    }

    override fun setInterruptionMode(mode: AviationInterruptionMode) {
        coordinator.setInterruptionMode(mode)
    }

    override fun setBecomingNoisyBehavior(behavior: BecomingNoisyBehavior) {
        (decoder as? ExoPlayerDecoderAdapter)?.handleBecomingNoisy =
            becomingNoisyHandlesBroadcasts(behavior)
    }

    override fun onDomainEvent(callback: (DomainEvent) -> Unit) {
        registerCallback(domainEventCallbacks) { isCurrent ->
            { event -> if (isCurrent()) callback(event) }
        }
    }

    override fun onTracksAvailable(callback: (AvailableTracks) -> Unit) {
        registerCallback(tracksAvailableCallbacks) { isCurrent ->
            { tracks -> if (isCurrent()) callback(tracks) }
        }
    }

    // MARK: - Track Selection

    @OptIn(UnstableApi::class)
    override fun selectVideoTrack(selection: VideoTrackSelection) {
        val exo = decoder?.exoPlayer ?: return
        when (selection.type) {
            VideoTrackSelectionType.AUTO -> {
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .setMaxVideoSize(Int.MAX_VALUE, Int.MAX_VALUE)
                    .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, false)
                    .clearOverridesOfType(C.TRACK_TYPE_VIDEO)
                    .build()
            }
            VideoTrackSelectionType.DISABLED -> {
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, true)
                    .build()
            }
            VideoTrackSelectionType.RESOLUTION -> {
                val height = selection.value?.toInt() ?: 0
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, false)
                    .clearOverridesOfType(C.TRACK_TYPE_VIDEO)
                    .setMaxVideoSize(Int.MAX_VALUE, height)
                    .build()
            }
            VideoTrackSelectionType.INDEX -> {
                val flatIndex = selection.value?.toInt() ?: 0
                val resolved = findTrackByFlatIndex(exo, C.TRACK_TYPE_VIDEO, flatIndex)
                if (resolved != null) {
                    val (group, trackIndex) = resolved
                    exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, false)
                        .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, trackIndex))
                        .build()
                }
            }
        }
    }

    @OptIn(UnstableApi::class)
    override fun selectSubtitleTrack(selection: SubtitleTrackSelection) {
        val exo = decoder?.exoPlayer ?: return
        when (selection.type) {
            SubtitleTrackSelectionType.AUTO -> {
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                    .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                    .build()
            }
            SubtitleTrackSelectionType.DISABLED -> {
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                    .build()
            }
            SubtitleTrackSelectionType.LANGUAGE -> {
                val lang = selection.value ?: return
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                    .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                    .setPreferredTextLanguage(lang)
                    .build()
            }
            SubtitleTrackSelectionType.INDEX -> {
                val flatIndex = selection.value?.toIntOrNull() ?: 0
                val resolved = findTrackByFlatIndex(exo, C.TRACK_TYPE_TEXT, flatIndex)
                if (resolved != null) {
                    val (group, trackIndex) = resolved
                    exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                        .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, trackIndex))
                        .build()
                }
            }
        }
    }

    @OptIn(UnstableApi::class)
    override fun selectAudioTrack(selection: AudioTrackSelection) {
        val exo = decoder?.exoPlayer ?: return
        when (selection.type) {
            AudioTrackSelectionType.AUTO -> {
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
                    .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
                    .setPreferredAudioLanguage(null)
                    .build()
            }
            AudioTrackSelectionType.LANGUAGE -> {
                val lang = selection.value ?: return
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
                    .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
                    .setPreferredAudioLanguage(lang)
                    .build()
            }
            AudioTrackSelectionType.INDEX -> {
                val flatIndex = selection.value?.toIntOrNull() ?: 0
                val resolved = findTrackByFlatIndex(exo, C.TRACK_TYPE_AUDIO, flatIndex)
                if (resolved != null) {
                    val (group, trackIndex) = resolved
                    exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
                        .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, trackIndex))
                        .build()
                }
            }
        }
    }

    @OptIn(UnstableApi::class)
    private fun findTrackByFlatIndex(exo: ExoPlayer, trackType: @C.TrackType Int, flatIndex: Int): Pair<Tracks.Group, Int>? {
        var remaining = flatIndex
        for (group in exo.currentTracks.groups) {
            if (group.type != trackType) continue
            if (remaining < group.length) return Pair(group, remaining)
            remaining -= group.length
        }
        return null
    }

    // MARK: - Public: Player access (for VideoView and ads adapters)

    /** Expose the underlying ExoPlayer so VideoView can attach
     *  and ads adapters (e.g., IMA) can integrate. */
    val underlyingPlayer get() = decoder?.exoPlayer

    /** Expose the decoder adapter for ads integration (e.g., to set playerBuilderCustomizer). */
    val decoderAdapter get() = decoder

    /** Expose the coordinator for ads adapters to call
     *  contentPauseRequested() / contentResumeRequested(). */
    val coordinatorJNI get() = coordinator

    // MARK: - Helpers

    /** Convert C PlaybackState ordinal to Kotlin PlaybackState enum. */
    private fun intToPlaybackState(value: Int): PlaybackState {
        return PlaybackState.entries.getOrElse(value) { PlaybackState.IDLE }
    }

    private fun fireCurrentItemChangeCallbacks() {
        val snapshot: List<(HybridMediaItemSpec?, ItemSource) -> Unit>
        synchronized(callbackLock) { snapshot = ArrayList(currentItemChangeCallbacks) }
        if (snapshot.isNotEmpty()) {
            val item = _currentItem
            val source = _currentItemSource
            callbackHandler.post {
                for (cb in snapshot) cb(item, source)
            }
        }
    }

    private fun rejectPendingPromises(reason: String) {
        val error = RuntimeException(reason)
        loadPromise?.safeReject(error)
        loadPromise = null
        playPromise?.safeReject(error)
        playPromise = null
        seekPromise?.safeResolve()
        seekPromise = null
    }

    /**
     * Settle pending promises when a newer transport command replaces them.
     *
     * Supersession is the caller's own newer intent, not a failure — rejecting
     * here turns every quick next/next into a surfaced error.
     */
    private fun resolvePendingPromises() {
        loadPromise?.safeResolve()
        loadPromise = null
        playPromise?.safeResolve()
        playPromise = null
        seekPromise?.safeResolve()
        seekPromise = null
    }

    override fun clearCallbacks() {
        // Increment generation to invalidate all old wrapped closures, then clear arrays.
        // Called from JS wireNativeCallbacks() before the on* calls. Synchronous +
        // locked so subsequent event emissions can't see stale entries between
        // the increment and the clear.
        synchronized(callbackLock) {
            listenerGeneration++
            clearAllCallbacks()
        }
    }

    private fun clearAllCallbacks() {
        synchronized(callbackLock) {
            stateChangeCallbacks.clear()
            mediaPositionChangeCallbacks.clear()
            currentItemChangeCallbacks.clear()
            remoteCommandCallbacks.clear()
            errorCallbacks.clear()
            playbackEndedCallbacks.clear()
            queueEndCallbacks.clear()
            queueChangeCallbacks.clear()
            playbackMetricCallbacks.clear()
            domainEventCallbacks.clear()
            tracksAvailableCallbacks.clear()
            itemChangeCallbacks.clear()
        }
        _availableSubtitleTracks = emptyArray()
        _availableAudioTracks = emptyArray()
    }

    // MARK: - Preload helpers

    /**
     * Resolve upcoming N items from the queue for preloading.
     * Uses simple index+1..N, consistent with DRM pre-acquisition pattern.
     */
    private fun resolveUpcomingItems(count: Int): List<HybridMediaItemSpec> {
        val items = mutableListOf<HybridMediaItemSpec>()
        val currentIdx = coordinator.queueGetIndex()
        synchronized(_queueItemRefs) {
            for (i in 1..count) {
                val idx = currentIdx + i
                if (idx >= 0 && idx < _queueItemRefs.size) {
                    items.add(_queueItemRefs[idx])
                }
            }
        }
        return items
    }

    // MARK: - Queue auto-advance (delegated to C coordinator)

    private fun handleQueueAutoAdvance() {
        coordinator.queueAutoAdvance()
        // After auto-advance, update Kotlin-side current item tracking
        val newIndex = coordinator.queueGetIndex()
        if (newIndex >= 0) {
            synchronized(_queueItemRefs) {
                if (newIndex < _queueItemRefs.size) {
                    _currentItem = _queueItemRefs[newIndex]
                    _currentItemSource = ItemSource.QUEUE
                }
            }
        }
    }

    // MARK: - Session lazy attach

    private fun ensureSessionAttached() {
        if (sessionAttached) return
        val exoPlayer = decoder?.exoPlayer ?: return
        sessionAttached = true

        sessionAdapter.attach(
            exoPlayer = exoPlayer,
            defaultPlayAction = { try { play() } catch (_: Exception) {} },
            defaultPauseAction = { try { pause() } catch (_: Exception) {} },
            defaultStopAction = { try { stop() } catch (_: Exception) {} },
            defaultNextAction = { try { skipToNext() } catch (_: Exception) {} },
            defaultPreviousAction = { try { skipToPrevious() } catch (_: Exception) {} },
            defaultSeekAction = { posMs -> try { seekTo(posMs.toDouble()) } catch (_: Exception) {} },
        )
    }

    // MARK: - Remote command default actions

    private fun executeDefaultRemoteAction(command: RemoteCommand, positionMs: Double?, intervalMs: Double?) {
        when (command) {
            RemoteCommand.PLAY -> try { play() } catch (_: Exception) {}
            RemoteCommand.PAUSE -> try { pause() } catch (_: Exception) {}
            RemoteCommand.STOP -> try { stop() } catch (_: Exception) {}
            RemoteCommand.TOGGLEPLAYPAUSE -> {
                if (isPlaying) try { pause() } catch (_: Exception) {}
                else try { play() } catch (_: Exception) {}
            }
            RemoteCommand.NEXTTRACK -> try { skipToNext() } catch (_: Exception) {}
            RemoteCommand.PREVIOUSTRACK -> try { skipToPrevious() } catch (_: Exception) {}
            RemoteCommand.SKIPFORWARD -> {
                val interval = (intervalMs ?: 15000.0)
                val newPos = minOf(mediaPosition.currentMs + interval, mediaPosition.durationMs)
                if (newPos.isFinite()) try { seekTo(newPos) } catch (_: Exception) {}
            }
            RemoteCommand.SKIPBACKWARD -> {
                val interval = (intervalMs ?: 15000.0)
                val newPos = maxOf(mediaPosition.currentMs - interval, 0.0)
                try { seekTo(newPos) } catch (_: Exception) {}
            }
            RemoteCommand.SEEKTO -> {
                positionMs?.let { try { seekTo(it) } catch (_: Exception) {} }
            }
        }
    }

    // C enum ordinal constants are in the companion object above
}
