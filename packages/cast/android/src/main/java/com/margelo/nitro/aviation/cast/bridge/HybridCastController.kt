package com.margelo.nitro.aviation.cast.bridge

import android.util.Log
import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.core.Promise

// TODO: Import Cast SDK when available
// import com.google.android.gms.cast.framework.CastContext
// import com.google.android.gms.cast.framework.SessionManager
// import com.google.android.gms.cast.framework.SessionManagerListener
// import com.google.android.gms.cast.framework.CastSession
// import com.google.android.gms.cast.MediaInfo
// import com.google.android.gms.cast.MediaLoadRequestData
// import com.google.android.gms.cast.MediaMetadata

private const val TAG = "AV.Cast"

/**
 * HybridCastController — Nitro HybridObject implementing the CastController spec
 * for Google Cast on Android.
 *
 * NOTE: This is a stub implementation. All methods are no-ops or return defaults.
 * Once play-services-cast-framework is available:
 * - Wire startDiscovery() to CastContext (auto-discovers on init)
 * - Wire loadMedia() to RemoteMediaClient
 * - Wire play/pause/seek/stop to RemoteMediaClient
 * - Wire disconnect to SessionManager.endCurrentSession()
 * - Implement SessionManagerListener for session callbacks
 */
@DoNotStrip
@Keep
class HybridCastController : HybridCastControllerSpec() {

    override val memorySize: Long = 256L

    // MARK: - State

    override val isConnected: Boolean
        get() {
            // TODO: Return CastContext.getSharedInstance().sessionManager.currentCastSession != null
            return false
        }

    override val deviceName: String
        get() {
            // TODO: Return CastContext.getSharedInstance().sessionManager.currentCastSession?.castDevice?.friendlyName ?: ""
            return ""
        }

    // MARK: - Callbacks

    private var _onSessionStarted: (() -> Unit)? = null
    private var _onSessionEnded: (() -> Unit)? = null
    private var _onDisconnected: (() -> Unit)? = null

    // MARK: - Discovery

    override fun startDiscovery() {
        // TODO: CastContext auto-discovers. Just ensure it's initialized.
        Log.d(TAG, "startDiscovery (stub)")
    }

    override fun stopDiscovery() {
        // TODO: No explicit stop needed for Android Cast SDK discovery
        Log.d(TAG, "stopDiscovery (stub)")
    }

    // MARK: - Media Control

    override fun loadMedia(
        uri: String,
        title: String?,
        imageUrl: String?,
        contentType: String?
    ): Promise<Unit> {
        // TODO: Build MediaInfo + MediaLoadRequestData, call remoteMediaClient.load()
        Log.d(TAG, "loadMedia uri=$uri (stub)")
        return Promise.resolved(Unit)
    }

    override fun pause() {
        // TODO: CastContext...currentCastSession?.remoteMediaClient?.pause()
        Log.d(TAG, "pause (stub)")
    }

    override fun play() {
        // TODO: CastContext...currentCastSession?.remoteMediaClient?.play()
        Log.d(TAG, "play (stub)")
    }

    override fun seekTo(positionMs: Double) {
        // TODO: remoteMediaClient?.seek(MediaSeekOptions.Builder().setPosition(positionMs.toLong()).build())
        Log.d(TAG, "seekTo ${positionMs}ms (stub)")
    }

    override fun stop() {
        // TODO: remoteMediaClient?.stop()
        Log.d(TAG, "stop (stub)")
    }

    override fun disconnect() {
        // TODO: CastContext.getSharedInstance().sessionManager.endCurrentSession(true)
        Log.d(TAG, "disconnect (stub)")
    }

    override fun release() {
        // TODO: Remove SessionManagerListener, stop discovery
        _onSessionStarted = null
        _onSessionEnded = null
        _onDisconnected = null
        Log.d(TAG, "release (stub)")
    }

    // MARK: - Session Callbacks

    override fun onSessionStarted(callback: () -> Unit) {
        _onSessionStarted = callback
    }

    override fun onSessionEnded(callback: () -> Unit) {
        _onSessionEnded = callback
    }

    override fun onDisconnected(callback: () -> Unit) {
        _onDisconnected = callback
    }
}
