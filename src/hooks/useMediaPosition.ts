import { useSyncExternalStore, useRef, useCallback } from 'react';
import { Aviation } from '../Aviation';
import type { MediaPosition } from '../specs/types.nitro';

const IDLE_POSITION: MediaPosition = {
  currentMs: 0,
  durationMs: 0,
  seekableStartMs: 0,
  seekableEndMs: 0,
  isLive: false,
  progress: 0,
  liveEdgeOffsetMs: 0,
  isAtLiveEdge: false,
};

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
export function useMediaPosition(): MediaPosition {
  const ref = useRef<MediaPosition>(IDLE_POSITION);

  const getSnapshot = useCallback(() => {
    const pos = Aviation.mediaPosition;
    const prev = ref.current;

    // MediaPosition is a struct from native — always a new object.
    // Compare key fields to avoid unnecessary re-renders.
    if (
      prev.currentMs === pos.currentMs &&
      prev.durationMs === pos.durationMs &&
      prev.seekableStartMs === pos.seekableStartMs &&
      prev.seekableEndMs === pos.seekableEndMs &&
      prev.isLive === pos.isLive &&
      prev.isAtLiveEdge === pos.isAtLiveEdge
    ) {
      return prev;
    }

    ref.current = pos;
    return ref.current;
  }, []);

  return useSyncExternalStore(Aviation.subscribePosition, getSnapshot);
}
