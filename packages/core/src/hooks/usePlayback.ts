import { useSyncExternalStore, useRef } from 'react';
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
//
// We subscribe to position too because `getSnapshot` derives `isLive` from
// `store.mediaPosition.isLive`. Without the position subscription, an
// on-demand → live transition wouldn't trigger a re-evaluation until the
// next state/item/error change.
function subscribePlayback(cb: () => void): () => void {
  const unsubs = [
    store.subscribeState(cb),
    store.subscribeCurrentItem(cb),
    store.subscribeError(cb),
    store.subscribePosition(cb),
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
 *
 * ---
 *
 * ### ⚠️ Context provider anti-pattern
 *
 * Avoid calling `usePlayback()` inside a context provider that feeds a large
 * component tree (e.g. a top-level `AppContext`). Because Aviation uses a
 * singleton engine, **all** state changes — including those from unrelated
 * media (e.g. video starting while audio is idle) — will trigger this hook.
 * If the hook causes a new context value to be created, every consumer of
 * that context will re-render.
 *
 * **Anti-pattern:**
 * ```tsx
 * // ❌ AppContext re-renders the entire app on every engine state change
 * function AppProvider({ children }) {
 *   const playback = usePlayback(); // subscribed to ALL engine state
 *   return <AppContext.Provider value={{ ...other, playback }}>
 *     {children}
 *   </AppContext.Provider>;
 * }
 * ```
 *
 * **Recommended patterns:**
 *
 * 1. **Scope subscriptions close to where they're used.** Place `usePlayback()`
 *    in the component that renders the player controls, not in a parent that
 *    wraps unrelated screens.
 *
 * 2. **Use `usePlaybackFor(item)` when you have both audio and video.**
 *    It only re-renders when *your* item is the active one, preventing
 *    cross-contamination between audio and video state.
 *
 * 3. **Guard reducer state updates with reference equality.** If you must
 *    sync Aviation state into a reducer, compare fields before spreading:
 *    ```ts
 *    // Return same reference if nothing changed → no re-render cascade
 *    function applyIfChanged(state, updates) {
 *      for (const key of Object.keys(updates)) {
 *        if (state[key] !== updates[key]) return { ...state, ...updates };
 *      }
 *      return state;
 *    }
 *    ```
 *
 * 4. **Guard on `currentItem` identity** before syncing into shared state:
 *    ```ts
 *    const { state, currentItem } = usePlayback();
 *    useEffect(() => {
 *      if (currentItem === myAudioItem) dispatch({ type: 'SYNC', state });
 *    }, [state, currentItem]);
 *    ```
 */
export function usePlayback(): PlaybackInfo {
  const ref = useRef<PlaybackInfo>(IDLE_INFO);

  const getSnapshot = () => {
    const state = store.playbackState;
    const item = store.currentItem;
    const source = store.currentItemSource;
    const error = store.error;
    const isLive = store.mediaPosition.isLive;
    const prev = ref.current;

    if (
      prev.state === state &&
      prev.currentItem === item &&
      prev.currentItemSource === source &&
      prev.error === error &&
      prev.isLive === isLive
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
      isLive,
      currentItem: item,
      currentItemSource: source,
      error,
    };
    return ref.current;
  };

  return useSyncExternalStore(subscribePlayback, getSnapshot);
}
