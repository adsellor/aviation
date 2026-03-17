import type { AudioSession as AudioSessionHybrid } from '../specs/AudioSession.nitro';
import type { AudioSessionConfig } from '../specs/types.nitro';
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
export declare const AudioSession: {
    /**
     * Create an audio session with the given configuration.
     * The session must be activated before use.
     */
    create(config: AudioSessionConfig): AudioSessionHybrid;
    /**
     * Create a default audio session (playback category, default mode).
     */
    createDefault(): AudioSessionHybrid;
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
    shared(): AudioSessionHybrid;
    /**
     * Replace the shared session with a pre-configured one.
     * Must be called before any hook acquires the shared session
     * (typically in `Aviation.setup()`).
     *
     * If the shared session was already created and has active consumers,
     * the old session is deactivated first.
     */
    setShared(session: AudioSessionHybrid): void;
    /**
     * Increment the shared session ref count and activate on first acquire.
     * Called by hooks when they start using the shared session.
     */
    acquireShared(): void;
    /**
     * Decrement the shared session ref count and deactivate when the
     * last consumer releases. Called by hooks on unmount.
     */
    releaseShared(): void;
};
//# sourceMappingURL=AudioSession.d.ts.map