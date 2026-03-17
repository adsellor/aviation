import { useSyncExternalStore, useRef, useCallback } from 'react';
import { store } from '../store';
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

const IDLE_INFO: PlaybackInfo = {
  state: 'idle',
  isPlaying: false,
  isPaused: false,
  isLoaded: false,
  isBuffering: false,
  isLive: false,
  currentItem: undefined,
  currentItemSource: 'none',
  error: undefined,
};

// Stable subscribe function — must NOT be recreated on every render
// or useSyncExternalStore will infinite-loop.
function subscribePlayback(cb: () => void): () => void {
  const unsubs = [
    store.subscribeState(cb),
    store.subscribeCurrentItem(cb),
    store.subscribeError(cb),
  ];
  return () => unsubs.forEach((u) => u());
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
export function usePlayback(): PlaybackInfo {
  const ref = useRef<PlaybackInfo>(IDLE_INFO);

  const getSnapshot = useCallback(() => {
    const state = store.playbackState;
    const item = store.currentItem;
    const source = store.currentItemSource;
    const error = store.error;
    const prev = ref.current;

    if (
      prev.state === state &&
      prev.currentItem === item &&
      prev.currentItemSource === source &&
      prev.error === error
    ) {
      return prev;
    }

    ref.current = {
      state,
      isPlaying: state === 'playing',
      isPaused: state === 'paused',
      isLoaded:
        state === 'ready' ||
        state === 'playing' ||
        state === 'paused' ||
        state === 'buffering',
      isBuffering: state === 'buffering',
      isLive: store.mediaPosition.isLive,
      currentItem: item,
      currentItemSource: source,
      error,
    };
    return ref.current;
  }, []);

  return useSyncExternalStore(subscribePlayback, getSnapshot);
}
