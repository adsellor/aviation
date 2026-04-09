/**
 * Internal reactive store for the Aviation singleton.
 *
 * This module owns all snapshot state and subscription Sets that hooks
 * read from. It is NOT exported from the package's public barrel
 * (index.tsx) — only hooks import it.
 *
 * Why a separate module?
 * - Keeps the public `Aviation` object's autocomplete clean (no @internal noise)
 * - Hooks get a stable, focused import they can trust
 * - Aviation.ts stays focused on public API + wiring
 */
import { AviationError, mapNativeErrorCode } from './errors';
import { log } from './logger';
import type { MediaItem as MediaItemHybrid } from './specs/MediaItem.nitro';
import type {
  PlaybackState,
  MediaPosition,
  ItemSource,
  AdBreakInfo,
  AdInfo,
  PlaybackMetricEvent,
  CastState,
  CastDevice,
} from './specs/types.nitro';


/** Subscriber callback. */
type Listener = () => void;

export interface CastStateSnapshot {
  state: CastState;
  device: CastDevice | undefined;
  isConnected: boolean;
}


const IDLE_POSITION: MediaPosition = {
  currentMs: 0,
  durationMs: 0,
  seekableStartMs: 0,
  seekableEndMs: 0,
  isLive: false,
  progress: 0,
  liveEdgeOffsetMs: 0,
  isAtLiveEdge: false,
};

const IDLE_CAST: CastStateSnapshot = {
  state: 'disconnected',
  device: undefined,
  isConnected: false,
};

// Written by Aviation.ts wiring, read by hooks.

let _isReady = false;
let _playbackState: PlaybackState = 'idle';
let _mediaPosition: MediaPosition = { ...IDLE_POSITION };
let _currentItem: MediaItemHybrid | undefined;
let _currentItemSource: ItemSource = 'none';
let _error: AviationError | undefined;
let _queueIndex: number = -1;

let _isPlayingAd = false;
let _currentAdBreak: AdBreakInfo | undefined;
let _currentAd: AdInfo | undefined;

let _castStateSnapshot: CastStateSnapshot = { ...IDLE_CAST };

let _lastCacheEvent: { uri: string; hit: boolean; bytes: number } | undefined;
let _lastPlaybackMetric: PlaybackMetricEvent | undefined;


const _stateListeners = new Set<Listener>();
const _positionListeners = new Set<Listener>();
const _currentItemListeners = new Set<Listener>();
const _errorListeners = new Set<Listener>();
const _queueListeners = new Set<Listener>();
const _adStateListeners = new Set<Listener>();
const _cacheEventListeners = new Set<Listener>();
const _playbackMetricListeners = new Set<Listener>();
const _castStateListeners = new Set<Listener>();
const _readyListeners = new Set<Listener>();


/**
 * Deferred notifier for mutation paths (setPlaybackState, setMediaPosition, etc.)
 *
 * Schedules listener callbacks via queueMicrotask so they always fire after
 * the current JS task — including after React finishes the render that
 * registered new useSyncExternalStore subscriptions.
 *
 * Without this deferral, a native state transition that fires during React's
 * render phase (e.g. because actions.load() is called in a render body)
 * notifies an empty listener set and the update is permanently lost, leaving
 * hooks stuck at their initial `idle` state even though the engine is active.
 *
 * A snapshot of the listener set is captured before the microtask runs so
 * that listeners added or removed synchronously after the mutation are handled
 * correctly.
 */
function notifySet(set: Set<Listener>): void {
  const listeners = Array.from(set);
  queueMicrotask(() => {
    listeners.forEach((cb) => cb());
  });
}

/**
 * Synchronous notifier used only by reset().
 *
 * reset() must notify subscribers synchronously before clearing the listener
 * sets (which happens immediately after in the same call). Using the deferred
 * notifySet here would mean listeners are called after they've been removed,
 * which works (the snapshot is captured before clear), but is harder to reason
 * about. Keeping reset() synchronous preserves the existing teardown contract.
 */
