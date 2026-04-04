import { AudioSession } from './imperative/AudioSession';
import { PlaybackEngine } from './imperative/PlaybackEngine';
import { store } from './store';
import { configureLogger, resetLogger, log } from './logger';
import type { LogLevel, AviationLogger } from './logger';
import type { AudioSession as AudioSessionHybrid } from './specs/AudioSession.nitro';
import type { PlaybackEngine as PlaybackEngineHybrid } from './specs/PlaybackEngine.nitro';
import type { MediaItem as MediaItemHybrid } from './specs/MediaItem.nitro';
import type {
  AudioSessionConfig,
  RemoteCommand,
  PlaybackMetricEvent,
  PreloadConfig,
  CacheConfig,
  BufferConfig,
} from './specs/types.nitro';
import type { AdsController } from './specs/AdsController.nitro';

// Module imports
import {
  wireRemoteCommands,
  applyPendingOverrides,
  overrideRemoteCommand as _overrideRemoteCommand,
  clearRemoteCommandOverride as _clearRemoteCommandOverride,
  onRemoteCommand as _onRemoteCommand,
  resetRemoteCommands,
} from './modules/remoteCommands';
import {
  setCastController as _setCastController,
  getCastController as _getCastController,
  wireAirPlayDetection,
  releaseCastController,
  resetCastState,
} from './modules/castWiring';
import {
  applyCacheConfig,
  applyPreloadConfig,
  applyBufferConfig,
  clearCache as _clearCache,
  getCacheSize as _getCacheSize,
  isCached as _isCached,
  setCacheEnabled as _setCacheEnabled,
  onCacheEvent as _onCacheEvent,
  onPlaybackMetric as _onPlaybackMetric,
  preload as _preload,
  setPreloadConfig as _setPreloadConfig,
  setPreloadEnabled as _setPreloadEnabled,
  setBufferConfig as _setBufferConfig,
} from './modules/cachePreload';
import {
  setAdsController as _setAdsController,
  getAdsController as _getAdsController,
  releaseAdsController,
  resetAdsController,
} from './modules/adsWiring';

// Re-export types that consumers import from Aviation
export type { CastControllerLike } from './modules/castWiring';
export type { RemoteCommandHandler } from './modules/remoteCommands';

export interface SetupOptions {
  /** Audio session config. Default: { category: 'playback' }. */
  audio?: AudioSessionConfig;
  /** Remote commands to enable on lock screen / notification. */
  enabledCommands?: RemoteCommand[];
  /** Compact commands for Android notification (up to 3). iOS: no-op. */
  compactCommands?: RemoteCommand[];
  /** Skip forward/backward interval in ms. Default: 15000. */
  skipIntervalMs?: number;
  /** Preload configuration for upcoming queue items. */
  preload?: PreloadConfig;
  /** Cache configuration. Omit to disable caching. */
  cache?: CacheConfig;
  /** Buffer duration configuration. Omit for platform defaults. */
  buffer?: BufferConfig;
  /** Log verbosity level. Default: 'none' (no logging). */
  logLevel?: LogLevel;
  /** Custom logger implementation. Requires logLevel != 'none'. */
  logger?: AviationLogger;
}

let _session: AudioSessionHybrid | null = null;
let _engine: PlaybackEngineHybrid | null = null;
let _isSetup = false;

function wireNativeCallbacks(engine: PlaybackEngineHybrid) {
  engine.clearCallbacks();

  engine.onStateChange((state) => {
    log.verbose('engine', 'state changed', { state });
    store.setPlaybackState(state);
  });

  engine.onMediaPositionChange((position) => {
    store.setMediaPosition(position);
  });

  engine.onCurrentItemChange((item, source) => {
    const queueIndex = source === 'queue' ? engine.queueIndex : -1;
    log.debug('engine', 'current item changed', { uri: item?.uri, source, queueIndex });
    store.setCurrentItem(item, source, queueIndex);
  });

  engine.onPlaybackMetric((event) => {
    log.debug('engine', 'playback metric', { type: event.type, uri: event.uri });
    store.setPlaybackMetric(event);
  });

  engine.onError((message, code) => {
    log.error('engine', 'playback error', { message, code });
    store.setError(message, code);
  });

  engine.onPlaybackEnded(() => {
    log.debug('engine', 'playback ended');
  });

  engine.onQueueEnd(() => {
    log.debug('engine', 'queue ended');
    store.notifyQueueEnd();
  });
}

function getEngineOrThrow(): PlaybackEngineHybrid {
  if (!_engine)
    throw new Error('[Aviation] Not initialized. Call Aviation.setup() first.');
  return _engine;
}

