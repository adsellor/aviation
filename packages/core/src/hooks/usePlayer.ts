import { Aviation } from '../Aviation';
import { MediaItem } from '../imperative/MediaItem';
import { devWarn } from '../logger';
import { usePlayback } from './usePlayback';
import { useMediaPosition } from './useMediaPosition';
import type { PlaybackInfo } from './usePlayback';
import type { MediaPosition, MediaItemConfig } from '../specs/types.nitro';
import type { PlaybackEngine } from '../specs/PlaybackEngine.nitro';
import type { MediaItem as MediaItemInstance } from '../specs/MediaItem.nitro';

/**
 * Type guard: checks if a value is a Nitro HybridObject MediaItem instance
 * (as opposed to a plain MediaItemConfig object).
 *
 * HybridObjects created by Nitro have a `dispose()` method from the
 * HybridObject base interface. Plain config objects do not.
 */
function isMediaItemInstance(value: unknown): value is MediaItemInstance {
  return (
    typeof value === 'object' &&
    value !== null &&
    'uri' in value &&
    typeof (value as Record<string, unknown>).dispose === 'function'
  );
}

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
   *
   * @remarks When `engine` is `undefined`, all convenience actions
   * (`play`, `load`, `pause`, etc.) emit a `console.warn` in development
   * and return a rejected promise. Guard on `engine` or use
   * {@link useAviationReady} before calling actions.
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
   * Load a {@link MediaItem} without starting playback.
   *
   * Accepts three forms — behavior differs between them:
   * - `string` — treated as a bare URI. A `MediaItem` is created with no
   *   metadata. Equivalent to `MediaItem.fromUri(uri)`.
   * - `MediaItemConfig` — a plain config object with `uri`, `mediaType`,
   *   and optional metadata. A `MediaItem` is created via the factory.
   *   **`mediaType` is required** — omitting it causes undefined decoder
   *   pipeline selection.
   * - `MediaItemInstance` — a pre-created `MediaItem` HybridObject (e.g.
   *   from `MediaItem.create()`). Used directly with no factory call.
   *   Detected by the presence of a `dispose()` method.
   *
   * @example
   * ```ts
   * // Load content, show ad, then play
   * await load({ uri: 'https://example.com/video.mp4', mediaType: 'videoOnDemand' });
   * await controller.requestAd(adTagUrl);
   * await play();
   * ```
   */
  load: (uriOrConfig: string | MediaItemConfig | MediaItemInstance) => Promise<void>;

  /**
   * Load a {@link MediaItem} and begin playback.
   *
   * Use this when you already have a `MediaItem` instance (e.g. from
   * the queue). For simple URI playback, prefer {@link play} instead.
   */
  loadAndPlay: (item: MediaItemInstance) => Promise<void>;
}

// Returns a rejected promise with a dev warning when the engine isn't ready.
// A fresh promise is created on each call so there is no module-level
// unhandled rejection to suppress, and callers get a real stack trace.
function notInitialized(action: string): Promise<void> {
  devWarn('actions', `"${action}" called before Aviation.setup() completed.`, {
    hint: 'Await Aviation.setup() in your app entry point before invoking playback actions.',
  });
  return Promise.reject(
    new Error(`[Aviation] "${action}" called before setup(). Not initialized.`)
  );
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
export function usePlayer(): PlayerState {
  const playback = usePlayback();
  const position = useMediaPosition();

  const engine = Aviation.tryGetEngine();

  const play = async (
    uriOrConfig?: string | MediaItemConfig
  ): Promise<void> => {
    if (!engine) return notInitialized('play');
        if (uriOrConfig === undefined) {
      if (engine.state === 'idle') {
        devWarn('actions', 'play() called with no arguments but engine is idle.', {
          hint: 'Call load() first to load a media item, then play() to start playback.',
        });
      }
      return engine.play();
    }

    const item =
      typeof uriOrConfig === 'string'
        ? MediaItem.fromUri(uriOrConfig)
        : MediaItem.create(uriOrConfig);
    return engine.loadAndPlay(item);
  };

  const pause = async (): Promise<void> => {
    if (!engine) return notInitialized('pause');
    return engine.pause();
  };

  const stop = async (): Promise<void> => {
    if (!engine) return notInitialized('stop');
    return engine.stop();
  };

  const seekTo = async (positionMs: number): Promise<void> => {
    if (!engine) return notInitialized('seekTo');
    return engine.seekTo(positionMs);
  };

  const skipToNext = async (): Promise<void> => {
    if (!engine) return notInitialized('skipToNext');
    return engine.skipToNext();
  };

  const skipToPrevious = async (): Promise<void> => {
    if (!engine) return notInitialized('skipToPrevious');
    return engine.skipToPrevious();
  };

  const skipToIndex = async (index: number): Promise<void> => {
    if (!engine) return notInitialized('skipToIndex');
    return engine.skipToIndex(index);
  };

  const load = async (
    uriOrConfig: string | MediaItemConfig | MediaItemInstance
  ): Promise<void> => {
    if (!engine) return notInitialized('load');
    
    // If it's already a MediaItem instance, use it directly
    if (isMediaItemInstance(uriOrConfig)) {
      return engine.load(uriOrConfig);
    }
    
    // Otherwise create a MediaItem from string or config
    const item =
      typeof uriOrConfig === 'string'
        ? MediaItem.fromUri(uriOrConfig)
        : MediaItem.create(uriOrConfig as MediaItemConfig);
    return engine.load(item);
  };

  const loadAndPlay = async (item: MediaItemInstance): Promise<void> => {
    if (!engine) return notInitialized('loadAndPlay');
    return engine.loadAndPlay(item);
  };

  return {
    ...playback,
    position,
    engine,
    play,
    pause,
    stop,
    seekTo,
    skipToNext,
    skipToPrevious,
    skipToIndex,
    load,
    loadAndPlay,
  };
}
