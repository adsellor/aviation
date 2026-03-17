import { NitroModules } from 'react-native-nitro-modules';
import type {
  CastControllerFactory,
  CastConfig,
  CastController,
} from './specs/CastControllerFactory.nitro';

let _castController: CastController | null = null;

/**
 * enableCast — Initialize and register the Google Cast controller.
 *
 * This is the main entry point for the Cast plugin. Call it after
 * Aviation.setup() to enable Chromecast support.
 *
 * Usage:
 * ```typescript
 * import { Aviation } from '@react-native-aviation/core';
 * import { enableCast } from '@react-native-aviation/cast';
 *
 * await Aviation.setup();
 * enableCast({ appId: 'CC1AD845' }); // default media receiver
 * ```
 *
 * @param config - Cast configuration (app ID, optional namespace)
 * @returns The created CastController instance for advanced use
 */
export function enableCast(config: CastConfig): CastController {
  const factory = NitroModules.createHybridObject<CastControllerFactory>(
    'CastControllerFactory'
  );
  const controller = factory.createCastController(config);

  controller.startDiscovery();

  // Wire session callbacks to update Aviation's cast state
  controller.onSessionStarted(() => {
    // Aviation will detect route change via audio session on iOS
    // On Android, we update cast state directly via internal API
  });

  controller.onSessionEnded(() => {
    // Cast session ended — playback returns to local
  });

  _castController = controller;
  return controller;
}

/**
 * disableCast — Release the Cast controller and clean up resources.
 *
 * Call this when you want to completely remove Cast support (e.g., on
 * screen unmount or app cleanup).
 */
export function disableCast(): void {
  if (_castController) {
    _castController.stopDiscovery();
    _castController.disconnect();
    _castController.release();
    _castController = null;
  }
}

/**
 * getCastController — Get the current Cast controller, if initialized.
 *
 * Returns undefined if enableCast() hasn't been called.
 */
export function getCastController(): CastController | undefined {
  return _castController ?? undefined;
}
