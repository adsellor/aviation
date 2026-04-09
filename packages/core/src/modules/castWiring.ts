/**
 * Cast controller wiring module.
 *
 * Owns the CastControllerLike interface, cast state tracking variables,
 * and all cast/AirPlay session wiring logic. Aviation.ts delegates
 * setCastController/getCastController and AirPlay route detection here.
 */
import { store } from '../store';
import { log } from '../logger';
import type {
  CastState,
  CastDevice,
} from '../specs/types.nitro';
import type { PlaybackEngine } from '../specs/PlaybackEngine.nitro';
import type { AudioSession } from '../specs/AudioSession.nitro';

// ─── Public interface ───────────────────────────────────────────────

/** Minimal CastController interface for Aviation wiring. */
export interface CastControllerLike {
  readonly isConnected: boolean;
  readonly deviceName: string;
  /** Last known playback position on Cast device in milliseconds. */
  readonly currentPositionMs: number;
  /** Load media on the connected Cast device. */
  loadMedia(
    uri: string,
    title?: string,
    imageUrl?: string,
    contentType?: string
  ): Promise<void>;
  /** Load a queue of items on the Cast receiver. */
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
  /** Seek to position in ms on Cast device. */
  seekTo(positionMs: number): void;
  onSessionStarted(callback: () => void): void;
  onSessionEnded(callback: () => void): void;
  onDisconnected(callback: () => void): void;
  /** Called when the currently playing queue item changes on the cast receiver. */
  onQueueItemChanged(callback: (itemId: number) => void): void;
  release(): void;
}

// ─── Internal state ─────────────────────────────────────────────────

let _castController: CastControllerLike | null = null;
let _castState: CastState = 'disconnected';
let _castDevice: CastDevice | undefined;

/** Maps cast queue item IDs to local queue indices. Built during loadQueue. */
let _castItemIdToIndex = new Map<number, number>();

// ─── Setup wiring ───────────────────────────────────────────────────

/**
 * Wire audio route changes for AirPlay detection. Called during setup().
 *
 * The callback receives (reason, previousRoute) -- the second arg is the
 * port name of the PREVIOUS route, not the new one. We use the reason
 * and previous route to infer state transitions.
 */
export function wireAirPlayDetection(session: AudioSession): void {
  session.onRouteChange((reason, previousRoute) => {
    const wasAirPlay = _castState === 'connected';
    const prevWasAirPlay = previousRoute.toLowerCase().includes('airplay');

    if (reason === 'newDeviceAvailable' && !prevWasAirPlay) {
      _castState = 'connected';
      _castDevice = { name: previousRoute, type: 'airplay' };
    } else if (reason === 'oldDeviceUnavailable' && prevWasAirPlay) {
      _castState = 'disconnected';
      _castDevice = undefined;
    }

    if (wasAirPlay !== (_castState === 'connected')) {
      store.setCastState({
        state: _castState,
        device: _castDevice,
        isConnected: _castState === 'connected',
      });
    }
  });
}

// ─── Public API (delegated from Aviation) ───────────────────────────

/**
 * Register a Cast controller and wire session callbacks.
 * Handles media/queue transfer on session start and resume on session end.
 */
