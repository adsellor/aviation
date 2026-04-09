import { useRef, useMemo } from 'react';
import { Aviation } from '../Aviation';
import { MediaItem } from '../imperative/MediaItem';
import { devWarn } from '../logger';
import type { MediaItemConfig } from '../specs/types.nitro';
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
 * Action methods for controlling media playback.
 *
 * This interface contains ONLY imperative action methods -- no reactive state.
 * Components that use only these actions will NOT re-render on playback state,
 * position, or current item changes.
 */
export interface PlayerActions {
  /**
   * Start playback.
   *
   * - No arguments: resume current item.
   * - String argument: create a MediaItem from the URI and play it.
   * - Object argument: create a MediaItem from config and play it.
   */
  play: (uriOrConfig?: string | MediaItemConfig) => Promise<void>;

  /** Pause playback. No-op if not playing. */
  pause: () => Promise<void>;

  /** Stop playback and release the current item. */
  stop: () => Promise<void>;

  /**
   * Seek to a position in milliseconds.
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
   * @param index - Zero-based queue index.
   */
  skipToIndex: (index: number) => Promise<void>;

  /**
   * Load a MediaItem without starting playback.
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
   */
  load: (
    uriOrConfig: string | MediaItemConfig | MediaItemInstance
  ) => Promise<void>;

  /**
   * Load a MediaItem and begin playback.
   *
   * Use this when you already have a MediaItem instance (e.g. from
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
 * React hook that returns ONLY imperative action methods for media playback.
 *
 * Unlike {@link usePlayer}, this hook does NOT subscribe to any reactive state.
 * Components using `usePlayerActions()` will NOT re-render when playback state,
 * media position, or the current item changes. This makes it ideal for:
 *
 * - Play/pause buttons that receive their visual state from a parent
 * - Skip controls
 * - Queue navigation triggers
 * - Any component that dispatches actions but doesn't display playback info
 *
 * The returned object has a stable identity (same reference across renders),
 * so it is safe to include in dependency arrays without causing re-renders.
 *
 * Requires {@link Aviation.setup} to have been called before actions are
 * invoked. All actions are safe to call before setup -- they return rejected
 * promises with a descriptive error.
 *
 * @example
 * ```tsx
 * function SkipButton() {
 *   const { skipToNext } = usePlayerActions();
 *   return <Button title="Next" onPress={() => skipToNext()} />;
 * }
 * ```
 *
 * @see {@link usePlayer} for an all-in-one hook that includes reactive state.
 */
export function usePlayerActions(): PlayerActions {
  // Hold engine reference in a ref so action closures always read the latest.
  // This is updated on every render (cheap, no subscription) so actions work
  // even if Aviation.setup() is called after the component mounts.
  const engineRef = useRef<PlaybackEngine | undefined>(undefined);
  engineRef.current = Aviation.tryGetEngine();

  // Return a stable actions object that never changes identity.
  // Each method reads engineRef.current at call time.
  const actions = useMemo<PlayerActions>(
    () => ({
      play: async (
        uriOrConfig?: string | MediaItemConfig
      ): Promise<void> => {
        const engine = engineRef.current;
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
      },

      pause: async (): Promise<void> => {
        const engine = engineRef.current;
        if (!engine) return notInitialized('pause');
        return engine.pause();
      },

      stop: async (): Promise<void> => {
        const engine = engineRef.current;
        if (!engine) return notInitialized('stop');
        return engine.stop();
      },

      seekTo: async (positionMs: number): Promise<void> => {
        const engine = engineRef.current;
        if (!engine) return notInitialized('seekTo');
        return engine.seekTo(positionMs);
      },

      skipToNext: async (): Promise<void> => {
        const engine = engineRef.current;
        if (!engine) return notInitialized('skipToNext');
        return engine.skipToNext();
      },

      skipToPrevious: async (): Promise<void> => {
        const engine = engineRef.current;
        if (!engine) return notInitialized('skipToPrevious');
        return engine.skipToPrevious();
      },

      skipToIndex: async (index: number): Promise<void> => {
        const engine = engineRef.current;
        if (!engine) return notInitialized('skipToIndex');
        return engine.skipToIndex(index);
      },

      load: async (
        uriOrConfig: string | MediaItemConfig | MediaItemInstance
      ): Promise<void> => {
        const engine = engineRef.current;
        if (!engine) return notInitialized('load');

        if (isMediaItemInstance(uriOrConfig)) {
          return engine.load(uriOrConfig);
        }

        const item =
          typeof uriOrConfig === 'string'
            ? MediaItem.fromUri(uriOrConfig)
            : MediaItem.create(uriOrConfig as MediaItemConfig);
        return engine.load(item);
      },

      loadAndPlay: async (item: MediaItemInstance): Promise<void> => {
        const engine = engineRef.current;
        if (!engine) return notInitialized('loadAndPlay');
        return engine.loadAndPlay(item);
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  return actions;
}
