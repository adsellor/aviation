import { NitroModules } from 'react-native-nitro-modules';
import { devWarn, AviationError } from '@react-native-aviation/core';
import type {
  AdsConfig,
  AdsController,
  AviationPlayer,
} from '@react-native-aviation/core';
import type {
  IMAdsController,
  IMAdsControllerFactory,
} from './specs/IMAdsControllerFactory.nitro';

type AdsPlayer = Pick<
  AviationPlayer,
  'engine' | 'setAdsController' | 'clearAdsController' | 'getAdsController'
>;

function cleanupAdsController(
  player: AdsPlayer,
  controller: AdsController,
  registeredWithPlayer: boolean
): void {
  if (registeredWithPlayer) {
    player.clearAdsController();
    return;
  }

  try {
    controller.release();
  } catch {
    // Native release is best-effort during failed setup cleanup.
  }
}

/** Initialize and register the Google IMA ads controller for a specific player. */
export function enableIMAds(
  player: AdsPlayer,
  config: AdsConfig
): AdsController {
  if (player.getAdsController()) {
    disableIMAds(player);
  }

  const factory = NitroModules.createHybridObject<IMAdsControllerFactory>(
    'IMAdsControllerFactory'
  );
  const controller = factory.createIMAdsController();
  const adsController = controller as unknown as AdsController;
  let registeredWithPlayer = false;

  try {
    controller.configure(config);
    bindControllerToPlayer(controller, player);

    const hasTag = !!config.adTagUrl;
    const hasCuePoints =
      Array.isArray(config.cuePoints) && config.cuePoints.length > 0;
    if (!hasTag && !hasCuePoints) {
      devWarn(
        'ads',
        'enableIMAds() called with no adTagUrl and no cuePoints.',
        {
          hint: 'Call controller.setAdTagUrl() or controller.addCuePoint() before requesting an ad, or no ads will play.',
        }
      );
    }

    player.setAdsController(adsController);
    registeredWithPlayer = true;

    return adsController;
  } catch (error) {
    registeredWithPlayer = player.getAdsController() === adsController;
    cleanupAdsController(player, adsController, registeredWithPlayer);
    throw error;
  }
}

/** Release the IMA ads controller and clean up native resources. */
export function disableIMAds(player: AdsPlayer): void {
  player.clearAdsController();
}

function bindControllerToPlayer(
  controller: IMAdsController,
  player: AdsPlayer
): void {
  const engineId = player.engine.engineId;
  if (!engineId) {
    throw new AviationError(
      'NOT_READY',
      'Cannot enable IMA ads before the player engine is ready.'
    );
  }
  controller.bindToEngine(engineId);
}
