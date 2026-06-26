package com.margelo.nitro.aviation.cast.bridge

import android.net.Uri
import android.os.Handler
import android.os.Looper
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
import com.margelo.nitro.aviation.ContextHolder
import com.margelo.nitro.aviation.cast.CastMediaItem
import com.margelo.nitro.aviation.cast.CastMediaStatus
import com.margelo.nitro.aviation.cast.CastRepeatMode
import com.margelo.nitro.aviation.cast.HybridCastControllerSpec
import com.margelo.nitro.core.Promise

private const val TAG = "AV.Cast"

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
class HybridCastController : HybridCastControllerSpec() {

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
        _castContext?.let { block(it); return }
        val context = ContextHolder.appContext ?: return
        CastContext.getSharedInstance(context, CastContextExecutor.executor)
            .addOnSuccessListener { castContext ->
                if (released) return@addOnSuccessListener
                _castContext = castContext
                block(castContext)
            }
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

    private val sessionListener = object : SessionManagerListener<CastSession> {
        override fun onSessionStarted(session: CastSession, sessionId: String) {
            if (released) return
            // Re-register remote media client callback for the new session
            if (_onVolumeChanged != null || _onMediaStatusUpdated != null || _onQueueItemChanged != null) {
                unregisterRemoteMediaClientCallback()
                registerRemoteMediaClientCallback()
            }
            postIfActive { _onSessionStarted?.invoke() }
        }

        override fun onSessionEnded(session: CastSession, error: Int) {
            postIfActive { _onSessionEnded?.invoke() }
        }

        override fun onSessionStartFailed(session: CastSession, error: Int) {
            postIfActive { _onDisconnected?.invoke() }
        }

        override fun onSessionSuspended(session: CastSession, reason: Int) {
            postIfActive { _onDisconnected?.invoke() }
        }

        override fun onSessionResumed(session: CastSession, wasSuspended: Boolean) {
            if (released) return
            // Re-register remote media client callback on session resume
            if (_onVolumeChanged != null || _onMediaStatusUpdated != null || _onQueueItemChanged != null) {
                unregisterRemoteMediaClientCallback()
                registerRemoteMediaClientCallback()
            }
            postIfActive { _onSessionStarted?.invoke() }
        }

        override fun onSessionResumeFailed(session: CastSession, error: Int) {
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
            _listenerRegistered = true
        }
    }

    // MARK: - State

    override val isConnected: Boolean
        get() = _castContext?.sessionManager?.currentCastSession != null

    override val deviceName: String
        get() = _castContext?.sessionManager?.currentCastSession?.castDevice?.friendlyName ?: ""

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
        val remoteMediaClient = _castContext?.sessionManager?.currentCastSession?.remoteMediaClient
            ?: return Promise.resolved(Unit)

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

