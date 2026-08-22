package com.margelo.nitro.aviation.ports

import androidx.media3.common.Player
import com.margelo.nitro.aviation.NowPlayingInfo
import com.margelo.nitro.aviation.RemoteCommand

/**
 * NowPlayingPort — lock screen / notification / Bluetooth now-playing
 * display and remote command handling.
 *
 * Unlike [DecoderPort], this is NOT a platform-agnostic port: its whole
 * reason to exist is wrapping a Media3 session (ForwardingPlayer), so the
 * `Player` parameter on attach() is deliberate. The engine reaches the
 * player through its composition root, keeping every other layer free of
 * Media3 types. If a second backend ever appears (e.g., legacy
 * RemoteViews notifications), extract a narrower interface then.
 *
 * The default implementation is Media3SessionAdapter.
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
