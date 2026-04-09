import { AudioSession } from './imperative/AudioSession';
import { PlaybackEngine } from './imperative/PlaybackEngine';
import { MediaItem } from './imperative/MediaItem';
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
  BufferConfig,
  MediaItemConfig,
} from './specs/types.nitro';
import type { AdsController } from './specs/AdsController.nitro';
import type { MediaPlugin } from './plugins/MediaPlugin';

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
  /**
   * Plugins to activate. Each plugin receives the engine during setup
   * and can register decoders, rendering surfaces, or other capabilities.
   *
   * @example
   * ```ts
   * import { VideoPlugin } from '@react-native-aviation/video';
   * await Aviation.setup({ plugins: [VideoPlugin] });
   * ```
   */
  plugins?: MediaPlugin[];
  /** Audio session config. Default: { category: 'playback' }. */
  audio?: AudioSessionConfig;
  /**
   * Defer audio session activation until first play/loadAndPlay so launching
   * Aviation doesn't interrupt background audio (Spotify, podcasts, etc).
   * Default: true.
   */
  deferActivation?: boolean;
  /** Remote commands to enable on lock screen / notification. */
  enabledCommands?: RemoteCommand[];
  /** Compact commands for Android notification (up to 3). iOS: no-op. */
  compactCommands?: RemoteCommand[];
  /** Skip forward/backward interval in ms. Default: 15000. */
  skipIntervalMs?: number;
  // Cache, preload, and buffer are now configured via plugins:
  // CachePlugin({ maxSizeBytes: ... })
  // PreloadPlugin({ preloadCount: ... })
  // BufferPlugin({ minBufferMs: ... })
  /**
   * Release audio focus when the queue is fully exhausted. Re-acquired on
   * the next play/load. Does not fire on `stop()` or single-item end.
   * Default: true.
   */
  autoDeactivateOnQueueEnd?: boolean;
  /** Log verbosity level. Default: 'none' (no logging). */
  logLevel?: LogLevel;
  /** Custom logger implementation. Requires logLevel != 'none'. */
  logger?: AviationLogger;
  /** Initial queue applied after plugins are wired but before `setup()` resolves. */
  queue?: SetQueueOptions;
}

export interface SetQueueOptions {
  items: Array<MediaItemConfig | MediaItemHybrid>;
  /** Item to make current. Omit to leave the engine without a current item. */
  startIndex?: number;
  /** Begin playback at `startIndex` immediately. Default false — pause-on-load. */
  autoPlay?: boolean;
}

function isMediaItemHybrid(value: unknown): value is MediaItemHybrid {
  return (
    typeof value === 'object' &&
    value !== null &&
    'uri' in value &&
    typeof (value as Record<string, unknown>).dispose === 'function'
  );
}

async function applyQueue(
  engine: PlaybackEngineHybrid,
  options: SetQueueOptions
): Promise<void> {
  const hybrids = options.items.map((item) =>
    isMediaItemHybrid(item) ? item : MediaItem.create(item)
  );
  engine.setQueue(hybrids);
  log.debug('queue', 'setQueue', { count: hybrids.length });

  if (options.startIndex == null) return;
  const index = options.startIndex;
  if (index < 0 || index >= hybrids.length) {
    log.warn('queue', 'startIndex out of range, ignoring', {
      index,
      length: hybrids.length,
    });
    return;
  }

  // Navigate via the queue so the engine reports the right queueIndex
  // in onCurrentItemChange (source: 'queue').
  log.debug('queue', 'skipToIndex begin', { index, autoPlay: !!options.autoPlay });
  try {
    await engine.skipToIndex(index);
    log.debug('queue', 'skipToIndex resolved', {
      index,
      engineQueueIndex: engine.queueIndex,
      state: engine.state,
    });
  } catch (e) {
    log.warn('queue', 'skipToIndex failed', { index, error: e });
    throw e;
  }
  if (!options.autoPlay) {
    try {
      await engine.pause();
      log.debug('queue', 'paused after autoPlay=false', { state: engine.state });
    } catch (e) {
      log.warn('queue', 'pause after skip failed', { error: e });
    }
  }
}

