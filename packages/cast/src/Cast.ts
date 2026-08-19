import { NitroModules } from 'react-native-nitro-modules';
import { devWarn } from '@react-native-aviation/core';
import type {
  AviationPlayer,
  PlaybackOutputHandle,
} from '@react-native-aviation/core';
import type {
  CastControllerFactory,
  CastConfig,
  CastController,
} from './specs/CastControllerFactory.nitro';

type CastPlayer = Pick<AviationPlayer, 'registerOutput' | 'engine'>;

/**
 * Receiver behaviour that used to live in core.
 *
 * Core now knows only that some output can take playback over; everything
 * here — how content is transferred, that receiver item IDs are 1-based, when
 * to hand playback back — is Cast's own business.
 */
interface CastBinding {
  controller: CastController;
  dispose(): void;
}

const bindings = new WeakMap<object, CastBinding>();

/** Receiver item IDs are 1-based and contiguous, so local index is `id - 1`. */
function wireSession(
  engine: AviationPlayer['engine'],
  controller: CastController,
  handle: PlaybackOutputHandle
): void {
  let itemIdToIndex = new Map<number, number>();

  controller.onSessionStarted(() => {
    handle.claim({ name: controller.deviceName, type: 'chromecast' });

    if (!engine.currentItem) return;

    // A single loaded item is just a queue of one — transfer both the same way.
    const positionMs = engine.mediaPosition.currentMs;
    const isQueue = engine.queueCount > 1;
    const sourceItems = isQueue ? engine.queueItems : [engine.currentItem];
    const castItems = sourceItems.map((item) => ({
      uri: item.uri,
      title: item.title ?? undefined,
      imageUrl: item.artworkUri ?? undefined,
      contentType: item.mimeType ?? undefined,
    }));
    const startIndex = isQueue ? engine.queueIndex : 0;

    engine.pause().catch(() => {});
    controller
      .loadQueue(castItems, startIndex, positionMs)
      .then(() => {
        itemIdToIndex = new Map(castItems.map((_, i) => [i + 1, i]));
      })
      .catch(() => {
        devWarn('cast', 'content transfer to the receiver failed');
      });
  });

  const resumeLocal = () => {
    // Read before releasing: the receiver's position is where local playback
    // should pick up.
    const castPositionMs = controller.currentPositionMs;
    itemIdToIndex = new Map();
    handle.release();

    if (!engine.currentItem) return;
    engine.play().catch(() => {});
    // Below a second, seeking back is more disruptive than just resuming.
    if (castPositionMs > 1000) {
      engine.seekTo(castPositionMs).catch(() => {});
    }
  };

  controller.onSessionEnded(resumeLocal);
  controller.onDisconnected(resumeLocal);

  // Receivers advance their own queue; the player's position has to follow.
  controller.onQueueItemChanged((itemId: number) => {
    const localIndex = itemIdToIndex.get(itemId);
    if (localIndex !== undefined) handle.publishQueueIndex(localIndex);
  });
}

function teardownController(controller: CastController): void {
  // Every step is best-effort: teardown must not throw past a failed one.
  try {
    controller.unbindFromEngine();
  } catch {
    /* empty */
  }
  try {
    controller.stopDiscovery();
  } catch {
    /* empty */
  }
  try {
    controller.disconnect();
  } catch {
    /* empty */
  }
  try {
    controller.release();
  } catch {
    /* empty */
  }
}

/**
 * Initialize and register Google Cast support for a specific player.
 */
export function enableCast(
  player: CastPlayer,
  config: CastConfig
): CastController {
  disableCast(player);

  const factory = NitroModules.createHybridObject<CastControllerFactory>(
    'CastControllerFactory'
  );
  const controller = factory.createCastController(config);
  const handle = player.registerOutput('cast');

  try {
    controller.startDiscovery();
    // Native binding is what lets the engine redirect decoder commands to the
    // receiver, so transport that never reaches JS — notification, lock screen —
    // still lands on the right output.
    controller.bindToEngine(player.engine.engineId);
    wireSession(player.engine, controller, handle);

    bindings.set(player, {
      controller,
      dispose: () => {
        teardownController(controller);
        handle.dispose();
      },
    });
    return controller;
  } catch (error) {
    handle.dispose();
    teardownController(controller);
    throw error;
  }
}

export function disableCast(player: CastPlayer): void {
  const binding = bindings.get(player);
  if (!binding) return;
  bindings.delete(player);
  binding.dispose();
}

export function getCastController(
  player: CastPlayer
): CastController | undefined {
  return bindings.get(player)?.controller;
}
