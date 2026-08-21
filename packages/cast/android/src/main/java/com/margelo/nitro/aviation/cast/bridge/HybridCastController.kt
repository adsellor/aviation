package com.margelo.nitro.aviation.cast.bridge

import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.google.android.gms.cast.MediaInfo
import com.google.android.gms.cast.MediaLoadRequestData
import com.google.android.gms.cast.MediaMetadata
import com.google.android.gms.cast.MediaQueueData
import com.google.android.gms.cast.MediaQueueItem
import com.google.android.gms.cast.MediaSeekOptions
import com.google.android.gms.cast.MediaStatus
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.SessionManagerListener
import com.google.android.gms.cast.framework.media.RemoteMediaClient
import com.google.android.gms.common.images.WebImage
import com.margelo.nitro.aviation.bridge.AviationEngineRegistry
import com.margelo.nitro.aviation.ContextHolder
import com.margelo.nitro.aviation.adapters.DecoderState
import com.margelo.nitro.aviation.cast.CastMediaItem
import com.margelo.nitro.aviation.cast.CastMediaStatus
import com.margelo.nitro.aviation.cast.CastRepeatMode
import com.margelo.nitro.aviation.cast.HybridCastControllerSpec
import com.margelo.nitro.core.Promise

private const val TAG = "AV.Cast"

/** Receiver progress tick. One second matches the Cast SDK's own UI cadence. */
private const val PROGRESS_INTERVAL_MS = 1000L

/**
 * HybridCastController — Nitro HybridObject implementing the CastController spec
 * for Google Cast on Android.
 *
 * Connects to SessionManager via SessionManagerListener, fires onSessionStarted /
 * onSessionEnded / onDisconnected callbacks via Handler(Looper.getMainLooper()).post —
 * required for Nitro JSI crossing in release builds.
 *
 * IMPORTANT: The owning HybridCastControllerFactory must hold a strong reference (_activeController)
 * to this object. Otherwise the SessionManagerListener is silently GC'd and callbacks never fire.
 */
