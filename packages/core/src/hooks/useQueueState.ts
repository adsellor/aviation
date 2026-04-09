import { useSyncExternalStore, useRef } from 'react';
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

  const getSnapshot = () => {
    const engine = Aviation.tryGetEngine();
    if (!engine) return IDLE_QUEUE;

    // Read currentIndex from the store, not from engine.queueIndex.
    //
    // The store is updated by the wired onCurrentItemChange callback
    // and the cast queue-item-changed handler, so it's the same source
    // of truth our subscription listens to. Using engine.queueIndex
    // here would be reading a different signal (the native sync
    // getter) than the one driving re-renders, so when the callback
    // chain has any hiccup the hook stays at its initial cached value
    // even though a fresh engine.queueIndex read would have the
    // correct number.
    const currentIndex = store.queueIndex;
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
  };

  return useSyncExternalStore(subscribeQueue, getSnapshot);
}
