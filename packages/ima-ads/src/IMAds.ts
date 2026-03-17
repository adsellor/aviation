import { NitroModules } from 'react-native-nitro-modules';
import { Aviation } from '@react-native-aviation/core';
import type { AdsConfig, AdsController } from '@react-native-aviation/core';
import type { IMAdsControllerFactory } from './specs/IMAdsControllerFactory.nitro';

/**
 * enableIMAds — Initialize and register the Google IMA ads controller.
 *
 * This is the main entry point for the IMA ads plugin. Call it after
 * Aviation.setup() to enable ad support.
 *
 * Usage:
 * ```typescript
 * import { Aviation } from '@react-native-aviation/core';
 * import { enableIMAds } from '@react-native-aviation/ima-ads';
 *
 * await Aviation.setup();
 * enableIMAds({
 *   adTagUrl: 'https://pubads.g.doubleclick.net/gampad/ads?...',
 *   cuePoints: [
 *     { timeMs: 0, adTagUrl: 'https://...' },      // pre-roll
 *     { timeMs: 30000, adTagUrl: 'https://...' },   // mid-roll at 30s
 *     { timeMs: -1, adTagUrl: 'https://...' },      // post-roll
 *   ],
 * });
 * ```
 *
 * @param config - Ads configuration (ad tag URL, cue points, etc.)
 * @returns The created AdsController instance for advanced use
 */
export function enableIMAds(config: AdsConfig): AdsController {
  // Create the native IMA ads controller via the factory.
  // The factory returns IMAdsController (local Nitro marker type).
  // The native implementation conforms to the full AdsControllerSpec,
  // so the cast to AdsController is safe.
  const factory = NitroModules.createHybridObject<IMAdsControllerFactory>(
    'IMAdsControllerFactory'
  );
  const controller =
    factory.createIMAdsController() as unknown as AdsController;

  // Apply configuration
  controller.configure(config);

  // Register on the Aviation singleton — this wires up event callbacks
  // and makes useAdState() reactive
  Aviation.setAdsController(controller);

  return controller;
}

/**
 * disableIMAds — Release the IMA ads controller and clean up resources.
 *
 * Call this when you want to completely remove ads support (e.g., user
 * purchased ad-free, or on screen unmount).
 */
export function disableIMAds(): void {
  const controller = Aviation.getAdsController();
  if (controller) {
    controller.release();
    // Setting a released controller effectively removes it
    // The Aviation singleton will handle the null state
  }
}
