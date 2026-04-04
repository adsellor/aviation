import { useSyncExternalStore, useRef, useCallback } from 'react';
import { Aviation } from '../Aviation';
import { store } from '../store';
import type { MediaItem } from '../specs/MediaItem.nitro';
import type { RepeatMode } from '../specs/types.nitro';

/**
 * Snapshot of the queue state from the singleton PlaybackEngine.
 */
export interface QueueStateInfo {
  /** Ordered list of items in the queue. */
  items: MediaItem[];
  /** Index of the currently playing item in the queue (-1 if none). */
  currentIndex: number;
  /** Total number of items in the queue. */
  count: number;
  /** Current repeat mode. */
  repeatMode: RepeatMode;
  /** Whether shuffle is enabled. */
  shuffleEnabled: boolean;
}

const IDLE_QUEUE: QueueStateInfo = {
  items: [],
  currentIndex: -1,
  count: 0,
  repeatMode: 'off',
  shuffleEnabled: false,
};

// Stable subscribe function — must NOT be recreated on every render.
function subscribeQueue(cb: () => void): () => void {
  const unsubs = [
    store.subscribeQueue(cb),
    store.subscribeCurrentItem(cb),
    store.subscribeCastState(cb),
  ];
  return () => unsubs.forEach((u) => u());
}

/**
 * React hook that subscribes to queue state changes from the
 * singleton PlaybackEngine.
 *
 * Re-renders when the queue index, items, or configuration changes.
 * Uses `useSyncExternalStore` for tear-free reads.
 *
 * Requires `Aviation.setup()` to have been called.
 *
 * @example
 * ```tsx
 * function QueueDisplay() {
 *   const { items, currentIndex, repeatMode } = useQueueState();
 *   return (
 *     <FlatList
 *       data={items}
 *       renderItem={({ item, index }) => (
 *         <Text style={index === currentIndex ? styles.active : undefined}>
 *           {item.title}
 *         </Text>
 *       )}
 *     />
 *   );
 * }
 * ```
 */
export function useQueueState(): QueueStateInfo {
  const ref = useRef<QueueStateInfo>(IDLE_QUEUE);

  const getSnapshot = useCallback(() => {
    if (!Aviation.isSetup) return IDLE_QUEUE;

    const engine = Aviation.getEngine();
    // During cast sessions, the store's queueIndex is updated by
    // onQueueItemChanged (receiver auto-advance), while the native
    // engine's queueIndex remains stale. Read from store when casting.
    const castActive = Aviation.getCastController() !== undefined;
    const currentIndex = castActive ? store.queueIndex : engine.queueIndex;
    const count = engine.queueCount;
    const repeatMode = engine.repeatMode;
    const shuffleEnabled = engine.shuffleEnabled;
    const prev = ref.current;

    // Compare scalar fields only — avoid calling engine.queueItems
    // (which returns a new array from native every time) unless
    // count actually changed.
    if (
      prev.currentIndex === currentIndex &&
      prev.count === count &&
      prev.repeatMode === repeatMode &&
      prev.shuffleEnabled === shuffleEnabled
    ) {
      return prev;
    }

    ref.current = {
      items: engine.queueItems,
      currentIndex,
      count,
      repeatMode,
      shuffleEnabled,
    };
    return ref.current;
  }, []);

  return useSyncExternalStore(subscribeQueue, getSnapshot);
}
