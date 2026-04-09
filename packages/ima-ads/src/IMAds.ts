import { NitroModules } from 'react-native-nitro-modules';
import { Aviation } from '@react-native-aviation/core';
import type { AdsConfig, AdsController } from '@react-native-aviation/core';
import type { IMAdsControllerFactory } from './specs/IMAdsControllerFactory.nitro';

function devWarn(tag: string, message: string, data?: Record<string, unknown>): void {
  if (__DEV__) {
    console.warn(`[Aviation:${tag}] ${message}`, data ?? '');
  }
}

/** Initialize and register the Google IMA ads controller. Call after `Aviation.setup()`. */
export function enableIMAds(config: AdsConfig): AdsController {
  const factory = NitroModules.createHybridObject<IMAdsControllerFactory>(
    'IMAdsControllerFactory'
  );
  const controller =
    factory.createIMAdsController() as unknown as AdsController;

  controller.configure(config);

  const hasTag = !!config.adTagUrl;
  const hasCuePoints = Array.isArray(config.cuePoints) && config.cuePoints.length > 0;
  if (!hasTag && !hasCuePoints) {
    devWarn('ads', 'enableIMAds() called with no adTagUrl and no cuePoints.', {
      hint: 'Call controller.setAdTagUrl() or controller.addCuePoint() before requesting an ad, or no ads will play.',
    });
  }

  Aviation.setAdsController(controller);

  return controller;
}

/** Release the IMA ads controller and clean up native resources. */
export function disableIMAds(): void {
  const controller = Aviation.getAdsController();
  if (controller) {
    controller.release();
  }
}