let _session: AudioSessionHybrid | null = null;
let _engine: PlaybackEngineHybrid | null = null;
let _isSetup = false;
let _sessionActivated = false;
let _readyResolvers: (() => void)[] = [];
let _autoDeactivateOnQueueEnd = true;
let _registeredPlugins: MediaPlugin[] = [];

function wireNativeCallbacks(engine: PlaybackEngineHybrid) {
  engine.clearCallbacks();

  engine.onStateChange((state) => {
    log.verbose('engine', 'state changed', { state });

    // Lazy audio session activation: if setup() was called with deferActivation,
    // the session was configured but not activated. Activate it the first time
    // the engine moves into an active state — i.e. the user has initiated
    // playback and it is now appropriate to claim audio focus.
    if (
      !_sessionActivated &&
      _session &&
      (state === 'loading' || state === 'playing' || state === 'buffering')
    ) {
      _sessionActivated = true;
      _session.activate().catch((e) => {
        log.warn('engine', 'lazy audio session activation failed', { error: e });
      });
    }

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

    if (_autoDeactivateOnQueueEnd && _sessionActivated && _session) {
      _session.deactivate().then(() => {
        _sessionActivated = false;
        log.debug('engine', 'audio session deactivated (queue ended)');
      }).catch((e) => {
        log.warn('engine', 'auto session deactivation failed', { error: e });
      });
    }
  });
}

