import { useMemo } from 'react';
import { useAviationPlayer } from '../AviationContext';
import { MediaItem, isMediaItem } from '../imperative/MediaItem';
import { devWarn } from '../logger';
import type { MediaItemConfig } from '../specs/types.nitro';
import type { MediaItem as MediaItemInstance } from '../specs/MediaItem.nitro';
import type { AviationPlayer } from '../Aviation';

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
   * @param autoPlay - Whether to start playing once loaded. Defaults to
   *   `true`; pass `false` to position and load the item while leaving it
   *   paused at its start.
   */
  skipToIndex: (index: number, autoPlay?: boolean) => Promise<void>;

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
 * Reads the nearest provider player unless a player is passed explicitly.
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
export function usePlayerActions(playerArg?: AviationPlayer): PlayerActions {
  const player = useAviationPlayer(playerArg);

  // Return a stable actions object that never changes identity.
  const actions = useMemo<PlayerActions>(
    () => ({
      play: async (uriOrConfig?: string | MediaItemConfig): Promise<void> => {
        const engine = player.engine;
        if (uriOrConfig === undefined) {
          if (engine.state === 'idle') {
            devWarn(
              'actions',
              'play() called with no arguments but engine is idle.',
              {
                hint: 'Call load() first to load a media item, then play() to start playback.',
              }
            );
          }
          // Player-level: routes to the receiver while casting.
          return player.play();
        }

        // No cast special-case here: a load goes to the engine, and the engine
        // redirects it to whichever output owns playback.
        const item =
          typeof uriOrConfig === 'string'
            ? MediaItem.fromUri(uriOrConfig)
            : MediaItem.create(uriOrConfig);
        return engine.loadAndPlay(item);
      },

      pause: async (): Promise<void> => {
        return player.pause();
      },

      stop: async (): Promise<void> => {
        return player.stop();
      },

      seekTo: async (positionMs: number): Promise<void> => {
        return player.seekTo(positionMs);
      },

      skipToNext: async (): Promise<void> => {
        return player.skipToNext();
      },

      skipToPrevious: async (): Promise<void> => {
        return player.skipToPrevious();
      },

      skipToIndex: async (index: number, autoPlay = true): Promise<void> => {
        return player.engine.skipToIndex(index, autoPlay);
      },

      load: async (
        uriOrConfig: string | MediaItemConfig | MediaItemInstance
      ): Promise<void> => {
        const engine = player.engine;

        if (isMediaItem(uriOrConfig)) {
          return engine.load(uriOrConfig);
        }

        const item =
          typeof uriOrConfig === 'string'
            ? MediaItem.fromUri(uriOrConfig)
            : MediaItem.create(uriOrConfig as MediaItemConfig);
        return engine.load(item);
      },

      loadAndPlay: async (item: MediaItemInstance): Promise<void> => {
        return player.engine.loadAndPlay(item);
      },
    }),
    [player]
  );

  return actions;
}
