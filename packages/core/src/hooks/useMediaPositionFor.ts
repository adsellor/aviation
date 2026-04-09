import { useSyncExternalStore, useRef } from 'react';
import { store } from '../store';
import type { MediaPosition } from '../specs/types.nitro';
import type { PlaybackItemRef } from './usePlaybackFor';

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

function subscribePosition(cb: () => void): () => void {
  const unsubs = [
    store.subscribePosition(cb),
    store.subscribeCurrentItem(cb),
  ];
  return () => unsubs.forEach((u) => u());
}

/**
 * Scoped variant of {@link useMediaPosition} that returns idle (zeroed)
 * position when the given item is not the engine's currently active
 * content.
 *
 * Solves the "singleton engine, no content ownership" problem for
 * positions: when both an audio player and a video player subscribe
 * to the same engine, the global `useMediaPosition` would update the
 * audio's progress bar with the video's playhead. This hook gates
 * position reads on URI ownership.
 *
 * @param item - The media item to scope to. Accepts a `MediaItem`
 *   HybridObject, a `MediaItemConfig`, or any object with a `uri`
 *   field. Pass `undefined` to get idle position.
 *
 * @example
 * ```tsx
 * function AudioProgressBar({ track }: { track: MediaItemConfig }) {
 *   const { progress, currentMs, durationMs } = useMediaPositionFor(track);
 *   // Stays at 0 when video is playing; reflects audio progress
 *   // only when this track is the active one.
 *   return <Slider value={progress} />;
 * }
 * ```
 *
 * @remarks
 * Ownership matches when the passed item shares either JS reference
 * identity OR `uri` with `store.currentItem` — same logic as
 * {@link usePlaybackFor}.
 */
export function useMediaPositionFor(
  item: PlaybackItemRef | undefined
): MediaPosition {
  const ref = useRef<MediaPosition>(IDLE_POSITION);

  const getSnapshot = () => {
    const currentItem = store.currentItem;
    const itemUri = item !== undefined ? (item as { uri?: string }).uri : undefined;
    const isOwner =
      item !== undefined &&
      currentItem !== undefined &&
      (currentItem === (item as unknown as typeof currentItem) ||
        (itemUri !== undefined && currentItem.uri === itemUri));

    if (!isOwner) {
      // Not the active item — return stable zeroed position.
      if (ref.current === IDLE_POSITION) return ref.current;
      ref.current = IDLE_POSITION;
      return ref.current;
    }

    const pos = store.mediaPosition;
    const prev = ref.current;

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
  };

  return useSyncExternalStore(subscribePosition, getSnapshot);
}
