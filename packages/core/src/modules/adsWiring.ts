/**
 * Ads controller wiring module.
 *
 * Owns the ads controller reference and wires ad event callbacks
 * to the reactive store. Aviation.ts delegates setAdsController
 * and getAdsController here.
 */
import { store } from '../store';
import { log } from '../logger';
import type { AdsController } from '../specs/AdsController.nitro';

// ─── Internal state ─────────────────────────────────────────────────

let _adsController: AdsController | null = null;

// ─── Public API (delegated from Aviation) ───────────────────────────

/**
 * Register an ads controller (e.g., from @aviation/ima-ads).
 * Wires ad event callbacks to update store state.
 */
export function setAdsController(controller: AdsController): void {
  _adsController = controller;

  controller.onAdBreakStarted((info) => {
    log.debug('ads', 'ad break started', { breakIndex: info.breakIndex });
    store.setAdPlaying(info);
  });

  controller.onAdBreakEnded((_info) => {
    log.debug('ads', 'ad break ended');
    store.setAdBreakEnded();
  });

  controller.onAdStarted((info) => {
    log.debug('ads', 'ad started');
    store.setCurrentAd(info);
  });

  controller.onAdCompleted((_info) => {
    log.debug('ads', 'ad completed');
    store.setCurrentAd(undefined);
  });

  controller.onAdProgress((info) => {
    store.setCurrentAd(info);
  });

  controller.onAdSkipped((_info) => {
    store.setCurrentAd(undefined);
  });

  controller.onAllAdsCompleted(() => {
    store.clearAdState();
  });

  controller.onAdError((_adError) => {
    log.warn('ads', 'ad error');
    store.clearAdState();
  });
}

/**
 * Get the registered ads controller, or undefined if none.
 */
export function getAdsController(): AdsController | undefined {
  return _adsController ?? undefined;
}

/**
 * Release the ads controller. Called during teardown().
 */
export function releaseAdsController(): void {
  if (_adsController) {
    try {
      _adsController.release();
    } catch (e) {
      log.warn('teardown', 'ads release failed', { error: e });
    }
  }
}

/**
 * Reset ads controller reference. Called during teardown().
 */
export function resetAdsController(): void {
  _adsController = null;
}
