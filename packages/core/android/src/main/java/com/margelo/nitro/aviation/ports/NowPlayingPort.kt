package com.margelo.nitro.aviation.ports

import androidx.media3.common.Player
import com.margelo.nitro.aviation.NowPlayingInfo
import com.margelo.nitro.aviation.RemoteCommand

/**
 * NowPlayingPort — Hexagonal port interface for lock screen / notification
 * / Bluetooth now-playing display and remote command handling.
 *
 * On Android, Media3's MediaSession handles most now-playing updates
 * automatically via the ForwardingPlayer. This port formalizes the
 * configuration and command interception interface.
 *
 * The default implementation is Media3SessionAdapter. This port can be
 * extracted to a separate package in the future.
 */
interface NowPlayingPort {
    // -- Remote Command Callback --

    /** Called when a remote command is received. */
    var onRemoteCommand: ((command: RemoteCommand, positionMs: Double?, intervalMs: Double?) -> Unit)?

    // -- Configuration --

    /** Set which remote commands are enabled. */
    fun setEnabledCommands(commands: Set<RemoteCommand>)

    /** Set the skip forward/backward interval in milliseconds. */
    fun setSkipInterval(intervalMs: Double)

    /** Mark a command as overridden by JS. */
    fun overrideCommand(command: RemoteCommand)

    /** Remove a JS override, restoring the native default. */
    fun clearCommandOverride(command: RemoteCommand)

    /** Whether a command is currently overridden by JS. */
    fun isCommandOverridden(command: RemoteCommand): Boolean

    // -- Now Playing Info --

    /** Set manual now-playing info from JS. */
    fun updateNowPlayingInfo(info: NowPlayingInfo)

    // -- Lifecycle --

    /** Attach to a player. Creates MediaSession + ForwardingPlayer with default actions. */
    fun attach(
        exoPlayer: Player,
        defaultPlayAction: () -> Unit,
        defaultPauseAction: () -> Unit,
        defaultStopAction: () -> Unit,
        defaultNextAction: () -> Unit,
        defaultPreviousAction: () -> Unit,
        defaultSeekAction: (Long) -> Unit,
    )

    /** Detach and release the MediaSession. */
    fun detach()
}
