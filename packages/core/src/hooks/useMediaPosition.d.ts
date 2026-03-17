import type { MediaPosition } from '../specs/types.nitro';
/**
 * React hook that subscribes to the singleton PlaybackEngine's
 * media position updates.
 *
 * Returns a `MediaPosition` struct with current position, duration,
 * seekable range, live edge info, and progress (0-1).
 *
 * Updates at the native time-observer frequency (~250ms for VOD,
 * ~1s for live). Uses `useSyncExternalStore` for tear-free reads.
 *
 * @example
 * ```tsx
 * function ProgressBar() {
 *   const { currentMs, durationMs, progress, isLive, isAtLiveEdge } = useMediaPosition();
 *   return <Slider value={progress} />;
 * }
 * ```
 */
export declare function useMediaPosition(): MediaPosition;
//# sourceMappingURL=useMediaPosition.d.ts.map