function notifySetSync(set: Set<Listener>): void {
  set.forEach((cb) => cb());
}

// Hooks read snapshots and subscribe here.
// Aviation.ts mutates state here.

export const store = {

  get isReady(): boolean {
    return _isReady;
  },

  get playbackState(): PlaybackState {
    return _playbackState;
  },
  get mediaPosition(): MediaPosition {
    return _mediaPosition;
  },
  get currentItem(): MediaItemHybrid | undefined {
    return _currentItem;
  },
  get currentItemSource(): ItemSource {
    return _currentItemSource;
  },
  get queueIndex(): number {
    return _queueIndex;
  },
  get error(): AviationError | undefined {
    return _error;
  },

  get isPlayingAd(): boolean {
    return _isPlayingAd;
  },
  get currentAdBreak(): AdBreakInfo | undefined {
    return _currentAdBreak;
  },
  get currentAd(): AdInfo | undefined {
    return _currentAd;
  },

  get lastCacheEvent():
    | { uri: string; hit: boolean; bytes: number }
    | undefined {
    return _lastCacheEvent;
  },
  get lastPlaybackMetric(): PlaybackMetricEvent | undefined {
    return _lastPlaybackMetric;
  },

  getCastStateSnapshot(): CastStateSnapshot {
    return _castStateSnapshot;
  },


  subscribeReady(cb: Listener): () => void {
    _readyListeners.add(cb);
    return () => {
      _readyListeners.delete(cb);
    };
  },

  subscribeState(cb: Listener): () => void {
    _stateListeners.add(cb);
    return () => {
      _stateListeners.delete(cb);
    };
  },
  subscribePosition(cb: Listener): () => void {
    _positionListeners.add(cb);
    return () => {
      _positionListeners.delete(cb);
    };
  },
  subscribeCurrentItem(cb: Listener): () => void {
    _currentItemListeners.add(cb);
    return () => {
      _currentItemListeners.delete(cb);
    };
  },
  subscribeError(cb: Listener): () => void {
    _errorListeners.add(cb);
    return () => {
      _errorListeners.delete(cb);
    };
  },
  subscribeQueue(cb: Listener): () => void {
    _queueListeners.add(cb);
    return () => {
      _queueListeners.delete(cb);
    };
  },
  subscribeAdState(cb: Listener): () => void {
    _adStateListeners.add(cb);
    return () => {
      _adStateListeners.delete(cb);
    };
  },
  subscribeCacheEvent(cb: Listener): () => void {
    _cacheEventListeners.add(cb);
    return () => {
      _cacheEventListeners.delete(cb);
    };
  },
  subscribePlaybackMetric(cb: Listener): () => void {
    _playbackMetricListeners.add(cb);
    return () => {
      _playbackMetricListeners.delete(cb);
    };
  },
  subscribeCastState(cb: Listener): () => void {
    _castStateListeners.add(cb);
    return () => {
      _castStateListeners.delete(cb);
    };
  },


  setReady(): void {
    log.verbose('store', 'aviation ready');
    _isReady = true;
    notifySet(_readyListeners);
  },

  setPlaybackState(state: PlaybackState): void {
    if (_playbackState === state) return; // deduplicate — no-op on same-value transitions
    log.verbose('store', 'playback state', { state });
    _playbackState = state;
    if (state !== 'error') {
      _error = undefined;
    }
    notifySet(_stateListeners);
  },

  setMediaPosition(position: MediaPosition): void {
    // Skip notification if position hasn't meaningfully changed.
    // The native timer fires even when paused/buffering; deduplicating here
    // prevents spurious re-renders in those states.
    const prev = _mediaPosition;
    if (
      prev.currentMs === position.currentMs &&
      prev.durationMs === position.durationMs &&
      prev.isLive === position.isLive &&
      prev.isAtLiveEdge === position.isAtLiveEdge
    ) {
      return;
    }
    _mediaPosition = position;
    notifySet(_positionListeners);
  },

  setCurrentItem(
    item: MediaItemHybrid | undefined,
    source: ItemSource,
    queueIndex: number
  ): void {
    log.verbose('store', 'current item', { uri: item?.uri, source, queueIndex });
    _currentItem = item;
    _currentItemSource = source;
    _queueIndex = queueIndex;
    notifySet(_currentItemListeners);
    notifySet(_queueListeners);
  },

  setError(message: string, nativeCode: string): void {
    log.error('store', 'error set', { message, nativeCode });
    const code = mapNativeErrorCode(nativeCode);
    _error = new AviationError(code, message, nativeCode);
    notifySet(_errorListeners);
    notifySet(_stateListeners); // state hooks may want to know about errors too
  },

  notifyQueueEnd(): void {
    log.verbose('store', 'queue end notified');
    notifySet(_queueListeners);
  },

  setPlaybackMetric(event: PlaybackMetricEvent): void {
    log.verbose('store', 'playback metric', { type: event.type });
    _lastPlaybackMetric = event;
    notifySet(_playbackMetricListeners);

    // Route cache events to cache listeners for backward compat
    if (event.type === 'cacheHit' || event.type === 'cacheMiss') {
      _lastCacheEvent = {
        uri: event.uri ?? '',
        hit: event.type === 'cacheHit',
        bytes: event.bytes ?? 0,
      };
      notifySet(_cacheEventListeners);
    }
  },

  // Ad state mutators
  setAdPlaying(adBreak: AdBreakInfo): void {
    log.verbose('store', 'ad break started');
    _isPlayingAd = true;
    _currentAdBreak = adBreak;
    notifySet(_adStateListeners);
  },
  setAdBreakEnded(): void {
    log.verbose('store', 'ad break ended');
    _isPlayingAd = false;
    _currentAdBreak = undefined;
    _currentAd = undefined;
    notifySet(_adStateListeners);
  },
  setCurrentAd(ad: AdInfo | undefined): void {
    log.verbose('store', 'current ad updated', { hasAd: !!ad });
    _currentAd = ad;
    notifySet(_adStateListeners);
  },
  clearAdState(): void {
    log.verbose('store', 'ad state cleared');
    _isPlayingAd = false;
    _currentAdBreak = undefined;
    _currentAd = undefined;
    notifySet(_adStateListeners);
  },

  // Cast state mutator
  setCastState(snapshot: CastStateSnapshot): void {
    log.verbose('store', 'cast state', { state: snapshot.state, isConnected: snapshot.isConnected });
    _castStateSnapshot = snapshot;
    notifySet(_castStateListeners);
  },


  reset(): void {
    log.verbose('store', 'store reset');
    // Reset all snapshot values
    _isReady = false;
    _playbackState = 'idle';
    _mediaPosition = { ...IDLE_POSITION };
    _currentItem = undefined;
    _currentItemSource = 'none';
    _error = undefined;
    _queueIndex = -1;

    _isPlayingAd = false;
    _currentAdBreak = undefined;
    _currentAd = undefined;

    _castStateSnapshot = { ...IDLE_CAST };

    _lastCacheEvent = undefined;
    _lastPlaybackMetric = undefined;

    // Notify all subscribers of the reset so hooks re-render to idle.
    // Use the synchronous variant: reset() clears listener sets immediately
    // after this block, so notifications must fire before that happens.
    notifySetSync(_readyListeners);
    notifySetSync(_stateListeners);
    notifySetSync(_positionListeners);
    notifySetSync(_currentItemListeners);
    notifySetSync(_errorListeners);
    notifySetSync(_queueListeners);
    notifySetSync(_adStateListeners);
    notifySetSync(_cacheEventListeners);
    notifySetSync(_playbackMetricListeners);
    notifySetSync(_castStateListeners);

    // Clear all listener sets
    _readyListeners.clear();
    _stateListeners.clear();
    _positionListeners.clear();
    _currentItemListeners.clear();
    _errorListeners.clear();
    _queueListeners.clear();
    _adStateListeners.clear();
    _cacheEventListeners.clear();
    _playbackMetricListeners.clear();
    _castStateListeners.clear();
  },
};