export const Aviation = {
  async setup(options?: SetupOptions): Promise<void> {
    if (_isSetup) {
      log.warn('setup', 'setup() called more than once, ignoring');
      return;
    }

    const audioConfig = options?.audio ?? { category: 'playback' as const };
    const enabledCommands = options?.enabledCommands ?? [
      'play', 'pause', 'nextTrack', 'previousTrack',
      'skipForward', 'skipBackward', 'seekTo', 'togglePlayPause',
    ];
    const compactCommands = options?.compactCommands;
    const skipIntervalMs = options?.skipIntervalMs ?? 15000;

    configureLogger({ level: options?.logLevel ?? 'none', logger: options?.logger });
    log.debug('setup', 'initializing', { audio: audioConfig, commands: enabledCommands, skipIntervalMs });

    _session = AudioSession.create(audioConfig);
    _engine = PlaybackEngine.create();
    AudioSession.setShared(_session);
    await _session.activate();
    log.debug('setup', 'audio session activated');

    _engine.setAudioSession(_session);
    _engine.setEnabledCommands(enabledCommands);
    if (compactCommands) _engine.setCompactCommands(compactCommands);
    _engine.setSkipIntervalMs(skipIntervalMs);

    // Wire modules
    wireRemoteCommands(_engine);
    applyPendingOverrides(_engine);
    wireNativeCallbacks(_engine);
    log.debug('setup', 'native callbacks wired');

    wireAirPlayDetection(_session);
    applyCacheConfig(_engine, options?.cache);
    applyPreloadConfig(_engine, options?.preload);
    applyBufferConfig(_engine, options?.buffer);

    _isSetup = true;
    log.info('setup', 'Aviation initialized');
  },

  async teardown(): Promise<void> {
    if (!_isSetup) return;
    log.info('teardown', 'tearing down Aviation');

    if (_engine) {
      try { await _engine.stop(); } catch (e) { log.warn('teardown', 'engine stop failed', { error: e }); }
      try { _engine.release(); } catch (e) { log.warn('teardown', 'engine release failed', { error: e }); }
    }

    if (_session) {
      try { await _session.deactivate(); } catch (e) { log.warn('teardown', 'session deactivate failed', { error: e }); }
    }

    releaseCastController();
    releaseAdsController();

    _engine = null;
    _session = null;
    _isSetup = false;

    resetRemoteCommands();
    resetCastState();
    resetAdsController();
    store.reset();

    log.info('teardown', 'Aviation torn down');
    resetLogger();
  },

  overrideRemoteCommand(command: RemoteCommand, handler: (event: import('./specs/types.nitro').RemoteCommandEvent) => void): void {
    _overrideRemoteCommand(command, handler, _engine);
  },

  clearRemoteCommandOverride(command: RemoteCommand): void {
    _clearRemoteCommandOverride(command, _engine);
  },

  onRemoteCommand(command: RemoteCommand, callback: (event: import('./specs/types.nitro').RemoteCommandEvent) => void): () => void {
    return _onRemoteCommand(command, callback);
  },

  get isSetup(): boolean {
    return _isSetup;
  },

  getEngine(): PlaybackEngineHybrid {
    return getEngineOrThrow();
  },

  getSession(): AudioSessionHybrid {
    if (!_session)
      throw new Error('[Aviation] Not initialized. Call Aviation.setup() first.');
    return _session;
  },

  async clearCache(): Promise<void> {
    return _clearCache(getEngineOrThrow);
  },

  getCacheSize(): number {
    return _getCacheSize(getEngineOrThrow);
  },

  isCached(uri: string): boolean {
    return _isCached(getEngineOrThrow, uri);
  },

  setCacheEnabled(enabled: boolean): void {
    _setCacheEnabled(getEngineOrThrow, enabled);
  },

  onCacheEvent(callback: (event: { uri: string; hit: boolean; bytes: number }) => void): () => void {
    return _onCacheEvent(callback);
  },

  onPlaybackMetric(callback: (event: PlaybackMetricEvent) => void): () => void {
    return _onPlaybackMetric(callback);
  },

  preload(items: MediaItemHybrid[]): void {
    _preload(getEngineOrThrow, items);
  },

  setPreloadConfig(config: PreloadConfig): void {
    _setPreloadConfig(getEngineOrThrow, config);
  },

  setPreloadEnabled(enabled: boolean): void {
    _setPreloadEnabled(getEngineOrThrow, enabled);
  },

  setBufferConfig(config: BufferConfig): void {
    _setBufferConfig(getEngineOrThrow, config);
  },

  setAdsController(controller: AdsController): void {
    _setAdsController(controller);
  },

  getAdsController(): AdsController | undefined {
    return _getAdsController();
  },

  setCastController(controller: import('./modules/castWiring').CastControllerLike): void {
    _setCastController(controller, _engine);
  },

  getCastController(): import('./modules/castWiring').CastControllerLike | undefined {
    return _getCastController();
  },
};