function getEngineOrThrow(): PlaybackEngineHybrid {
  if (!_engine)
    throw new Error(
      '[Aviation] Aviation.getEngine() called before setup() completed. ' +
        'Await Aviation.setup() in your app entry point before accessing the engine.'
    );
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

    const deferActivation = options?.deferActivation ?? true;
    _autoDeactivateOnQueueEnd = options?.autoDeactivateOnQueueEnd ?? true;

    _session = AudioSession.create(audioConfig);
    _engine = PlaybackEngine.create();
    AudioSession.setShared(_session);

    if (!deferActivation) {
      await _session.activate();
      _sessionActivated = true;
      log.debug('setup', 'audio session activated');
    } else {
      log.debug('setup', 'audio session activation deferred until first play()');
    }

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

    // Dedup by name to avoid double-activating decoders / double-registering subscribers.
    const plugins = options?.plugins ?? [];
    const seen = new Set<string>();
    const registered: MediaPlugin[] = [];
    for (const plugin of plugins) {
      if (seen.has(plugin.name)) {
        log.warn('setup', `duplicate plugin '${plugin.name}' ignored`);
        continue;
      }
      seen.add(plugin.name);
      log.debug('setup', `initializing plugin: ${plugin.name}`);
      plugin.onSetup(_engine);
      registered.push(plugin);
    }
    _registeredPlugins = registered;

    _isSetup = true;
    store.setReady();

    // Flush onReady waiters
    for (const resolve of _readyResolvers) resolve();
    _readyResolvers = [];

    // Apply the queue last so plugins are fully wired before the first item.
    if (options?.queue) {
      await applyQueue(_engine, options.queue);
    }

    log.info('setup', 'Aviation initialized', { plugins: plugins.map(p => p.name) });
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

    // Reverse order; collect errors so one broken plugin can't mask others
    // and teardown continues so no resources leak.
    const pluginErrors: Array<{ name: string; error: unknown }> = [];
    for (const plugin of [..._registeredPlugins].reverse()) {
      try {
        plugin.onTeardown();
      } catch (e) {
        log.warn('teardown', `plugin ${plugin.name} teardown failed`, { error: e });
        pluginErrors.push({ name: plugin.name, error: e });
      }
    }
    _registeredPlugins = [];

    releaseCastController();
    releaseAdsController();

    // Flip _isSetup before nulling _engine so concurrent
    // `isSetup ? getEngine() : undefined` reads see a consistent state.
    _isSetup = false;
    _engine = null;
    _session = null;
    _sessionActivated = false;
    _autoDeactivateOnQueueEnd = true;
    _readyResolvers = [];

    resetRemoteCommands();
    resetCastState();
    resetAdsController();
    store.reset();

    log.info('teardown', 'Aviation torn down');
    resetLogger();

    // Rethrow AFTER cleanup so state is consistent when the caller sees the error.
    if (pluginErrors.length > 0) {
      const causes = pluginErrors.map(({ error }) => error);
      const msg = `Plugin teardown failed: ${pluginErrors
        .map(({ name }) => name)
        .join(', ')}`;
      if (typeof AggregateError !== 'undefined') {
        throw new AggregateError(causes, msg);
      }
      const err = new Error(msg) as Error & { errors: unknown[] };
      err.errors = causes;
      throw err;
    }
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

  /**
   * Returns a promise that resolves when `Aviation.setup()` completes.
   * If already set up, resolves immediately.
   *
   * Use this to gate rendering or actions on Aviation readiness without
   * managing state yourself.
   *
   * @example
   * ```ts
   * await Aviation.onReady();
   * // Aviation is now set up — safe to use engine, hooks, etc.
   * ```
   */
  onReady(): Promise<void> {
    if (_isSetup) return Promise.resolve();
    return new Promise<void>((resolve) => {
      _readyResolvers.push(resolve);
    });
  },

  /**
   * Activate the audio session, acquiring audio focus from the OS.
   *
   * Only needed when `deferActivation: true` was passed to `setup()`, or
   * after a manual `deactivateSession()` call. Under normal operation
   * (eager activation, or lazy activation via first play), this is handled
   * automatically.
   *
   * On iOS: calls `AVAudioSession.setActive(true)`.
   * On Android: acquires audio focus.
   *
   * Rejects if `Aviation.setup()` has not been called.
   */
  async activateSession(): Promise<void> {
    if (!_session) {
      throw new Error(
        '[Aviation] activateSession() called before setup(). Call Aviation.setup() first.'
      );
    }
    await _session.activate();
    _sessionActivated = true;
    log.debug('session', 'audio session activated');
  },

  /**
   * Deactivate the audio session, releasing audio focus back to the OS.
   *
   * Call this when playback has stopped and you want to allow other apps
   * (e.g. Spotify, podcast apps) to resume their audio — without calling
   * the full `Aviation.teardown()`.
   *
   * The engine and all state are preserved. Call `activateSession()` or
   * start playback again (with `deferActivation: false`) to re-acquire
   * focus before the next play.
   *
   * On iOS: calls `AVAudioSession.setActive(false)`.
   * On Android: releases audio focus.
   *
   * Rejects if `Aviation.setup()` has not been called.
   */
  async deactivateSession(): Promise<void> {
    if (!_session) {
      throw new Error(
        '[Aviation] deactivateSession() called before setup(). Call Aviation.setup() first.'
      );
    }
    await _session.deactivate();
    _sessionActivated = false;
    log.debug('session', 'audio session deactivated');
  },

  getEngine(): PlaybackEngineHybrid {
    return getEngineOrThrow();
  },

  /**
   * Returns the engine if available, or `undefined` before setup / after teardown.
   *
   * Prefer this over `isSetup ? getEngine() : undefined` in render paths — it is
   * a single atomic read and cannot observe a torn state between the two checks.
   */
  tryGetEngine(): PlaybackEngineHybrid | undefined {
    return _engine ?? undefined;
  },

  getSession(): AudioSessionHybrid {
    if (!_session)
      throw new Error('[Aviation] Not initialized. Call Aviation.setup() first.');
    return _session;
  },

  /**
   * Replace the playback queue. Accepts the same shape as
   * {@link SetupOptions.queue} so boot-time and runtime queue
   * configuration share one API.
   *
   * Pass plain {@link MediaItemConfig} objects or pre-created
   * {@link MediaItem} HybridObjects — mixed arrays work too.
   *
   * @example
   * ```ts
   * await Aviation.setQueue({ items: TRACKS, startIndex: 0 });
   * await Aviation.setQueue({ items: TRACKS, startIndex: 0, autoPlay: true });
   * ```
   *
   * Rejects if {@link Aviation.setup} has not been called.
   */
  async setQueue(options: SetQueueOptions): Promise<void> {
    await applyQueue(getEngineOrThrow(), options);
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