export function setCastController(
  controller: CastControllerLike,
  engine: PlaybackEngine | null
): void {
  _castController = controller;

  // Wire session callbacks to update store cast state
  controller.onSessionStarted(() => {
    log.info('cast', 'session started', { device: controller.deviceName });
    _castState = 'connected';
    _castDevice = { name: controller.deviceName, type: 'chromecast' };
    store.setCastState({
      state: _castState,
      device: _castDevice,
      isConnected: true,
    });

    if (engine) {
      const positionMs = engine.mediaPosition.currentMs;

      // XFER-01: Transfer multi-item queue to cast using loadQueue
      if (engine.currentItem && engine.queueCount > 1) {
        const items = engine.queueItems;
        const castItems = items.map((item) => ({
          uri: item.uri,
          title: item.title ?? undefined,
          imageUrl: item.artworkUri ?? undefined,
          contentType: item.mimeType ?? undefined,
        }));
        const currentIndex = engine.queueIndex;
        engine.pause().catch(() => {});
        controller
          .loadQueue(castItems, currentIndex, positionMs)
          .then(() => {
            log.debug('cast', 'queue transferred to cast', {
              itemCount: castItems.length,
              startIndex: currentIndex,
            });
            // Cast receiver assigns item IDs starting from 1, incrementing sequentially.
            _castItemIdToIndex.clear();
            castItems.forEach((_, i) => {
              _castItemIdToIndex.set(i + 1, i);
            });
          })
          .catch((e: unknown) => {
            log.warn('cast', 'queue transfer failed', { error: e });
          });
        return; // Skip single-item loadMedia path below
      }

      // XFER-01: Transfer single item to cast at current position.
      //
      // We route the single-item case through loadQueue (with a 1-element
      // list) rather than loadMedia + seekTo, because loadQueue accepts a
      // startPositionMs that the native side applies atomically inside the
      // MediaLoadRequestData. The loadMedia + seekTo split creates a race
      // where the receiver starts playing from 0:00 before the follow-up
      // seek lands — users see a "blip" back to the real position.
      if (engine.currentItem) {
        const item = engine.currentItem;
        const castItems = [
          {
            uri: item.uri,
            title: item.title ?? undefined,
            imageUrl: item.artworkUri ?? undefined,
            contentType: item.mimeType ?? undefined,
          },
        ];
        engine.pause().catch(() => {});
        controller
          .loadQueue(castItems, 0, positionMs)
          .then(() => {
            log.debug('cast', 'media transferred to cast', {
              uri: item.uri,
              startPositionMs: positionMs,
            });
            _castItemIdToIndex.clear();
            _castItemIdToIndex.set(1, 0);
          })
          .catch((e: unknown) => {
            log.warn('cast', 'media transfer failed', { error: e });
          });
      }
    }
  });

  controller.onSessionEnded(() => {
    // XFER-02: Read cast position before clearing state
    const castPositionMs = controller.currentPositionMs;
    log.info('cast', 'session ended', { resumePositionMs: castPositionMs });

    _castState = 'disconnected';
    _castDevice = undefined;
    _castItemIdToIndex.clear();
    store.setCastState({
      state: _castState,
      device: _castDevice,
      isConnected: false,
    });

    // XFER-02: Resume local playback from cast position
    if (engine && engine.currentItem) {
      engine.play().catch(() => {});
      if (castPositionMs > 1000) {
        engine.seekTo(castPositionMs).catch(() => {});
      }
    }
  });

  controller.onDisconnected(() => {
    // XFER-02: Read cast position before clearing state
    const castPositionMs = controller.currentPositionMs;
    log.info('cast', 'disconnected', { resumePositionMs: castPositionMs });

    _castState = 'disconnected';
    _castDevice = undefined;
    _castItemIdToIndex.clear();
    store.setCastState({
      state: _castState,
      device: _castDevice,
      isConnected: false,
    });

    // XFER-02: Resume local playback from cast position
    if (engine && engine.currentItem) {
      engine.play().catch(() => {});
      if (castPositionMs > 1000) {
        engine.seekTo(castPositionMs).catch(() => {});
      }
    }
  });

  // Wire receiver auto-advance: map cast item ID to local queue index
  controller.onQueueItemChanged((itemId: number) => {
    const localIndex = _castItemIdToIndex.get(itemId);
    log.debug('cast', 'receiver queue item changed', { itemId, localIndex });
    if (localIndex !== undefined && engine) {
      store.setCurrentItem(engine.currentItem, 'queue', localIndex);
    }
  });
}

/**
 * Get the registered Cast controller, or undefined if none.
 */
export function getCastController(): CastControllerLike | undefined {
  return _castController ?? undefined;
}

/**
 * Release the cast controller. Called during teardown().
 */
export function releaseCastController(): void {
  if (_castController) {
    try {
      _castController.release();
    } catch (e) {
      log.warn('teardown', 'cast release failed', { error: e });
    }
  }
  _castController = null;
}

/**
 * Reset all cast state. Called during teardown().
 */
export function resetCastState(): void {
  _castState = 'disconnected';
  _castDevice = undefined;
  _castItemIdToIndex.clear();
}