        remoteMediaClient.load(requestData)
        return Promise.resolved(Unit)
    }

    override fun pause() {
        _castContext?.sessionManager?.currentCastSession?.remoteMediaClient?.pause()
    }

    override fun play() {
        _castContext?.sessionManager?.currentCastSession?.remoteMediaClient?.play()
    }

    override fun seekTo(positionMs: Double) {
        val options = MediaSeekOptions.Builder()
            .setPosition(positionMs.toLong())
            .build()
        _castContext?.sessionManager?.currentCastSession?.remoteMediaClient?.seek(options)
    }

    override fun stop() {
        _castContext?.sessionManager?.currentCastSession?.remoteMediaClient?.stop()
    }

    override fun disconnect() {
        withCastContext { it.sessionManager.endCurrentSession(true) }
    }

    override fun release() {
        released = true
        listenerGeneration++
        unregisterRemoteMediaClientCallback()
        if (_listenerRegistered) {
            _castContext?.sessionManager?.removeSessionManagerListener(sessionListener, CastSession::class.java)
        }
        _listenerRegistered = false
        _onSessionStarted = null
        _onSessionEnded = null
        _onDisconnected = null
        _onVolumeChanged = null
        _onMediaStatusUpdated = null
        _onQueueItemChanged = null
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

    private var _onVolumeChanged: ((volume: Double, muted: Boolean) -> Unit)? = null
    private var _remoteMediaClientCallbackRegistered = false
    private var registeredRemoteMediaClient: RemoteMediaClient? = null

    private val remoteMediaClientCallback = object : RemoteMediaClient.Callback() {
        override fun onStatusUpdated() {
            if (released) return
            val mediaStatus = _castContext?.sessionManager?.currentCastSession?.remoteMediaClient?.mediaStatus

            // Volume callback
            val volume = mediaStatus?.streamVolume ?: 0.0
            val muted = mediaStatus?.isMute ?: false
            postIfActive { _onVolumeChanged?.invoke(volume, muted) }

            // Media status callback
            val mappedStatus: CastMediaStatus = when (mediaStatus?.playerState) {
                MediaStatus.PLAYER_STATE_PLAYING -> CastMediaStatus.PLAYING
                MediaStatus.PLAYER_STATE_PAUSED -> CastMediaStatus.PAUSED
                MediaStatus.PLAYER_STATE_BUFFERING -> CastMediaStatus.BUFFERING
                MediaStatus.PLAYER_STATE_IDLE -> CastMediaStatus.IDLE
                else -> CastMediaStatus.IDLE
            }
            postIfActive { _onMediaStatusUpdated?.invoke(mappedStatus) }

            // Auto-advance detection: fire when currentItemId changes to a new valid value
            val currentItemId = mediaStatus?.currentItemId ?: MediaQueueItem.INVALID_ITEM_ID
            if (currentItemId != _lastCastItemId && currentItemId != MediaQueueItem.INVALID_ITEM_ID) {
                _lastCastItemId = currentItemId
                postIfActive { _onQueueItemChanged?.invoke(currentItemId.toDouble()) }
            }
        }
    }

    private fun registerRemoteMediaClientCallback() {
        if (released || _remoteMediaClientCallbackRegistered) return
        val client = _castContext?.sessionManager?.currentCastSession?.remoteMediaClient ?: return
        client.registerCallback(remoteMediaClientCallback)
        registeredRemoteMediaClient = client
        _remoteMediaClientCallbackRegistered = true
    }

    private fun unregisterRemoteMediaClientCallback() {
        registeredRemoteMediaClient?.unregisterCallback(remoteMediaClientCallback)
        registeredRemoteMediaClient = null
        _remoteMediaClientCallbackRegistered = false
    }

    override val currentVolume: Double
        get() {
            val mediaStatus = _castContext?.sessionManager?.currentCastSession?.remoteMediaClient?.mediaStatus
            return mediaStatus?.streamVolume ?: 0.0
        }

    override val isMuted: Boolean
        get() {
            val mediaStatus = _castContext?.sessionManager?.currentCastSession?.remoteMediaClient?.mediaStatus
            return mediaStatus?.isMute ?: false
        }

    override fun setVolume(level: Double) {
        val clamped = level.coerceIn(0.0, 1.0)
        _castContext?.sessionManager?.currentCastSession?.remoteMediaClient?.setStreamVolume(clamped)
    }

    override fun setMuted(muted: Boolean) {
        _castContext?.sessionManager?.currentCastSession?.remoteMediaClient?.setStreamMute(muted)
    }

    override fun setDeviceVolume(level: Double) {
        val clamped = level.coerceIn(0.0, 1.0)
        _castContext?.sessionManager?.currentCastSession?.setVolume(clamped)
    }

    override fun onVolumeChanged(callback: (volume: Double, muted: Boolean) -> Unit) {
        _onVolumeChanged = callback
        registerRemoteMediaClientCallback()
    }

    // MARK: - Queue Management

    override fun loadQueue(
        items: Array<CastMediaItem>,
        startIndex: Double,
        startPositionMs: Double
    ): Promise<Unit> {
        val remoteMediaClient = _castContext?.sessionManager?.currentCastSession?.remoteMediaClient
            ?: return Promise.resolved(Unit)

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

        remoteMediaClient.load(requestData)
        return Promise.resolved(Unit)
    }

    override fun queueNext() {
        _castContext?.sessionManager?.currentCastSession?.remoteMediaClient?.queueNext(null)
    }

    override fun queuePrev() {
        _castContext?.sessionManager?.currentCastSession?.remoteMediaClient?.queuePrev(null)
    }

    override fun setRepeatMode(mode: CastRepeatMode) {
        val mappedMode = when (mode) {
            CastRepeatMode.OFF -> MediaStatus.REPEAT_MODE_REPEAT_OFF
            CastRepeatMode.ONE -> MediaStatus.REPEAT_MODE_REPEAT_SINGLE
            CastRepeatMode.ALL -> MediaStatus.REPEAT_MODE_REPEAT_ALL
        }
        _castContext?.sessionManager?.currentCastSession?.remoteMediaClient?.queueSetRepeatMode(mappedMode, null)
    }

    override fun insertQueueItem(item: CastMediaItem, beforeItemId: Double) {
        val remoteMediaClient = _castContext?.sessionManager?.currentCastSession?.remoteMediaClient ?: return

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

        if (beforeItemId > 0) {
            remoteMediaClient.queueInsertItems(arrayOf(queueItem), beforeItemId.toInt(), null)
        } else {
            remoteMediaClient.queueAppendItem(queueItem, null)
        }
    }

    override fun removeQueueItem(itemId: Double) {
        val remoteMediaClient = _castContext?.sessionManager?.currentCastSession?.remoteMediaClient ?: return
        remoteMediaClient.queueRemoveItems(intArrayOf(itemId.toInt()), null)
    }

    override fun reorderQueueItems(itemIds: DoubleArray, beforeItemId: Double) {
        val remoteMediaClient = _castContext?.sessionManager?.currentCastSession?.remoteMediaClient ?: return
        val mappedIds = IntArray(itemIds.size) { i -> itemIds[i].toInt() }
        val targetId = if (beforeItemId > 0) beforeItemId.toInt() else MediaQueueItem.INVALID_ITEM_ID
        remoteMediaClient.queueReorderItems(mappedIds, targetId, null)
    }

    // MARK: - Auto-advance detection

    private var _lastCastItemId: Int = 0
    private var _onQueueItemChanged: ((itemId: Double) -> Unit)? = null

    override fun onQueueItemChanged(callback: (itemId: Double) -> Unit) {
        _onQueueItemChanged = callback
        registerRemoteMediaClientCallback()
    }

    // MARK: - Media Status

    private var _onMediaStatusUpdated: ((status: CastMediaStatus) -> Unit)? = null

    override fun onMediaStatusUpdated(callback: (status: CastMediaStatus) -> Unit) {
        _onMediaStatusUpdated = callback
        registerRemoteMediaClientCallback()
    }

    override fun setPlaybackRate(rate: Double) {
        val clamped = rate.coerceIn(0.5, 2.0)
        _castContext?.sessionManager?.currentCastSession?.remoteMediaClient?.setPlaybackRate(clamped)
    }

    // MARK: - Position

    override val currentPositionMs: Double
        get() {
            return _castContext?.sessionManager?.currentCastSession?.remoteMediaClient?.approximateStreamPosition?.toDouble() ?: 0.0
        }
}
