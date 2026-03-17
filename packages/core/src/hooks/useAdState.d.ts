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
export declare function useAdState(): AdStateInfo;
//# sourceMappingURL=useAdState.d.ts.map