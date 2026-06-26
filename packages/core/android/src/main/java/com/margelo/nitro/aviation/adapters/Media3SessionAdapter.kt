package com.margelo.nitro.aviation.adapters

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.annotation.OptIn
import com.margelo.nitro.aviation.BuildConfig
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.MediaItem as Media3MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.margelo.nitro.aviation.NowPlayingInfo
import com.margelo.nitro.aviation.RemoteCommand
import com.margelo.nitro.aviation.nowplaying.PlaybackService
import com.margelo.nitro.aviation.nowplaying.SessionHolder

private const val TAG = "Aviation.Session"

/**
 * Media3SessionAdapter — MediaSession + ForwardingPlayer + notification bridge.
 *
 * Wraps ExoPlayer in a ForwardingPlayer that intercepts ALL transport commands
 * from the MediaSession / notification / Bluetooth. For each command:
 *   - If NOT overridden by JS: execute the default native action, then notify JS
 *   - If overridden by JS: suppress native action, only notify JS
 *
 * This adapter has zero knowledge of the domain state machine or Nitro bridge.
 * It reports remote commands back to the bridge via a callback.
 *
 * Threading: all MediaSession and ForwardingPlayer work happens on the main thread.
 */
@OptIn(UnstableApi::class)
class Media3SessionAdapter(private val context: Context) : com.margelo.nitro.aviation.ports.NowPlayingPort {

    // MARK: - Public callback

    /**
     * Called when a remote command is received.
     * Parameters: (command, positionMs?, intervalMs?)
     */
    override var onRemoteCommand: ((RemoteCommand, Double?, Double?) -> Unit)? = null

    // MARK: - Session state

    private var mediaSession: MediaSession? = null
    private var forwardingPlayer: ForwardingPlayer? = null
    private var wrappedExoPlayer: Player? = null

    private val mainHandler = Handler(Looper.getMainLooper())

    // MARK: - Configuration

    private var enabledCommands: Set<RemoteCommand> = emptySet()
    private var overriddenCommands: MutableSet<RemoteCommand> = mutableSetOf()
    private var skipIntervalMs: Double = 15000.0
    private var manualInfo: NowPlayingInfo? = null
    private var lastMetadataItemUri: String? = null
    
    // Metadata deduplication for energy optimization
    private var lastPushedMetadata: Bundle? = null

    // MARK: - Player.Listener for metadata refresh

    private val metadataListener = object : Player.Listener {
        override fun onPlaybackStateChanged(playbackState: Int) {
            when (playbackState) {
                Player.STATE_BUFFERING, Player.STATE_READY -> refreshMetadata()
            }
        }

        override fun onMediaItemTransition(mediaItem: Media3MediaItem?, reason: Int) {
            lastMetadataItemUri = null
            manualInfo = null
            refreshMetadata()
        }
    }

    // MARK: - Setup

