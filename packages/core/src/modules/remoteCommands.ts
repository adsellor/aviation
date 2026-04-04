/**
 * Remote command override/observe system.
 *
 * Owns the per-command observer and override Maps. Aviation.ts delegates
 * all remote-command operations here.
 */
import { log } from '../logger';
import type {
  RemoteCommand,
  RemoteCommandEvent,
} from '../specs/types.nitro';
import type { PlaybackEngine } from '../specs/PlaybackEngine.nitro';

export type RemoteCommandHandler = (event: RemoteCommandEvent) => void;

// ─── Internal state ─────────────────────────────────────────────────

/** Per-command observer callbacks (always fire, for analytics/UI). */
const _commandObservers = new Map<RemoteCommand, Set<RemoteCommandHandler>>();

/** Per-command override handlers (when set, native suppresses default). */
const _commandOverrides = new Map<RemoteCommand, RemoteCommandHandler>();

// ─── Setup wiring ───────────────────────────────────────────────────

/**
 * Wire the native onRemoteCommand callback during setup().
 * Routes incoming events to overrides and observers.
 */
export function wireRemoteCommands(engine: PlaybackEngine): void {
  engine.onRemoteCommand((event: RemoteCommandEvent) => {
    log.verbose('commands', 'remote command received', { command: event.command });
    const override = _commandOverrides.get(event.command);
    if (override) override(event);

    const observers = _commandObservers.get(event.command);
    if (observers) observers.forEach((cb) => cb(event));
  });
}

/**
 * Apply any overrides registered before setup() to the engine.
 * Called after wireRemoteCommands() during setup().
 */
export function applyPendingOverrides(engine: PlaybackEngine): void {
  for (const cmd of _commandOverrides.keys()) {
    engine.overrideRemoteCommand(cmd);
  }
}

// ─── Public API (delegated from Aviation) ───────────────────────────

/**
 * Override a remote command with a custom JS handler.
 * Native will suppress its default action for this command.
 */
export function overrideRemoteCommand(
  command: RemoteCommand,
  handler: RemoteCommandHandler,
  engine: PlaybackEngine | null
): void {
  log.debug('commands', 'override registered', { command });
  _commandOverrides.set(command, handler);
  engine?.overrideRemoteCommand(command);
}

/**
 * Remove a JS override for a command, restoring native default handling.
 */
export function clearRemoteCommandOverride(
  command: RemoteCommand,
  engine: PlaybackEngine | null
): void {
  log.debug('commands', 'override cleared', { command });
  _commandOverrides.delete(command);
  engine?.clearRemoteCommandOverride(command);
}

/**
 * Subscribe to a remote command event (observer / listener).
 * Always fires when the command is received, regardless of override state.
 * Returns an unsubscribe function.
 */
export function onRemoteCommand(
  command: RemoteCommand,
  callback: RemoteCommandHandler
): () => void {
  let observers = _commandObservers.get(command);
  if (!observers) {
    observers = new Set();
    _commandObservers.set(command, observers);
  }
  observers.add(callback);
  return () => {
    observers!.delete(callback);
  };
}

/**
 * Clear all override and observer Maps. Called during teardown().
 */
export function resetRemoteCommands(): void {
  _commandObservers.clear();
  _commandOverrides.clear();
}
