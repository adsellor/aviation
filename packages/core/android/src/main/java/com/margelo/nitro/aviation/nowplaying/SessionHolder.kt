package com.margelo.nitro.aviation.nowplaying

import androidx.media3.session.MediaSession

/**
 * Global holder for the MediaSession so PlaybackService can access it.
 * Set by [HybridNowPlayingController.attachPlayer].
 */
internal object SessionHolder {
    var mediaSession: MediaSession? = null
}