    /**
     * Attach an ExoPlayer and create the MediaSession.
     *
     * Wraps the ExoPlayer in a ForwardingPlayer that intercepts commands,
     * creates the MediaSession, and starts the PlaybackService.
     *
     * @param defaultPlayAction Default action for play command (engine.play)
     * @param defaultPauseAction Default action for pause command (engine.pause)
     * @param defaultStopAction Default action for stop command (engine.stop)
     * @param defaultNextAction Default action for next track (engine.skipToNext)
     * @param defaultPreviousAction Default action for previous track (engine.skipToPrevious)
     * @param defaultSeekAction Default action for seek (engine.seekTo)
     */
    override fun attach(
        exoPlayer: Player,
        defaultPlayAction: () -> Unit,
        defaultPauseAction: () -> Unit,
        defaultStopAction: () -> Unit,
        defaultNextAction: () -> Unit,
        defaultPreviousAction: () -> Unit,
        defaultSeekAction: (Long) -> Unit,
    ) {
        mainHandler.post {
            // Release old session if any
            detachInternal()

            wrappedExoPlayer = exoPlayer
            exoPlayer.addListener(metadataListener)

            // Build ForwardingPlayer
            val wrapper = object : ForwardingPlayer(exoPlayer) {
                override fun play() {
                    handleCommand(RemoteCommand.PLAY) { defaultPlayAction() }
                }

                override fun pause() {
                    handleCommand(RemoteCommand.PAUSE) { defaultPauseAction() }
                }

                override fun stop() {
                    handleCommand(RemoteCommand.STOP) { defaultStopAction() }
                }

                override fun seekToNext() {
                    handleCommand(RemoteCommand.NEXTTRACK) { defaultNextAction() }
                }

                override fun seekToNextMediaItem() {
                    handleCommand(RemoteCommand.NEXTTRACK) { defaultNextAction() }
                }

                override fun seekToPrevious() {
                    handleCommand(RemoteCommand.PREVIOUSTRACK) { defaultPreviousAction() }
                }

                override fun seekToPreviousMediaItem() {
                    handleCommand(RemoteCommand.PREVIOUSTRACK) { defaultPreviousAction() }
                }

                override fun seekForward() {
                    handleCommand(RemoteCommand.SKIPFORWARD, intervalMs = skipIntervalMs) {
                        super.seekForward()
                    }
                }

                override fun seekBack() {
                    handleCommand(RemoteCommand.SKIPBACKWARD, intervalMs = skipIntervalMs) {
                        super.seekBack()
                    }
                }

                override fun seekTo(positionMs: Long) {
                    handleCommand(RemoteCommand.SEEKTO, positionMs = positionMs.toDouble()) {
                        defaultSeekAction(positionMs)
                    }
                }

                override fun isCommandAvailable(command: Int): Boolean {
                    return when (command) {
                        Player.COMMAND_SEEK_TO_NEXT,
                        Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM ->
                            enabledCommands.contains(RemoteCommand.NEXTTRACK)
                        Player.COMMAND_SEEK_TO_PREVIOUS,
                        Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM ->
                            enabledCommands.contains(RemoteCommand.PREVIOUSTRACK)
                        else -> super.isCommandAvailable(command)
                    }
                }

                override fun getAvailableCommands(): Player.Commands {
                    val base = super.getAvailableCommands()
                    val builder = base.buildUpon()
                    if (enabledCommands.contains(RemoteCommand.NEXTTRACK)) {
                        builder.add(Player.COMMAND_SEEK_TO_NEXT)
                        builder.add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
                    }
                    if (enabledCommands.contains(RemoteCommand.PREVIOUSTRACK)) {
                        builder.add(Player.COMMAND_SEEK_TO_PREVIOUS)
                        builder.add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
                    }
                    return builder.build()
                }

                private fun handleCommand(
                    command: RemoteCommand,
                    positionMs: Double? = null,
                    intervalMs: Double? = null,
                    defaultAction: () -> Unit
                ) {
                    if (!overriddenCommands.contains(command)) {
                        defaultAction()
                    }
                    onRemoteCommand?.invoke(command, positionMs, intervalMs)
                }
            }
            forwardingPlayer = wrapper

            // Create MediaSession
            val session = MediaSession.Builder(context, wrapper)
                .setCallback(mediaSessionCallback)
                .build()

            mediaSession = session
            SessionHolder.mediaSession = session

            // Start PlaybackService and register session
            try {
                val serviceIntent = Intent(context, PlaybackService::class.java)
                context.startService(serviceIntent)
            } catch (e: Exception) {
                Log.e(TAG, "Failed to start PlaybackService: ${e.message}")
            }

            PlaybackService.instance?.let { service ->
                service.addSession(session)
            }

            refreshMetadata()
            if (BuildConfig.DEBUG) Log.d(TAG, "MediaSession created and PlaybackService started")
        }
    }

    // MARK: - Configuration

    override fun setEnabledCommands(commands: Set<RemoteCommand>) {
        enabledCommands = commands
        mainHandler.post { updateSessionCommands() }
    }

    override fun setSkipInterval(intervalMs: Double) {
        skipIntervalMs = intervalMs
    }

    override fun overrideCommand(command: RemoteCommand) {
        overriddenCommands.add(command)
    }

    override fun clearCommandOverride(command: RemoteCommand) {
        overriddenCommands.remove(command)
    }

    override fun isCommandOverridden(command: RemoteCommand): Boolean {
        return overriddenCommands.contains(command)
    }

    // MARK: - Metadata

    /**
     * Manually override now playing metadata on the notification.
     *
     * Uses player.replaceMediaItem() — Media3 detects same URI and
     * only updates metadata without interrupting playback.
     */
    override fun updateNowPlayingInfo(info: NowPlayingInfo) {
        manualInfo = info
        mainHandler.post {
            val player = wrappedExoPlayer ?: return@post
            if (player.mediaItemCount == 0) return@post

            val currentItem = player.currentMediaItem ?: return@post
            val existingMetadata = currentItem.mediaMetadata
            val newMetadata = existingMetadata.buildUpon().apply {
                info.title?.let { setTitle(it) }
                info.artist?.let { setArtist(it) }
                info.album?.let { setAlbumTitle(it) }
                info.artworkUri?.let { setArtworkUri(Uri.parse(it)) }
                info.isLiveStream?.let {
                    setExtras(Bundle().apply { putBoolean("isLiveStream", it) })
                }
            }.build()

            val updatedItem = currentItem.buildUpon()
                .setMediaMetadataIfChanged(newMetadata)
                .build()

            player.replaceMediaItem(player.currentMediaItemIndex, updatedItem)

            info.rate?.let { rate ->
                if (rate > 0) player.setPlaybackSpeed(rate.toFloat())
            }
            info.currentTimeMs?.let { timeMs ->
                if (timeMs >= 0) player.seekTo(timeMs.toLong())
            }
        }
    }

    // MARK: - Teardown

    override fun detach() {
        mainHandler.post { detachInternal() }
    }

    private fun detachInternal() {
        wrappedExoPlayer?.removeListener(metadataListener)
        wrappedExoPlayer = null
        forwardingPlayer = null
        lastMetadataItemUri = null
        manualInfo = null

        mediaSession?.let { session ->
            PlaybackService.instance?.removeSession(session)
            session.release()
        }
        mediaSession = null
        SessionHolder.mediaSession = null
    }

