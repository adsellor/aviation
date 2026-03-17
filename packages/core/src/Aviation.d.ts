import type { AudioSession as AudioSessionHybrid } from './specs/AudioSession.nitro';
import type { PlaybackEngine as PlaybackEngineHybrid } from './specs/PlaybackEngine.nitro';
import type { MediaItem as MediaItemHybrid } from './specs/MediaItem.nitro';
import type { AudioSessionConfig, RemoteCommand, RemoteCommandEvent, PlaybackMetricEvent, PreloadConfig, CacheConfig, BufferConfig } from './specs/types.nitro';
import type { AdsController } from './specs/AdsController.nitro';
export interface SetupOptions {
    /** Audio session config. Default: { category: 'playback' }. */
    audio?: AudioSessionConfig;
    /**
     * Remote commands to enable on lock screen / notification.
     * Default: ['play', 'pause', 'nextTrack', 'previousTrack',
     *           'skipForward', 'skipBackward', 'seekTo', 'togglePlayPause']
     */
    enabledCommands?: RemoteCommand[];
    /**
     * Compact commands for Android notification (up to 3).
     * iOS: no-op (system decides compact layout).
     */
    compactCommands?: RemoteCommand[];
    /** Skip forward/backward interval in ms. Default: 15000. */
    skipIntervalMs?: number;
    /**
     * Preload configuration for upcoming queue items.
     * Controls cache pre-download and warm player item pool.
     */
    preload?: PreloadConfig;
    /** Cache configuration. Omit to disable caching. */
    cache?: CacheConfig;
    /** Buffer duration configuration. Omit for platform defaults. */
    buffer?: BufferConfig;
}
export type RemoteCommandHandler = (event: RemoteCommandEvent) => void;
export declare const Aviation: {
    /**
     * Initialize the audio/video system. Call once at app startup,
     * outside of any React component (e.g. at module scope).
     *
     * Creates and wires: AudioSession, PlaybackEngine (unified player/queue/now-playing).
     * Registers default remote command handlers for all enabled commands.
     *
     * @example
     * ```ts
     * import { Aviation } from 'react-native-aviation';
     *
     * Aviation.setup({
     *   audio: { category: 'playback' },
     *   enabledCommands: ['play', 'pause', 'nextTrack', 'previousTrack'],
     *   skipIntervalMs: 30000,
     * });
     * ```
     */
    setup(options?: SetupOptions): Promise<void>;
    /**
     * Tear down the audio/video system and release all resources.
     *
     * Stops playback, releases the engine and audio session, clears all
     * listeners, and resets the singleton to its pre-setup state. After
     * calling teardown, you can call `setup()` again to re-initialize.
     *
     * Typical use cases:
     * - User logout (stop all playback, free resources)
     * - App background cleanup
     * - Hot-reload during development
     *
     * Safe to call multiple times or before setup — extra calls are no-ops.
     *
     * @example
     * ```ts
     * // On logout
     * await Aviation.teardown();
     *
     * // Later, on re-login
     * await Aviation.setup({ audio: { category: 'playback' } });
     * ```
     */
    teardown(): Promise<void>;
    /**
     * Override a remote command with a custom JS handler.
     *
     * Native will suppress its default action for this command and only
     * dispatch the event to JS. Your handler is responsible for performing
     * the action (or choosing not to).
     *
     * Call `clearRemoteCommandOverride` to restore native default.
     * Can be called before or after setup().
     */
    overrideRemoteCommand(command: RemoteCommand, handler: RemoteCommandHandler): void;
    /**
     * Remove a JS override for a command, restoring native default handling.
     */
    clearRemoteCommandOverride(command: RemoteCommand): void;
    /**
     * Subscribe to a remote command event (observer / listener).
     * Always fires when the command is received, regardless of whether
     * native handled it or JS overrode it. Use for analytics, UI updates, etc.
     *
     * Returns an unsubscribe function.
     */
    onRemoteCommand(command: RemoteCommand, callback: RemoteCommandHandler): () => void;
    /** Whether setup() has completed. */
    readonly isSetup: boolean;
    /**
     * Get the singleton PlaybackEngine instance.
     * Throws if setup() hasn't been called.
     */
    getEngine(): PlaybackEngineHybrid;
    /**
     * Get the singleton AudioSession instance.
     * Throws if setup() hasn't been called.
     */
    getSession(): AudioSessionHybrid;
    /** Clear the entire disk cache. Resolves when complete. */
    clearCache(): Promise<void>;
    /** Get current cache size in bytes. */
    getCacheSize(): number;
    /** Check if a specific URI is cached. */
    isCached(uri: string): boolean;
    /** Enable or disable caching at runtime. */
    setCacheEnabled(enabled: boolean): void;
    /**
     * Subscribe to cache hit/miss events.
     * Events flow through the onPlaybackMetric channel.
     * Returns an unsubscribe function.
     */
    onCacheEvent(callback: (event: {
        uri: string;
        hit: boolean;
        bytes: number;
    }) => void): () => void;
    /**
     * Subscribe to playback metric events (cache, preload, TTFF).
     * Returns an unsubscribe function.
     */
    onPlaybackMetric(callback: (event: PlaybackMetricEvent) => void): () => void;
    /**
     * Imperatively preload a list of items (L1 cache pre-download + L2 warm pool).
     *
     * Items are preloaded in the background. DRM and live content are skipped.
     * Preloading must be enabled via `setup({ preload })` or `setPreloadEnabled(true)` first.
     *
     * @example
     * ```ts
     * const items = uris.map(uri => MediaItem.create({ uri }));
     * Aviation.preload(items);
     * ```
     */
    preload(items: MediaItemHybrid[]): void;
    /**
     * Update preload configuration at runtime.
     * Changes take effect on the next queue change event.
     */
    setPreloadConfig(config: PreloadConfig): void;
    /** Enable or disable preloading at runtime. */
    setPreloadEnabled(enabled: boolean): void;
    /** Update buffer configuration at runtime. Takes effect on next load. */
    setBufferConfig(config: BufferConfig): void;
    /**
     * Register an ads controller (e.g., from @aviation/ima-ads).
     *
     * The ads controller operates as a sidecar to the playback engine.
     * It subscribes to ad events and exposes ad state to hooks.
     */
    setAdsController(controller: AdsController): void;
    /**
     * Get the registered ads controller, or undefined if none.
     */
    getAdsController(): AdsController | undefined;
};
//# sourceMappingURL=Aviation.d.ts.map