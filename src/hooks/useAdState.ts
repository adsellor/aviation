import { useSyncExternalStore, useRef, useCallback } from 'react';
import { Aviation } from '../Aviation';
import type { AdBreakInfo, AdInfo } from '../specs/types.nitro';

/**
 * Snapshot of the current ad playback state.
 */
export interface AdStateInfo {
  /** Whether an ad is currently playing. */
  isPlayingAd: boolean;
  /** Info about the current ad break, or undefined if not in a break. */
  currentAdBreak: AdBreakInfo | undefined;
  /** Info about the current individual ad, or undefined. */
  currentAd: AdInfo | undefined;
}

const IDLE_AD_STATE: AdStateInfo = {
  isPlayingAd: false,
  currentAdBreak: undefined,
  currentAd: undefined,
};

// Stable subscribe function
function subscribeAdState(cb: () => void): () => void {
  return Aviation.subscribeAdState(cb);
}

/**
 * React hook that subscribes to the ads controller's state.
 *
 * Uses `useSyncExternalStore` for tear-free reads. Re-renders only when
 * ad state actually changes.
 *
 * Returns idle state if no ads controller is registered.
 *
 * @example
 * ```tsx
 * function AdOverlay() {
 *   const { isPlayingAd, currentAd } = useAdState();
 *   if (!isPlayingAd || !currentAd) return null;
 *   return <Text>Ad {currentAd.adIndexInBreak + 1}/{currentAd.totalAdsInBreak}</Text>;
 * }
 * ```
 */
export function useAdState(): AdStateInfo {
  const ref = useRef<AdStateInfo>(IDLE_AD_STATE);

  const getSnapshot = useCallback(() => {
    const isPlayingAd = Aviation.isPlayingAd;
    const currentAdBreak = Aviation.currentAdBreak;
    const currentAd = Aviation.currentAd;
    const prev = ref.current;

    if (
      prev.isPlayingAd === isPlayingAd &&
      prev.currentAdBreak === currentAdBreak &&
      prev.currentAd === currentAd
    ) {
      return prev;
    }

    ref.current = {
      isPlayingAd,
      currentAdBreak,
      currentAd,
    };
    return ref.current;
  }, []);

  return useSyncExternalStore(subscribeAdState, getSnapshot);
}