    // MARK: - Private: metadata refresh

    private fun refreshMetadata() {
        val player = wrappedExoPlayer ?: return
        if (player.mediaItemCount == 0) return

        val manual = manualInfo
        if (manual != null) {
            // Re-apply manual metadata
            val currentItem = player.currentMediaItem ?: return
            val newMetadata = currentItem.mediaMetadata.buildUpon().apply {
                manual.title?.let { setTitle(it) }
                manual.artist?.let { setArtist(it) }
                manual.album?.let { setAlbumTitle(it) }
                manual.artworkUri?.let { setArtworkUri(Uri.parse(it)) }
            }.build()
            val updatedItem = currentItem.buildUpon()
                .setMediaMetadataIfChanged(newMetadata)
                .build()
            player.replaceMediaItem(player.currentMediaItemIndex, updatedItem)
            return
        }

        val currentItem = player.currentMediaItem ?: return
        val currentUri = currentItem.localConfiguration?.uri?.toString()
        val isTrackChange = currentUri != lastMetadataItemUri

        if (isTrackChange && currentUri != null) {
            lastMetadataItemUri = currentUri
            // Force MediaSession to re-read metadata
            val idx = player.currentMediaItemIndex
            player.replaceMediaItem(idx, currentItem)
        }
    }

    // MARK: - Private: MediaSession callback

    private val mediaSessionCallback = object : MediaSession.Callback {
        override fun onConnect(
            session: MediaSession,
            controller: MediaSession.ControllerInfo
        ): MediaSession.ConnectionResult {
            val playerCommands = buildPlayerCommands()
            return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                .setAvailablePlayerCommands(playerCommands)
                .setAvailableSessionCommands(
                    MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS
                )
                .build()
        }

        override fun onCustomCommand(
            session: MediaSession,
            controller: MediaSession.ControllerInfo,
            customCommand: SessionCommand,
            args: Bundle
        ): ListenableFuture<SessionResult> {
            return Futures.immediateFuture(SessionResult(SessionResult.RESULT_ERROR_NOT_SUPPORTED))
        }
    }
    
    // MARK: - Metadata deduplication helper
    
    /**
     * Update MediaSession metadata only if it differs from last pushed state.
     * Reduces redundant IPC overhead for energy optimization.
     */
    private fun Media3MediaItem.Builder.setMediaMetadataIfChanged(metadata: androidx.media3.common.MediaMetadata): Media3MediaItem.Builder {
        // Convert metadata to Bundle for comparison
        val newBundle = Bundle().apply {
            metadata.title?.let { putString("title", it.toString()) }
            metadata.artist?.let { putString("artist", it.toString()) }
            metadata.albumTitle?.let { putString("album", it.toString()) }
            metadata.artworkUri?.let { putString("artworkUri", it.toString()) }
        }
        
        // Check if metadata actually changed
        if (isBundleEqual(newBundle, lastPushedMetadata)) {
            // Skip redundant update
            return this
        }
        
        // Update cached state
        lastPushedMetadata = newBundle
        
        // Push to MediaSession
        return this.setMediaMetadata(metadata)
    }
    
    private fun isBundleEqual(a: Bundle?, b: Bundle?): Boolean {
        if (a == null && b == null) return true
        if (a == null || b == null) return false
        if (a.keySet() != b.keySet()) return false
        for (key in a.keySet()) {
            if (a.get(key) != b.get(key)) return false
        }
        return true
    }

    // MARK: - Private: command configuration

    private fun buildPlayerCommands(): Player.Commands {
        val builder = Player.Commands.Builder()
        builder.addAll(
            Player.COMMAND_PLAY_PAUSE,
            Player.COMMAND_GET_CURRENT_MEDIA_ITEM,
            Player.COMMAND_GET_METADATA,
            Player.COMMAND_GET_TIMELINE
        )

        for (cmd in enabledCommands) {
            when (cmd) {
                RemoteCommand.PLAY, RemoteCommand.PAUSE, RemoteCommand.TOGGLEPLAYPAUSE -> {
                    builder.add(Player.COMMAND_PLAY_PAUSE)
                }
                RemoteCommand.STOP -> {
                    builder.add(Player.COMMAND_STOP)
                }
                RemoteCommand.NEXTTRACK -> {
                    builder.add(Player.COMMAND_SEEK_TO_NEXT)
                    builder.add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
                }
                RemoteCommand.PREVIOUSTRACK -> {
                    builder.add(Player.COMMAND_SEEK_TO_PREVIOUS)
                    builder.add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
                }
                RemoteCommand.SKIPFORWARD, RemoteCommand.SKIPBACKWARD -> {
                    builder.add(Player.COMMAND_SEEK_FORWARD)
                    builder.add(Player.COMMAND_SEEK_BACK)
                }
                RemoteCommand.SEEKTO -> {
                    builder.add(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)
                }
            }
        }

        return builder.build()
    }

    private fun updateSessionCommands() {
        val session = mediaSession ?: return
        val playerCommands = buildPlayerCommands()
        for (controller in session.connectedControllers) {
            session.setAvailableCommands(
                controller,
                MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS,
                playerCommands
            )
        }
    }
}
