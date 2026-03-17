import type { PlaybackInfo } from './usePlayback';
import type { MediaPosition, MediaItemConfig } from '../specs/types.nitro';
import type { PlaybackEngine } from '../specs/PlaybackEngine.nitro';
import type { MediaItem as MediaItemInstance } from '../specs/MediaItem.nitro';
/**
 * Combined player state returned by {@link usePlayer}.
 *
 * Merges playback state, media position, and bound action methods
 * into a single object for the common case where you need everything.
 *
 * For performance-sensitive UIs (e.g. a seek bar that updates at 250ms),
 * prefer the granular {@link useMediaPosition} hook instead — it avoids
 * re-renders from unrelated state changes.
 */
export interface PlayerState extends PlaybackInfo {
    /** Current media position, duration, progress, and live edge info. */
    position: MediaPosition;
    /**
     * The singleton PlaybackEngine instance, or `undefined` if
     * {@link Aviation.setup} hasn't been called yet.
     *
     * Use this escape hatch for advanced operations not covered by the
     * convenience actions below (e.g. `engine.setQueue()`).
     */
    engine: PlaybackEngine | undefined;
    /**
     * Start playback.
     *
     * - No arguments: resume current item (`engine.play()`).
     * - String argument: create a {@link MediaItem} from the URI and play it.
     * - Object argument: create a {@link MediaItem} from config and play it.
     *
     * @example
     * ```ts
     * // Resume
     * await play();
     *
     * // Play a URI
     * await play('https://example.com/track.mp3');
     *
     * // Play with metadata
     * await play({ uri: 'https://example.com/track.mp3', title: 'My Song' });
     * ```
     */
    play: (uriOrConfig?: string | MediaItemConfig) => Promise<void>;
    /** Pause playback. No-op if not playing. */
    pause: () => Promise<void>;
    /** Stop playback and release the current item. */
    stop: () => Promise<void>;
    /**
     * Seek to a position in milliseconds.
     *
     * @param positionMs - Target position in milliseconds.
     */
    seekTo: (positionMs: number) => Promise<void>;
    /**
     * Skip to the next item in the queue.
     * Rejects if the queue is empty or at the end.
     */
    skipToNext: () => Promise<void>;
    /**
     * Skip to the previous item in the queue.
     * Rejects if there is no previous item.
     */
    skipToPrevious: () => Promise<void>;
    /**
     * Skip to a specific index in the queue.
     *
     * @param index - Zero-based queue index.
     */
    skipToIndex: (index: number) => Promise<void>;
    /**
     * Load a {@link MediaItem} and begin playback.
     *
     * Use this when you already have a `MediaItem` instance (e.g. from
     * the queue). For simple URI playback, prefer {@link play} instead.
     */
    loadAndPlay: (item: MediaItemInstance) => Promise<void>;
}
/**
 * All-in-one React hook for media playback.
 *
 * Combines {@link usePlayback} (state) and {@link useMediaPosition}
 * (time/progress) with bound action methods for play, pause, seek,
 * and queue navigation. This is the recommended hook for most UIs.
 *
 * Re-renders when playback state, current item, error, or media
 * position changes. For high-frequency position-only updates (e.g. a
 * custom seek bar), use the standalone {@link useMediaPosition} hook
 * to avoid unnecessary re-renders from state changes.
 *
 * Requires {@link Aviation.setup} to have been called. All actions
 * are safe to call before setup — they return rejected promises with
 * a descriptive error.
 *
 * @example
 * ```tsx
 * function MiniPlayer() {
 *   const {
 *     isPlaying, isPaused, currentItem,
 *     position, play, pause, seekTo,
 *   } = usePlayer();
 *
 *   return (
 *     <View>
 *       <Text>{currentItem?.title ?? 'Nothing playing'}</Text>
 *       <Slider
 *         value={position.progress}
 *         onSlidingComplete={v => seekTo(v * position.durationMs)}
 *       />
 *       <Button
 *         title={isPlaying ? 'Pause' : 'Play'}
 *         onPress={() => isPlaying ? pause() : play()}
 *       />
 *     </View>
 *   );
 * }
 * ```
 *
 * @example
 * ```tsx
 * function PlayButton({ uri }: { uri: string }) {
 *   const { play } = usePlayer();
 *   return <Button title="Play" onPress={() => play(uri)} />;
 * }
 * ```
 */
export declare function usePlayer(): PlayerState;
//# sourceMappingURL=usePlayer.d.ts.map