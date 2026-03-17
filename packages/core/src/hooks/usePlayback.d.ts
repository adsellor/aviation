import type { AviationError } from '../errors';
import type { PlaybackState, ItemSource } from '../specs/types.nitro';
import type { MediaItem } from '../specs/MediaItem.nitro';
/**
 * Snapshot of the current playback state, derived from the
 * singleton PlaybackEngine via the internal store.
 */
export interface PlaybackInfo {
    /** Current playback state (idle, loading, ready, playing, paused, buffering, stopped, error). */
    state: PlaybackState;
    /** Whether the engine is currently playing audio/video. */
    isPlaying: boolean;
    /** Whether playback is paused. */
    isPaused: boolean;
    /** Whether the engine has loaded content and is ready to play. */
    isLoaded: boolean;
    /** Whether the engine is in a buffering state. */
    isBuffering: boolean;
    /** Whether the current media is a live stream. */
    isLive: boolean;
    /** The currently loaded media item (or undefined). */
    currentItem: MediaItem | undefined;
    /** How the current item was loaded (queue, direct, external, none). */
    currentItemSource: ItemSource;
    /**
     * Last playback error, if state is 'error'.
     *
     * Contains a typed `code` for programmatic handling, the original
     * `message` string, and an `isRetryable` hint.
     *
     * @example
     * ```ts
     * if (error?.code === 'NETWORK_ERROR' && error.isRetryable) {
     *   showRetryButton();
     * }
     * ```
     */
    error: AviationError | undefined;
}
/**
 * React hook that subscribes to the singleton PlaybackEngine's state.
 *
 * Uses `useSyncExternalStore` for tear-free reads. Re-renders only when
 * state, current item, or error actually changes.
 *
 * Requires `Aviation.setup()` to have been called. Returns idle state
 * if the engine is not yet initialized.
 *
 * @example
 * ```tsx
 * function PlayerControls() {
 *   const { state, isPlaying, currentItem } = usePlayback();
 *   return <Text>{isPlaying ? 'Playing' : state} - {currentItem?.title}</Text>;
 * }
 * ```
 */
export declare function usePlayback(): PlaybackInfo;
//# sourceMappingURL=usePlayback.d.ts.map