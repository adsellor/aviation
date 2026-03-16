import { useSyncExternalStore, useRef, useCallback } from 'react';
import { Aviation } from '../Aviation';
import type { PlaybackState, ItemSource } from '../specs/types.nitro';
import type { MediaItem } from '../specs/MediaItem.nitro';

/**
 * Snapshot of the current playback state, derived from the
 * singleton PlaybackEngine via Aviation.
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
  /** Last error message, if state is 'error'. */
  error: string | undefined;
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
    Aviation.subscribeState(cb),
    Aviation.subscribeCurrentItem(cb),
    Aviation.subscribeError(cb),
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
    const state = Aviation.playbackState;
    const item = Aviation.currentItem;
    const source = Aviation.currentItemSource;
    const error = Aviation.error;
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
      isLive: Aviation.mediaPosition.isLive,
      currentItem: item,
      currentItemSource: source,
      error,
    };
    return ref.current;
  }, []);

  return useSyncExternalStore(subscribePlayback, getSnapshot);
}
