/**
 * Player-scoped Cast and AirPlay wiring.
 */
import { noopLogger, type AviationLogger } from '../logger';
import type { AviationStore } from '../store';
import type { CastState, CastDevice } from '../specs/types.nitro';
import type { PlaybackEngine } from '../specs/PlaybackEngine.nitro';
import type { AudioSession } from '../specs/AudioSession.nitro';

type CallbackGuard = () => boolean;

export interface CastControllerLike {
  readonly isConnected: boolean;
  readonly deviceName: string;
  readonly currentPositionMs: number;
  loadMedia(
    uri: string,
    title?: string,
    imageUrl?: string,
    contentType?: string
  ): Promise<void>;
  loadQueue(
    items: Array<{
      uri: string;
      title?: string;
      imageUrl?: string;
      contentType?: string;
      durationMs?: number;
    }>,
    startIndex: number,
    startPositionMs: number
  ): Promise<void>;
  seekTo(positionMs: number): void;
  onSessionStarted(callback: () => void): void;
  onSessionEnded(callback: () => void): void;
  onDisconnected(callback: () => void): void;
  onQueueItemChanged(callback: (itemId: number) => void): void;
  release(): void;
}

interface CastWiring {
  wireAirPlayDetection(
    session: AudioSession,
    isCurrentEvent?: CallbackGuard
  ): void;
  setController(
    controller: CastControllerLike,
    engine: PlaybackEngine | null
  ): void;
  clearController(): void;
  getController(): CastControllerLike | undefined;
  releaseController(): void;
  resetState(): void;
}

export function createCastWiring(
  store: AviationStore,
  log: AviationLogger = noopLogger
): CastWiring {
  let castController: CastControllerLike | null = null;
  let castState: CastState = 'disconnected';
  let castDevice: CastDevice | undefined;
  let castControllerGeneration = 0;
  let castItemIdToIndex = new Map<number, number>();

  function nextGeneration(): number {
    castControllerGeneration++;
    return castControllerGeneration;
  }

  function isCurrent(
    controller: CastControllerLike,
    generation: number
  ): boolean {
    return (
      castController === controller && castControllerGeneration === generation
    );
  }

  function publishCastState(): void {
    store.setCastState({
      state: castState,
      device: castDevice,
      isConnected: castState === 'connected',
    });
  }

  function releaseController(): void {
    const controller = castController;
    nextGeneration();
    castController = null;

    if (controller) {
      try {
        controller.release();
      } catch (e) {
        log.warn('teardown', 'cast release failed', { error: e });
      }
    }
  }

  function resetState(): void {
    nextGeneration();
    castState = 'disconnected';
    castDevice = undefined;
    castItemIdToIndex.clear();
    publishCastState();
  }

  return {
    wireAirPlayDetection(
      session: AudioSession,
      isCurrentEvent: CallbackGuard = () => true
    ): void {
      session.onRouteChange((reason, previousRoute) => {
        if (!isCurrentEvent()) return;

        const wasAirPlay = castState === 'connected';
        const prevWasAirPlay = previousRoute.toLowerCase().includes('airplay');

        if (reason === 'newDeviceAvailable' && !prevWasAirPlay) {
          castState = 'connected';
          castDevice = { name: previousRoute, type: 'airplay' };
        } else if (reason === 'oldDeviceUnavailable' && prevWasAirPlay) {
          castState = 'disconnected';
          castDevice = undefined;
        }

        if (wasAirPlay !== (castState === 'connected')) {
          publishCastState();
        }
      });
    },

    setController(controller, engine): void {
      if (castController && castController !== controller) {
        releaseController();
      }
      castController = controller;
      const generation = nextGeneration();

      controller.onSessionStarted(() => {
        if (!isCurrent(controller, generation)) return;

        log.info('cast', 'session started', { device: controller.deviceName });
        castState = 'connected';
        castDevice = { name: controller.deviceName, type: 'chromecast' };
        publishCastState();

        if (!engine || !engine.currentItem) return;

        // A single loaded item is just a queue of one — transfer both the same
        // way. Cast receiver item IDs are 1-based and contiguous, so the local
        // index for receiver ID `n` is `n - 1`.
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
            if (!isCurrent(controller, generation)) return;

            log.debug('cast', 'content transferred to cast', {
              itemCount: castItems.length,
              startIndex,
              startPositionMs: positionMs,
            });
            castItemIdToIndex.clear();
            castItems.forEach((_, i) => castItemIdToIndex.set(i + 1, i));
          })
          .catch((e: unknown) => {
            if (!isCurrent(controller, generation)) return;

            log.warn('cast', 'content transfer failed', { error: e });
          });
      });

      const resumeLocal = (reason: 'session ended' | 'disconnected') => {
        if (!isCurrent(controller, generation)) return;

        const castPositionMs = controller.currentPositionMs;
        log.info('cast', reason, { resumePositionMs: castPositionMs });

        castState = 'disconnected';
        castDevice = undefined;
        castItemIdToIndex.clear();
        publishCastState();

        if (engine && engine.currentItem) {
          engine.play().catch(() => {});
          if (castPositionMs > 1000) {
            engine.seekTo(castPositionMs).catch(() => {});
          }
        }
      };

      controller.onSessionEnded(() => resumeLocal('session ended'));
      controller.onDisconnected(() => resumeLocal('disconnected'));

      controller.onQueueItemChanged((itemId: number) => {
        if (!isCurrent(controller, generation)) return;

        const localIndex = castItemIdToIndex.get(itemId);
        log.debug('cast', 'receiver queue item changed', {
          itemId,
          localIndex,
        });
        if (localIndex !== undefined && engine) {
          store.setCurrentItem(engine.currentItem, 'queue', localIndex);
        }
      });
    },

    clearController(): void {
      releaseController();
      resetState();
    },

    getController(): CastControllerLike | undefined {
      return castController ?? undefined;
    },

    releaseController,
    resetState,
  };
}
