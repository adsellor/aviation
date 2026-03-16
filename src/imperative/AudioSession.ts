import { NitroModules } from 'react-native-nitro-modules';
import type { AudioSession as AudioSessionHybrid } from '../specs/AudioSession.nitro';
import type { AudioSessionFactory } from '../specs/AudioSession.nitro';
import type { AudioSessionConfig } from '../specs/types.nitro';

const factory = NitroModules.createHybridObject<AudioSessionFactory>(
  'AudioSessionFactory'
);

// ─── Shared singleton state ─────────────────────────────────────────

let _sharedSession: AudioSessionHybrid | null = null;
let _sharedRefCount = 0;

/**
 * Imperative API for creating AudioSession instances.
 *
 * @example
 * ```ts
 * // Custom session
 * const session = AudioSession.create({ category: 'playback' })
 * await session.activate()
 *
 * // Shared singleton (used automatically by useAudio/useVideo)
 * const session = AudioSession.shared()
 * ```
 */
export const AudioSession = {
  /**
   * Create an audio session with the given configuration.
   * The session must be activated before use.
   */
  create(config: AudioSessionConfig): AudioSessionHybrid {
    return factory.create(config);
  },

  /**
   * Create a default audio session (playback category, default mode).
   */
  createDefault(): AudioSessionHybrid {
    return factory.createDefault();
  },

  /**
   * Get the shared default audio session singleton.
   * Lazily created on first call (playback category, default mode).
   *
   * Used automatically by `useAudio` / `useVideo` when no explicit
   * `audioSession` option is provided.
   *
   * Call `AudioSession.setShared()` before first use (e.g. in
   * `Aviation.setup()`) to replace the default with a custom config.
   */
  shared(): AudioSessionHybrid {
    if (_sharedSession === null) {
      _sharedSession = factory.createDefault();
    }
    return _sharedSession;
  },

  /**
   * Replace the shared session with a pre-configured one.
   * Must be called before any hook acquires the shared session
   * (typically in `Aviation.setup()`).
   *
   * If the shared session was already created and has active consumers,
   * the old session is deactivated first.
   */
  setShared(session: AudioSessionHybrid): void {
    if (_sharedSession !== null && _sharedRefCount > 0) {
      _sharedSession.deactivate();
    }
    _sharedSession = session;
  },

  /**
   * Increment the shared session ref count and activate on first acquire.
   * Called by hooks when they start using the shared session.
   */
  acquireShared(): void {
    _sharedRefCount++;
    if (_sharedRefCount === 1) {
      AudioSession.shared().activate();
    }
  },

  /**
   * Decrement the shared session ref count and deactivate when the
   * last consumer releases. Called by hooks on unmount.
   */
  releaseShared(): void {
    _sharedRefCount = Math.max(0, _sharedRefCount - 1);
    if (_sharedRefCount === 0 && _sharedSession !== null) {
      _sharedSession.deactivate();
    }
  },
};
