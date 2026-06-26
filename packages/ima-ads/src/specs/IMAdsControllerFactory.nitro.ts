import type { HybridObject } from 'react-native-nitro-modules';

// ─── Local type re-declarations for Nitrogen ────────────────────────
//
// Nitrogen can't resolve cross-package imports. We re-declare all types
// that the IMAdsController spec needs. These are structurally identical
// to their counterparts in react-native-aviation/specs/types.nitro.ts
// and react-native-aviation/specs/AdsController.nitro.ts.

/** Ad break descriptor — pre-roll, mid-roll, or post-roll. */
export interface AdBreakInfo {
  breakIndex: number;
  breakTimeMs: number;
  totalAdsInBreak: number;
}

/** Individual ad descriptor within a break. */
export interface AdInfo {
  adId: string;
  title: string;
  durationMs: number;
  currentMs: number;
  adIndexInBreak: number;
  totalAdsInBreak: number;
  isSkippable: boolean;
  skipOffsetMs: number;
}

/** Programmatic ad insertion point. */
export interface CuePoint {
  timeMs: number;
  adTagUrl: string;
}

/** Ads configuration. */
export interface AdsConfig {
  adTagUrl?: string;
  enablePreroll?: boolean;
  enablePostroll?: boolean;
  cuePoints?: CuePoint[];
  language?: string;
  maxRedirects?: number;
}

// ─── IMAdsController — Full spec (duplicated from core AdsController) ─

/**
 * IMAdsController — The IMA-specific ads controller.
 *
 * This duplicates the full AdsController interface from the core library
 * so that Nitrogen can generate the complete C++ bridge with all JSI
 * methods. The native implementations conform to this spec.
 *
 * At the TS level, `enableIMAds()` casts this to the core `AdsController`
 * type for registration on an AviationPlayer.
 */
export interface IMAdsController
  extends HybridObject<{ ios: 'swift'; android: 'kotlin' }> {
  // Engine binding
  bindToEngine(engineId: string): void;

  // Configuration
  configure(config: AdsConfig): void;
  setAdTagUrl(url: string): void;

  // Cue Points
  addCuePoint(timeMs: number, adTagUrl: string): void;
  removeCuePoint(timeMs: number): void;
  clearCuePoints(): void;

  // Manual Control
  requestAd(adTagUrl: string): Promise<void>;
  skipAd(): void;
  pauseAd(): void;
  resumeAd(): void;

  // State
  readonly isPlayingAd: boolean;
  readonly currentAdBreakInfo: AdBreakInfo | undefined;
  readonly currentAdInfo: AdInfo | undefined;

  // Events
  onAdBreakStarted(callback: (info: AdBreakInfo) => void): void;
  onAdBreakEnded(callback: (info: AdBreakInfo) => void): void;
  onAdStarted(callback: (info: AdInfo) => void): void;
  onAdCompleted(callback: (info: AdInfo) => void): void;
  onAdProgress(callback: (info: AdInfo) => void): void;
  onAdSkipped(callback: (info: AdInfo) => void): void;
  onAdTapped(callback: (info: AdInfo) => void): void;
  onAdError(callback: (error: string) => void): void;
  onAllAdsCompleted(callback: () => void): void;

  // Lifecycle
  release(): void;
}

// ─── Factory ────────────────────────────────────────────────────────

/**
 * IMAdsControllerFactory — Nitro factory for creating IMA ads controllers.
 *
 * Registered in nitro.json autolinking. Called from enableIMAds() to create
 * the platform-specific IMA ads controller HybridObject.
 */
export interface IMAdsControllerFactory
  extends HybridObject<{ ios: 'swift'; android: 'kotlin' }> {
  createIMAdsController(): IMAdsController;
}
