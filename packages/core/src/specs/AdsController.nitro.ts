import type { HybridObject } from 'react-native-nitro-modules';
import type { AdsConfig, AdBreakInfo, AdInfo } from './types.nitro';

/**
 * AdsController — Abstract ads controller interface.
 *
 * This is the generic contract that any ads adapter (Google IMA, FreeWheel,
 * Amazon TAM, etc.) must implement. It is defined in the core library so
 * that:
 *   - The Aviation singleton can hold an AdsController reference
 *   - The useAdState hook can subscribe to ad events
 *   - App code can interact with ads without knowing the specific SDK
 *
 * Implementations live in separate packages (e.g., @aviation/ima-ads).
 *
 * Architecture:
 *   The AdsController operates as a sidecar to the PlaybackCoordinator.
 *   When an ad break triggers, it pauses content via the coordinator,
 *   manages ad playback independently, then resumes content when done.
 *   No state machine changes are required.
 */
export interface AdsController
  extends HybridObject<{ ios: 'swift'; android: 'kotlin' }> {
  // ─── Configuration ──────────────────────────────────────────────

  /** Apply ads configuration. Must be called before first loadAndPlay. */
  configure(config: AdsConfig): void;

  /** Set or update the VAST/VMAP ad tag URL. */
  setAdTagUrl(url: string): void;

  // ─── Programmatic Cue Points ────────────────────────────────────

  /** Add a mid-roll cue point at the given content position. */
  addCuePoint(timeMs: number, adTagUrl: string): void;

  /** Remove a previously added cue point. */
  removeCuePoint(timeMs: number): void;

  /** Remove all programmatic cue points. */
  clearCuePoints(): void;

  // ─── Manual Control ─────────────────────────────────────────────

  /**
   * Manually request an ad from the given tag URL.
   * Returns a promise that resolves when the ad break completes or fails.
   */
  requestAd(adTagUrl: string): Promise<void>;

  /** Skip the currently playing ad (if skippable). */
  skipAd(): void;

  /** Pause the currently playing ad. */
  pauseAd(): void;

  /** Resume a paused ad. */
  resumeAd(): void;

  // ─── State Queries ──────────────────────────────────────────────

  /** Whether an ad is currently playing. */
  readonly isPlayingAd: boolean;

  /** Info about the current ad break, or undefined if not in a break. */
  readonly currentAdBreakInfo: AdBreakInfo | undefined;

  /** Info about the current individual ad, or undefined if no ad playing. */
  readonly currentAdInfo: AdInfo | undefined;

  // ─── Events ─────────────────────────────────────────────────────

  /** An ad break has started. */
  onAdBreakStarted(callback: (info: AdBreakInfo) => void): void;

  /** An ad break has ended. */
  onAdBreakEnded(callback: (info: AdBreakInfo) => void): void;

  /** A single ad within a break has started playing. */
  onAdStarted(callback: (info: AdInfo) => void): void;

  /** A single ad within a break has finished playing. */
  onAdCompleted(callback: (info: AdInfo) => void): void;

  /** Ad playback progress update. */
  onAdProgress(callback: (info: AdInfo) => void): void;

  /** User skipped an ad. */
  onAdSkipped(callback: (info: AdInfo) => void): void;

  /** User tapped/clicked on an ad. */
  onAdTapped(callback: (info: AdInfo) => void): void;

  /** An ad error occurred. */
  onAdError(callback: (error: string) => void): void;

  /** All ad breaks have completed for the current content session. */
  onAllAdsCompleted(callback: () => void): void;

  // ─── Lifecycle ──────────────────────────────────────────────────

  /** Release all ad resources. */
  release(): void;
}
