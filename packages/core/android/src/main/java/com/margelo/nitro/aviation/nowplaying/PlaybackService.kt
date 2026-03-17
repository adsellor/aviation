package com.margelo.nitro.aviation.nowplaying

import android.content.Intent
import android.util.Log
import androidx.media3.session.MediaSession
import com.margelo.nitro.aviation.BuildConfig
import androidx.media3.session.MediaSessionService

private const val TAG = "Aviation.PlaybackSvc"

/**
 * PlaybackService — Foreground service for background audio playback.
 *
 * Extends MediaSessionService, which fully manages the media notification
 * lifecycle automatically — including creating the notification channel,
 * posting/updating the notification, and calling startForeground().
 *
 * CRITICAL: The session MUST be registered via [addSession] for Media3's
 * internal [MediaNotificationManager] to create and manage the media
 * notification. Without addSession(), onGetSession() alone is only used
 * for external controller connections — the notification pipeline is
 * completely separate and requires explicit session registration.
 *
 * The only responsibilities of this service are:
 *   1. Return the MediaSession in onGetSession() (for external controllers)
 *   2. Call addSession() when the session is available (for notifications)
 *   3. Stop itself when the player is idle and the task is removed
 */
class PlaybackService : MediaSessionService() {

    override fun onCreate() {
        super.onCreate()
        instance = this

        // If the session was set before the service was created, add it now.
        SessionHolder.mediaSession?.let { session ->
            if (BuildConfig.DEBUG) Log.d(TAG, "onCreate — adding pre-existing session")
            addSession(session)
        }
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? {
        return SessionHolder.mediaSession
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        val session = SessionHolder.mediaSession
        val player = session?.player
        if (player == null || !player.playWhenReady || player.mediaItemCount == 0) {
            if (BuildConfig.DEBUG) Log.d(TAG, "onTaskRemoved — stopping (player idle)")
            stopSelf()
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        if (BuildConfig.DEBUG) Log.d(TAG, "onDestroy")
        instance = null
        super.onDestroy()
    }

    companion object {
        /**
         * Reference to the running service instance, so that
         * [HybridNowPlayingController] can call addSession() when the
         * MediaSession is created.
         *
         * This is safe because:
         *   - Only one instance of the service exists at a time
         *   - The reference is cleared in onDestroy()
         *   - All access happens on the main thread
         */
        internal var instance: PlaybackService? = null
            private set
    }
}
