import { NitroModules } from 'react-native-nitro-modules';
import type { AviationPlayer } from '@react-native-aviation/core';
import type {
  CastControllerFactory,
  CastConfig,
  CastController,
} from './specs/CastControllerFactory.nitro';

type CastPlayer = Pick<
  AviationPlayer,
  'setCastController' | 'clearCastController' | 'getCastController'
>;

function cleanupCastController(
  player: CastPlayer,
  controller: CastController,
  registeredWithPlayer: boolean
): void {
  try {
    controller.stopDiscovery();
  } catch {
    // Cleanup is best-effort.
  }

  try {
    controller.disconnect();
  } catch {
    // Cleanup is best-effort.
  }

  if (registeredWithPlayer) {
    player.clearCastController();
    return;
  }

  try {
    controller.release();
  } catch {
    // Native release should be best-effort during failed setup cleanup.
  }
}

/**
 * Initialize and register Google Cast support for a specific player.
 */
export function enableCast(
  player: CastPlayer,
  config: CastConfig
): CastController {
  if (player.getCastController()) {
    disableCast(player);
  }

  const factory = NitroModules.createHybridObject<CastControllerFactory>(
    'CastControllerFactory'
  );
  const controller = factory.createCastController(config);
  let registeredWithPlayer = false;

  try {
    controller.startDiscovery();
    player.setCastController(controller);
    registeredWithPlayer = true;
    return controller;
  } catch (error) {
    registeredWithPlayer = player.getCastController() === controller;
    cleanupCastController(player, controller, registeredWithPlayer);
    throw error;
  }
}

export function disableCast(player: CastPlayer): void {
  const controller = player.getCastController() as CastController | undefined;
  if (controller) {
    cleanupCastController(player, controller, true);
    return;
  }

  player.clearCastController();
}

export function getCastController(
  player: CastPlayer
): CastController | undefined {
  return player.getCastController() as CastController | undefined;
}