@DoNotStrip
@Keep
class HybridCastController :
    HybridCastControllerSpec(),
    com.margelo.nitro.aviation.ports.PlaybackOutputPort {

    override val memorySize: Long = 256L

    // MARK: - Internal state

    private val mainHandler = Handler(Looper.getMainLooper())
    private var _castContext: CastContext? = null
    private var _listenerRegistered = false
    @Volatile private var released = false
    @Volatile private var listenerGeneration = 0

    // MARK: - Callbacks

    private var _onSessionStarted: (() -> Unit)? = null
    private var _onSessionEnded: (() -> Unit)? = null
    private var _onDisconnected: (() -> Unit)? = null

    // MARK: - CastContext Task-based access

    /**
     * Obtains CastContext asynchronously using the Task-based API with applicationContext.
     * Caches the result in _castContext to avoid repeated Task calls.
     * Never uses the deprecated single-argument getSharedInstance(activity).
     */
    private fun withCastContext(block: (CastContext) -> Unit) {
        if (released) return
        // Every Cast SDK entry point asserts the main thread — including
        // getSharedInstance in this Task form, where the executor argument
        // only says where the returned Task runs. Nitro invokes hybrid methods
        // on the JS thread, so hop before touching the SDK and hand `block`
        // the main thread too, since its callers are SDK calls as well.
        mainHandler.post {
            if (released) return@post
            _castContext?.let { block(it); return@post }
            val context = ContextHolder.appContext ?: return@post
            CastContext.getSharedInstance(context, CastContextExecutor.executor)
                .addOnSuccessListener { castContext ->
                    if (released) return@addOnSuccessListener
                    _castContext = castContext
                    block(castContext)
                }
        }
    }

    /**
     * Every Cast SDK entry point asserts the main thread, and Nitro invokes hybrid
     * methods on the JS thread — so every SDK mutation below hops through here.
     * Synchronous getters can't hop, and are served from the caches instead.
     */
    private fun onMain(block: () -> Unit) {
        mainHandler.post { if (!released) block() }
    }

    private fun postIfActive(block: () -> Unit) {
        val generation = listenerGeneration
        mainHandler.post {
            if (!released && listenerGeneration == generation) {
                block()
            }
        }
    }

    // MARK: - SessionManagerListener

    /**
     * Cached on the main thread by the session callbacks below. Synchronous
     * getters must never reach into sessionManager themselves: every Cast SDK
     * accessor asserts the main thread, and Nitro reads properties from JS.
     */
    @Volatile private var _currentSession: CastSession? = null

    private val sessionListener = object : SessionManagerListener<CastSession> {
        override fun onSessionStarted(session: CastSession, sessionId: String) {
            _currentSession = session
            installOutput()
            if (released) return
            // Registered unconditionally: onStatusUpdated backs the cached
            // getters below, not just the JS callbacks.
            unregisterRemoteMediaClientCallback()
            registerRemoteMediaClientCallback()
            postIfActive { _onSessionStarted?.invoke() }
        }

        override fun onSessionEnded(session: CastSession, error: Int) {
            _currentSession = null
            clearOutput()
            postIfActive { _onSessionEnded?.invoke() }
        }

        override fun onSessionStartFailed(session: CastSession, error: Int) {
            _currentSession = null
            clearOutput()
            postIfActive { _onDisconnected?.invoke() }
        }

        override fun onSessionSuspended(session: CastSession, reason: Int) {
            _currentSession = null
            clearOutput()
            postIfActive { _onDisconnected?.invoke() }
        }

        override fun onSessionResumed(session: CastSession, wasSuspended: Boolean) {
            // onSessionSuspended nulled the cache; without this the session is live
            // but every getter reports disconnected and every command no-ops.
            _currentSession = session
            installOutput()
            if (released) return
            // Re-point the remote media client callback at the resumed session.
            unregisterRemoteMediaClientCallback()
            registerRemoteMediaClientCallback()
            postIfActive { _onSessionStarted?.invoke() }
        }

        override fun onSessionResumeFailed(session: CastSession, error: Int) {
            _currentSession = null
            clearOutput()
            postIfActive { _onDisconnected?.invoke() }
        }

        // Required but unused
        override fun onSessionStarting(session: CastSession) {}
        override fun onSessionEnding(session: CastSession) {}
        override fun onSessionResuming(session: CastSession, sessionId: String) {}
    }

    /**
     * Registers the SessionManagerListener with a boolean guard to prevent
     * double-registration — mirrors iOS _listenerRegistered pattern.
     */
    private fun registerSessionListener() {
        if (released || _listenerRegistered) return
        val generation = listenerGeneration
        withCastContext { castContext ->
            if (released || listenerGeneration != generation || _listenerRegistered) return@withCastContext
            castContext.sessionManager.addSessionManagerListener(sessionListener, CastSession::class.java)
            // A session may already exist before we attached; seed the cache so
            // the synchronous getters are correct straight away.
            _currentSession = castContext.sessionManager.currentCastSession
            _listenerRegistered = true
            registerRemoteMediaClientCallback()
        }
    }

    // MARK: - State

    override val isConnected: Boolean
        get() = _currentSession != null

    override val deviceName: String
        get() = _currentSession?.castDevice?.friendlyName ?: ""

    // MARK: - Engine binding

    /** Identity token for the engine's owner-keyed playback output. */
    private val outputToken = Any()
    private var boundEngineId: String? = null

    override val callbacks = com.margelo.nitro.aviation.adapters.DecoderEventCallbacks()

    override fun bindToEngine(engineId: String) {
        onMain {
            releaseBinding()
            boundEngineId = engineId
            // Records the engine only. The output is installed when a session
            // actually owns playback and removed the moment it does not: an
            // installed output REPLACES the local decoder, so leaving one in
            // place while disconnected swallows every command — the engine
            // would never load, never play, and sit in loading forever.
            if (_currentSession != null) installOutput()
        }
    }

    override fun unbindFromEngine() {
        onMain { releaseBinding() }
    }

    private fun installOutput() {
        val engineId = boundEngineId ?: return
        AviationEngineRegistry.attachment(engineId)?.installPlaybackOutput(outputToken, this)
    }

    private fun clearOutput() {
        val engineId = boundEngineId ?: return
        AviationEngineRegistry.attachment(engineId)?.clearPlaybackOutput(outputToken)
    }

    private fun releaseBinding() {
        clearOutput()
        boundEngineId = null
    }

    // MARK: - PlaybackOutputPort
    //
    // The engine redirects its decoder commands here while a session owns
    // playback. Each one is a no-op without a session, so an installed-but-idle
    // output cannot swallow local playback.

    override fun handleLoad(media: com.margelo.nitro.aviation.ports.OutputMedia) {
        onMain {
            val client = _currentSession?.remoteMediaClient ?: return@onMain

            // The receiver already holds the queue from the session-start
            // transfer, so a load for an item it knows is a jump, not a
            // replacement — loading it fresh would discard the rest of the queue.
            val existing = client.mediaStatus?.queueItems?.firstOrNull {
                it.media?.contentId == media.uri
            }
            if (existing != null) {
                client.queueJumpToItem(existing.itemId, null)
                return@onMain
            }

            val metadata = MediaMetadata(MediaMetadata.MEDIA_TYPE_GENERIC)
            media.title?.let { metadata.putString(MediaMetadata.KEY_TITLE, it) }
            media.artist?.let { metadata.putString(MediaMetadata.KEY_ARTIST, it) }
            media.artworkUri?.let { metadata.addImage(WebImage(Uri.parse(it))) }

            val info = MediaInfo.Builder(media.uri)
                .setContentType(media.mimeType ?: "video/mp4")
                .setStreamType(MediaInfo.STREAM_TYPE_BUFFERED)
                .setMetadata(metadata)
                .build()

            client.load(
                MediaLoadRequestData.Builder()
                    .setMediaInfo(info)
                    .setAutoplay(true)
                    .setCurrentTime((media.startPositionMs ?: 0.0).toLong())
                    .build()
            )
        }
    }

    override fun handlePlay() {
        onMain { _currentSession?.remoteMediaClient?.play() }
    }

    override fun handlePause() {
        onMain { _currentSession?.remoteMediaClient?.pause() }
    }

    override fun handleSeek(positionMs: Double) {
        val options = MediaSeekOptions.Builder().setPosition(positionMs.toLong()).build()
        onMain { _currentSession?.remoteMediaClient?.seek(options) }
    }

    override fun handleStop() {
        onMain { _currentSession?.remoteMediaClient?.stop() }
    }

    override fun handleSetRate(rate: Double) {
        val clamped = rate.coerceIn(0.5, 2.0)
        onMain { _currentSession?.remoteMediaClient?.setPlaybackRate(clamped) }
    }

    override fun handleSetVolume(volume: Double) {
        val clamped = volume.coerceIn(0.0, 1.0)
        onMain { _currentSession?.remoteMediaClient?.setStreamVolume(clamped) }
    }

    override fun handleSetMuted(muted: Boolean) {
        onMain { _currentSession?.remoteMediaClient?.setStreamMute(muted) }
    }

    // MARK: - Discovery

    override fun startDiscovery() {
        // Android Cast SDK auto-discovers once CastContext is initialized.
        // Calling withCastContext ensures initialization is triggered.
        withCastContext { Log.d(TAG, "startDiscovery — CastContext ready") }
    }

    override fun stopDiscovery() {
        // No explicit stop needed; Android Cast SDK manages discovery lifecycle.
        Log.d(TAG, "stopDiscovery — no-op on Android")
    }

    // MARK: - Media Control

    override fun loadMedia(
        uri: String,
        title: String?,
        imageUrl: String?,
        contentType: String?
    ): Promise<Unit> {
        val metadata = MediaMetadata(MediaMetadata.MEDIA_TYPE_GENERIC)
        if (title != null) {
            metadata.putString(MediaMetadata.KEY_TITLE, title)
        }
        if (imageUrl != null) {
            metadata.addImage(WebImage(Uri.parse(imageUrl)))
        }

        val mediaInfo = MediaInfo.Builder(uri)
            .setContentType(contentType ?: "video/mp4")
            .setStreamType(MediaInfo.STREAM_TYPE_BUFFERED)
            .setMetadata(metadata)
            .build()

        val requestData = MediaLoadRequestData.Builder()
            .setMediaInfo(mediaInfo)
            .setAutoplay(true)
            .build()

        val promise = Promise<Unit>()
        mainHandler.post {
            if (!released) _currentSession?.remoteMediaClient?.load(requestData)
            promise.resolve(Unit)
        }
        return promise
    }

    override fun pause() {
        onMain { _currentSession?.remoteMediaClient?.pause() }
    }

    override fun play() {
        onMain { _currentSession?.remoteMediaClient?.play() }
    }

    override fun seekTo(positionMs: Double) {
        val options = MediaSeekOptions.Builder()
            .setPosition(positionMs.toLong())
            .build()
        onMain { _currentSession?.remoteMediaClient?.seek(options) }
    }

    override fun stop() {
        onMain { _currentSession?.remoteMediaClient?.stop() }
    }

    override fun disconnect() {
        withCastContext { it.sessionManager.endCurrentSession(true) }
    }

    override fun release() {
        released = true
        listenerGeneration++
        releaseBinding()
        val ctx = _castContext
        val hadSessionListener = _listenerRegistered
        mainHandler.post {
            unregisterRemoteMediaClientCallback()
            if (hadSessionListener) {
                ctx?.sessionManager?.removeSessionManagerListener(
                    sessionListener, CastSession::class.java
                )
            }
        }
        _listenerRegistered = false
        _currentSession = null
        _onSessionStarted = null
        _onSessionEnded = null
        _onDisconnected = null
        _onVolumeChanged = null
        _onMediaStatusUpdated = null
        _onQueueItemChanged = null
        _onProgressUpdated = null
        _lastCastItemId = 0
        Log.d(TAG, "release")
    }

    // MARK: - Session Callbacks

    override fun onSessionStarted(callback: () -> Unit) {
        _onSessionStarted = callback
        registerSessionListener()
    }

    override fun onSessionEnded(callback: () -> Unit) {
        _onSessionEnded = callback
        registerSessionListener()
    }

    override fun onDisconnected(callback: () -> Unit) {
        _onDisconnected = callback
        registerSessionListener()
    }

    // MARK: - Volume Control

    /**
     * Status snapshot, sampled on the main thread in onStatusUpdated. The
     * synchronous getters below are read from JS and cannot hop, so they must
     * never reach into the SDK themselves.
     */
    @Volatile private var _cachedVolume: Double = 0.0
    @Volatile private var _cachedMuted: Boolean = false
    @Volatile private var _positionSampleMs: Long = 0L
    @Volatile private var _positionSampledAtMs: Long = 0L
    @Volatile private var _positionAdvancing: Boolean = false
    @Volatile private var _playbackRate: Double = 1.0

    private var _onVolumeChanged: ((volume: Double, muted: Boolean) -> Unit)? = null
    private var _remoteMediaClientCallbackRegistered = false
    private var registeredRemoteMediaClient: RemoteMediaClient? = null

    private val remoteMediaClientCallback = object : RemoteMediaClient.Callback() {
        override fun onStatusUpdated() {
            if (released) return
            val client = _currentSession?.remoteMediaClient
            val mediaStatus = client?.mediaStatus

            // Volume callback
            val volume = mediaStatus?.streamVolume ?: 0.0
            val muted = mediaStatus?.isMute ?: false
            _cachedVolume = volume
            _cachedMuted = muted
            postIfActive { _onVolumeChanged?.invoke(volume, muted) }

            // Position basis for currentPositionMs. Re-sampled on every status
            // change — which is exactly when play/pause/seek shifts the basis.
            _positionSampleMs = client?.approximateStreamPosition ?: 0L
            _positionSampledAtMs = SystemClock.elapsedRealtime()
            _positionAdvancing = mediaStatus?.playerState == MediaStatus.PLAYER_STATE_PLAYING
            _playbackRate = mediaStatus?.playbackRate?.takeIf { it > 0.0 } ?: 1.0

            // Media status callback
            val mappedStatus: CastMediaStatus = when (mediaStatus?.playerState) {
                MediaStatus.PLAYER_STATE_PLAYING -> CastMediaStatus.PLAYING
                MediaStatus.PLAYER_STATE_PAUSED -> CastMediaStatus.PAUSED
                MediaStatus.PLAYER_STATE_BUFFERING -> CastMediaStatus.BUFFERING
                MediaStatus.PLAYER_STATE_IDLE -> CastMediaStatus.IDLE
                else -> CastMediaStatus.IDLE
            }
            // `idle` is deliberately unmapped: a receiver reports it both before
            // a load and after one finishes, so honouring it would drop the
            // engine to idle on every transfer.
            when (mediaStatus?.playerState) {
                MediaStatus.PLAYER_STATE_PLAYING -> DecoderState.PLAYING
                MediaStatus.PLAYER_STATE_PAUSED -> DecoderState.PAUSED
                MediaStatus.PLAYER_STATE_BUFFERING -> DecoderState.BUFFERING
                MediaStatus.PLAYER_STATE_LOADING -> DecoderState.LOADING
                else -> null
            }?.let { callbacks.onStateChanged?.invoke(it) }

            postIfActive { _onMediaStatusUpdated?.invoke(mappedStatus) }

            // Auto-advance detection: fire when currentItemId changes to a new valid value
            val currentItemId = mediaStatus?.currentItemId ?: MediaQueueItem.INVALID_ITEM_ID
            if (currentItemId != _lastCastItemId && currentItemId != MediaQueueItem.INVALID_ITEM_ID) {
                _lastCastItemId = currentItemId
                postIfActive { _onQueueItemChanged?.invoke(currentItemId.toDouble()) }
            }
        }
    }

    private var _onProgressUpdated: ((positionMs: Double, durationMs: Double) -> Unit)? = null

    /**
     * Fires on the main thread about once a second while media is loaded. Also
     * re-anchors the position snapshot, so currentPositionMs never extrapolates
     * more than one tick away from what the receiver actually reported.
     */
    private val progressListener = RemoteMediaClient.ProgressListener { progressMs, durationMs ->
        if (released) return@ProgressListener
        _positionSampleMs = progressMs
        _positionSampledAtMs = SystemClock.elapsedRealtime()

        // The engine treats this exactly as it treats the local decoder's time
        // updates, so the coordinator — and everything downstream of it — stays
        // right while the receiver owns playback.
        val isLive = durationMs <= 0L
        callbacks.onTimeUpdate?.invoke(
            progressMs.toDouble(),
            durationMs.toDouble(),
            0.0,
            if (isLive) progressMs.toDouble() else durationMs.toDouble(),
            isLive
        )

        postIfActive { _onProgressUpdated?.invoke(progressMs.toDouble(), durationMs.toDouble()) }
    }

    override fun onProgressUpdated(callback: (positionMs: Double, durationMs: Double) -> Unit) {
        _onProgressUpdated = callback
        onMain { registerRemoteMediaClientCallback() }
    }

    private fun registerRemoteMediaClientCallback() {
        if (released || _remoteMediaClientCallbackRegistered) return
        val client = _currentSession?.remoteMediaClient ?: return
        client.registerCallback(remoteMediaClientCallback)
        client.addProgressListener(progressListener, PROGRESS_INTERVAL_MS)
        registeredRemoteMediaClient = client
        _remoteMediaClientCallbackRegistered = true
    }

    private fun unregisterRemoteMediaClientCallback() {
        registeredRemoteMediaClient?.let {
            it.unregisterCallback(remoteMediaClientCallback)
            it.removeProgressListener(progressListener)
        }
        registeredRemoteMediaClient = null
        _remoteMediaClientCallbackRegistered = false
    }

    override val currentVolume: Double
        get() = if (_currentSession == null) 0.0 else _cachedVolume

    override val isMuted: Boolean
        get() = if (_currentSession == null) false else _cachedMuted

    override fun setVolume(level: Double) {
        val clamped = level.coerceIn(0.0, 1.0)
        onMain { _currentSession?.remoteMediaClient?.setStreamVolume(clamped) }
    }

    override fun setMuted(muted: Boolean) {
        onMain { _currentSession?.remoteMediaClient?.setStreamMute(muted) }
    }

    override fun setDeviceVolume(level: Double) {
        val clamped = level.coerceIn(0.0, 1.0)
        onMain { _currentSession?.setVolume(clamped) }
    }

    override fun onVolumeChanged(callback: (volume: Double, muted: Boolean) -> Unit) {
        _onVolumeChanged = callback
        onMain { registerRemoteMediaClientCallback() }
    }

    // MARK: - Queue Management

    override fun loadQueue(
        items: Array<CastMediaItem>,
        startIndex: Double,
        startPositionMs: Double
    ): Promise<Unit> {
        val queueItems = items.map { item ->
            val metadata = MediaMetadata(MediaMetadata.MEDIA_TYPE_GENERIC)
            if (item.title != null) {
                metadata.putString(MediaMetadata.KEY_TITLE, item.title)
            }
            if (item.imageUrl != null) {
                metadata.addImage(WebImage(Uri.parse(item.imageUrl)))
            }

            val mediaInfo = MediaInfo.Builder(item.uri)
                .setContentType(item.contentType ?: "video/mp4")
                .setStreamType(MediaInfo.STREAM_TYPE_BUFFERED)
                .setMetadata(metadata)
                .build()

            MediaQueueItem.Builder(mediaInfo)
                .setAutoplay(true)
                .setPreloadTime(10.0)
                .build()
        }

        val queueData = MediaQueueData.Builder()
            .setRepeatMode(MediaStatus.REPEAT_MODE_REPEAT_OFF)
            .setStartIndex(startIndex.toInt())
            .setItems(queueItems)
            .build()

        val requestData = MediaLoadRequestData.Builder()
            .setQueueData(queueData)
            .setAutoplay(true)
            .setCurrentTime(startPositionMs.toLong() / 1000L)
            .build()

        val promise = Promise<Unit>()
        mainHandler.post {
            if (!released) _currentSession?.remoteMediaClient?.load(requestData)
            promise.resolve(Unit)
        }
        return promise
    }

    override fun queueNext() {
        onMain { _currentSession?.remoteMediaClient?.queueNext(null) }
    }

    override fun queuePrev() {
        onMain { _currentSession?.remoteMediaClient?.queuePrev(null) }
    }

    override fun setRepeatMode(mode: CastRepeatMode) {
        val mappedMode = when (mode) {
            CastRepeatMode.OFF -> MediaStatus.REPEAT_MODE_REPEAT_OFF
            CastRepeatMode.ONE -> MediaStatus.REPEAT_MODE_REPEAT_SINGLE
            CastRepeatMode.ALL -> MediaStatus.REPEAT_MODE_REPEAT_ALL
        }
        onMain { _currentSession?.remoteMediaClient?.queueSetRepeatMode(mappedMode, null) }
    }

    override fun insertQueueItem(item: CastMediaItem, beforeItemId: Double) {
        val metadata = MediaMetadata(MediaMetadata.MEDIA_TYPE_GENERIC)
        if (item.title != null) {
            metadata.putString(MediaMetadata.KEY_TITLE, item.title)
        }
        if (item.imageUrl != null) {
            metadata.addImage(WebImage(Uri.parse(item.imageUrl)))
        }

        val mediaInfo = MediaInfo.Builder(item.uri)
            .setContentType(item.contentType ?: "video/mp4")
            .setStreamType(MediaInfo.STREAM_TYPE_BUFFERED)
            .setMetadata(metadata)
            .build()

        val queueItem = MediaQueueItem.Builder(mediaInfo)
            .setAutoplay(true)
            .setPreloadTime(10.0)
            .build()

        onMain {
            val remoteMediaClient = _currentSession?.remoteMediaClient ?: return@onMain
            if (beforeItemId > 0) {
                remoteMediaClient.queueInsertItems(arrayOf(queueItem), beforeItemId.toInt(), null)
            } else {
                remoteMediaClient.queueAppendItem(queueItem, null)
            }
        }
    }

    override fun removeQueueItem(itemId: Double) {
        onMain {
            _currentSession?.remoteMediaClient?.queueRemoveItems(intArrayOf(itemId.toInt()), null)
        }
    }

    override fun reorderQueueItems(itemIds: DoubleArray, beforeItemId: Double) {
        val mappedIds = IntArray(itemIds.size) { i -> itemIds[i].toInt() }
        val targetId = if (beforeItemId > 0) beforeItemId.toInt() else MediaQueueItem.INVALID_ITEM_ID
        onMain {
            _currentSession?.remoteMediaClient?.queueReorderItems(mappedIds, targetId, null)
        }
    }

    // MARK: - Auto-advance detection

    private var _lastCastItemId: Int = 0
    private var _onQueueItemChanged: ((itemId: Double) -> Unit)? = null

    override fun onQueueItemChanged(callback: (itemId: Double) -> Unit) {
        _onQueueItemChanged = callback
        onMain { registerRemoteMediaClientCallback() }
    }

    // MARK: - Media Status

    private var _onMediaStatusUpdated: ((status: CastMediaStatus) -> Unit)? = null

    override fun onMediaStatusUpdated(callback: (status: CastMediaStatus) -> Unit) {
        _onMediaStatusUpdated = callback
        onMain { registerRemoteMediaClientCallback() }
    }

    override fun setPlaybackRate(rate: Double) {
        val clamped = rate.coerceIn(0.5, 2.0)
        onMain { _currentSession?.remoteMediaClient?.setPlaybackRate(clamped) }
    }

    // MARK: - Position

    override val currentPositionMs: Double
        get() {
            if (_currentSession == null) return 0.0
            val sampled = _positionSampleMs.toDouble()
            if (!_positionAdvancing) return sampled
            // Extrapolate from the last status sample the same way the SDK's own
            // approximateStreamPosition does, so JS still sees a moving position
            // between status updates without touching the SDK off the main thread.
            val elapsed = (SystemClock.elapsedRealtime() - _positionSampledAtMs).toDouble()
            return sampled + elapsed * _playbackRate
        }
}
