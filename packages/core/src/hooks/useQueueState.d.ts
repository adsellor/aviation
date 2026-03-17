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
export declare function useQueueState(): QueueStateInfo;
//# sourceMappingURL=useQueueState.d.ts.map