import { AudioSession } from './imperative/AudioSession';
import { PlaybackEngine } from './imperative/PlaybackEngine';
import type { AudioSession as AudioSessionHybrid } from './specs/AudioSession.nitro';
import type { PlaybackEngine as PlaybackEngineHybrid } from './specs/PlaybackEngine.nitro';
import type { MediaItem as MediaItemHybrid } from './specs/MediaItem.nitro';
import type {
  AudioSessionConfig,
  PlaybackState,
  MediaPosition,
  RemoteCommand,
  RemoteCommandEvent,
  ItemSource,
  AdBreakInfo,
  AdInfo,
  PlaybackMetricEvent,
  PreloadConfig,
  CacheConfig,
  BufferConfig,
} from './specs/types.nitro';
import type { AdsController } from './specs/AdsController.nitro';

// ─── Types ──────────────────────────────────────────────────────────

export interface SetupOptions {
  /** Audio session config. Default: { category: 'playback' }. */
  audio?: AudioSessionConfig;

  /**
   * Remote commands to enable on lock screen / notification.
   * Default: ['play', 'pause', 'nextTrack', 'previousTrack',
   *           'skipForward', 'skipBackward', 'seekTo', 'togglePlayPause']
   */
  enabledCommands?: RemoteCommand[];

  /**
   * Compact commands for Android notification (up to 3).
   * iOS: no-op (system decides compact layout).
   */
  compactCommands?: RemoteCommand[];

  /** Skip forward/backward interval in ms. Default: 15000. */
  skipIntervalMs?: number;

  /**
   * Preload configuration for upcoming queue items.
   * Controls cache pre-download and warm player item pool.
   */
  preload?: PreloadConfig;

  /** Cache configuration. Omit to disable caching. */
  cache?: CacheConfig;

  /** Buffer duration configuration. Omit for platform defaults. */
  buffer?: BufferConfig;
}

export type RemoteCommandHandler = (event: RemoteCommandEvent) => void;

/** Subscriber callback for state changes. */
type Listener = () => void;

// ─── Internal state ─────────────────────────────────────────────────

let _session: AudioSessionHybrid | null = null;
let _engine: PlaybackEngineHybrid | null = null;
let _adsController: AdsController | null = null;
let _isSetup = false;

// Remote command system:
// - _commandObservers: per-command observer callbacks (always fire, for analytics/UI)
// - _commandOverrides: per-command override handlers (when set, native suppresses default)
const _commandObservers = new Map<RemoteCommand, Set<RemoteCommandHandler>>();
const _commandOverrides = new Map<RemoteCommand, RemoteCommandHandler>();

// ─── Event subscription system ──────────────────────────────────────
// Hooks subscribe to these. Native callbacks notify them.

const _stateListeners = new Set<Listener>();
const _positionListeners = new Set<Listener>();
const _currentItemListeners = new Set<Listener>();
const _errorListeners = new Set<Listener>();
const _queueListeners = new Set<Listener>();
const _adStateListeners = new Set<Listener>();
const _cacheEventListeners = new Set<Listener>();
const _playbackMetricListeners = new Set<Listener>();

// Cache state snapshot
let _lastCacheEvent: { uri: string; hit: boolean; bytes: number } | undefined;
let _lastPlaybackMetric: PlaybackMetricEvent | undefined;

// Snapshot values that hooks read synchronously
let _playbackState: PlaybackState = 'idle';
let _mediaPosition: MediaPosition = {
  currentMs: 0,
  durationMs: 0,
  seekableStartMs: 0,
  seekableEndMs: 0,
  isLive: false,
  progress: 0,
  liveEdgeOffsetMs: 0,
  isAtLiveEdge: false,
};
let _currentItem: MediaItemHybrid | undefined;
let _currentItemSource: ItemSource = 'none';
let _error: string | undefined;
let _queueIndex: number = -1;

// Ad state snapshots
let _isPlayingAd = false;
let _currentAdBreak: AdBreakInfo | undefined;
let _currentAd: AdInfo | undefined;

function notifySet(set: Set<Listener>) {
  set.forEach((cb) => cb());
}

function wireNativeCallbacks(engine: PlaybackEngineHybrid) {
  engine.onStateChange((state) => {
    _playbackState = state;
    if (state !== 'error') {
      _error = undefined;
    }
    notifySet(_stateListeners);
  });

  engine.onMediaPositionChange((position) => {
    _mediaPosition = position;
    notifySet(_positionListeners);
  });

  engine.onCurrentItemChange((item, source) => {
    _currentItem = item;
    _currentItemSource = source;
    _queueIndex = source === 'queue' ? engine.queueIndex : -1;
    notifySet(_currentItemListeners);
    notifySet(_queueListeners);
  });

  engine.onPlaybackMetric((event) => {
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
  });

  engine.onError((message, _code) => {
    _error = message;
    notifySet(_errorListeners);
    notifySet(_stateListeners); // state hooks may want to know about errors too
  });

  engine.onPlaybackEnded(() => {
    // State will already update via onStateChange
  });

  engine.onQueueEnd(() => {
    notifySet(_queueListeners);
  });
}

// ─── Public API ─────────────────────────────────────────────────────

export const Aviation = {
  /**
   * Initialize the audio/video system. Call once at app startup,
   * outside of any React component (e.g. at module scope).
   *
   * Creates and wires: AudioSession, PlaybackEngine (unified player/queue/now-playing).
   * Registers default remote command handlers for all enabled commands.
   *
   * @example
   * ```ts
   * import { Aviation } from 'react-native-aviation';
   *
   * Aviation.setup({
   *   audio: { category: 'playback' },
   *   enabledCommands: ['play', 'pause', 'nextTrack', 'previousTrack'],
   *   skipIntervalMs: 30000,
   * });
   * ```
   */
  async setup(options?: SetupOptions): Promise<void> {
    if (_isSetup) {
      console.warn('[Aviation] setup() called more than once. Ignoring.');
      return;
    }

    const audioConfig = options?.audio ?? { category: 'playback' as const };
    const enabledCommands = options?.enabledCommands ?? [
      'play',
      'pause',
      'nextTrack',
      'previousTrack',
      'skipForward',
      'skipBackward',
      'seekTo',
      'togglePlayPause',
    ];
    const compactCommands = options?.compactCommands;
    const skipIntervalMs = options?.skipIntervalMs ?? 15000;

    // Create objects
    _session = AudioSession.create(audioConfig);
    _engine = PlaybackEngine.create();

    // Set as the app-wide shared session
    AudioSession.setShared(_session);

    // Activate audio session
    await _session.activate();

    // Wire audio session to engine
    _engine.setAudioSession(_session);

    // Configure remote commands
    _engine.setEnabledCommands(enabledCommands);
    if (compactCommands) {
      _engine.setCompactCommands(compactCommands);
    }
    _engine.setSkipIntervalMs(skipIntervalMs);

    // Wire the native onRemoteCommand callback.
    _engine.onRemoteCommand((event: RemoteCommandEvent) => {
      const override = _commandOverrides.get(event.command);
      if (override) override(event);

      const observers = _commandObservers.get(event.command);
      if (observers) observers.forEach((cb) => cb(event));
    });

    // Apply any overrides registered before setup().
    for (const cmd of _commandOverrides.keys()) {
      _engine.overrideRemoteCommand(cmd);
    }

    // Subscribe to native events for the reactive hook system
    wireNativeCallbacks(_engine);

    // Cache config: missing = disabled
    if (options?.cache) {
      _engine.setCacheEnabled(options.cache.enabled);
      if (options.cache.maxSizeBytes !== undefined) {
        _engine.setCacheMaxSize(options.cache.maxSizeBytes);
      }
    } else {
      _engine.setCacheEnabled(false);
    }

    // Preload config: missing = disabled
    if (options?.preload) {
      _engine.setPreloadConfig(options.preload);
      _engine.setPreloadEnabled(true);
    } else {
      _engine.setPreloadEnabled(false);
    }

    // Buffer config: missing = platform defaults (no call needed)
    if (options?.buffer) {
      _engine.setBufferConfig(options.buffer);
    }

    _isSetup = true;
  },

  /**
   * Override a remote command with a custom JS handler.
   *
   * Native will suppress its default action for this command and only
   * dispatch the event to JS. Your handler is responsible for performing
   * the action (or choosing not to).
   *
   * Call `clearRemoteCommandOverride` to restore native default.
   * Can be called before or after setup().
   */
  overrideRemoteCommand(
    command: RemoteCommand,
    handler: RemoteCommandHandler
  ): void {
    _commandOverrides.set(command, handler);
    _engine?.overrideRemoteCommand(command);
  },

  /**
   * Remove a JS override for a command, restoring native default handling.
   */
  clearRemoteCommandOverride(command: RemoteCommand): void {
    _commandOverrides.delete(command);
    _engine?.clearRemoteCommandOverride(command);
  },

  /**
   * Subscribe to a remote command event (observer / listener).
   * Always fires when the command is received, regardless of whether
   * native handled it or JS overrode it. Use for analytics, UI updates, etc.
   *
   * Returns an unsubscribe function.
   */
  onRemoteCommand(
    command: RemoteCommand,
    callback: RemoteCommandHandler
  ): () => void {
    let observers = _commandObservers.get(command);
    if (!observers) {
      observers = new Set();
      _commandObservers.set(command, observers);
    }
    observers.add(callback);
    return () => {
      observers!.delete(callback);
    };
  },

  /** Whether setup() has completed. */
  get isSetup(): boolean {
    return _isSetup;
  },

  /**
   * Get the singleton PlaybackEngine instance.
   * Throws if setup() hasn't been called.
   */
  getEngine(): PlaybackEngineHybrid {
    if (!_engine)
      throw new Error(
        '[Aviation] Not initialized. Call Aviation.setup() first.'
      );
    return _engine;
  },

  /**
   * Get the singleton AudioSession instance.
   * Throws if setup() hasn't been called.
   */
  getSession(): AudioSessionHybrid {
    if (!_session)
      throw new Error(
        '[Aviation] Not initialized. Call Aviation.setup() first.'
      );
    return _session;
  },

  // ─── Snapshot readers (for hooks) ───────────────────────────────

  /** @internal */ get playbackState(): PlaybackState {
    return _playbackState;
  },
  /** @internal */ get mediaPosition(): MediaPosition {
    return _mediaPosition;
  },
  /** @internal */ get currentItem(): MediaItemHybrid | undefined {
    return _currentItem;
  },
  /** @internal */ get currentItemSource(): ItemSource {
    return _currentItemSource;
  },
  /** @internal */ get queueIndex(): number {
    return _queueIndex;
  },
  /** @internal */ get error(): string | undefined {
    return _error;
  },

  // ─── Subscription helpers (for hooks) ───────────────────────────

  /** @internal */ subscribeState(cb: Listener): () => void {
    _stateListeners.add(cb);
    return () => {
      _stateListeners.delete(cb);
    };
  },
  /** @internal */ subscribePosition(cb: Listener): () => void {
    _positionListeners.add(cb);
    return () => {
      _positionListeners.delete(cb);
    };
  },
  /** @internal */ subscribeCurrentItem(cb: Listener): () => void {
    _currentItemListeners.add(cb);
    return () => {
      _currentItemListeners.delete(cb);
    };
  },
  /** @internal */ subscribeError(cb: Listener): () => void {
    _errorListeners.add(cb);
    return () => {
      _errorListeners.delete(cb);
    };
  },
  /** @internal */ subscribeQueue(cb: Listener): () => void {
    _queueListeners.add(cb);
    return () => {
      _queueListeners.delete(cb);
    };
  },
  /** @internal */ subscribeCacheEvent(cb: Listener): () => void {
    _cacheEventListeners.add(cb);
    return () => {
      _cacheEventListeners.delete(cb);
    };
  },

  // ─── Cache state snapshot readers (for hooks) ─────────────────

  /** @internal */ get lastCacheEvent():
    | { uri: string; hit: boolean; bytes: number }
    | undefined {
    return _lastCacheEvent;
  },
  /** @internal */ get lastPlaybackMetric(): PlaybackMetricEvent | undefined {
    return _lastPlaybackMetric;
  },
  /** @internal */ subscribePlaybackMetric(cb: Listener): () => void {
    _playbackMetricListeners.add(cb);
    return () => {
      _playbackMetricListeners.delete(cb);
    };
  },

  // ─── Cache Management ─────────────────────────────────────────────

  /** Clear the entire disk cache. Resolves when complete. */
  async clearCache(): Promise<void> {
    const engine = this.getEngine();
    return engine.clearCache();
  },

  /** Get current cache size in bytes. */
  getCacheSize(): number {
    return this.getEngine().getCacheSize();
  },

  /** Check if a specific URI is cached. */
  isCached(uri: string): boolean {
    return this.getEngine().isCached(uri);
  },

  /** Enable or disable caching at runtime. */
  setCacheEnabled(enabled: boolean): void {
    this.getEngine().setCacheEnabled(enabled);
  },

  /**
   * Subscribe to cache hit/miss events.
   * Events flow through the onPlaybackMetric channel.
   * Returns an unsubscribe function.
   */
  onCacheEvent(
    callback: (event: { uri: string; hit: boolean; bytes: number }) => void
  ): () => void {
    const listener = () => {
      if (_lastCacheEvent) callback(_lastCacheEvent);
    };
    _cacheEventListeners.add(listener);
    return () => {
      _cacheEventListeners.delete(listener);
    };
  },

  /**
   * Subscribe to playback metric events (cache, preload, TTFF).
   * Returns an unsubscribe function.
   */
  onPlaybackMetric(callback: (event: PlaybackMetricEvent) => void): () => void {
    const listener = () => {
      if (_lastPlaybackMetric) callback(_lastPlaybackMetric);
    };
    _playbackMetricListeners.add(listener);
    return () => {
      _playbackMetricListeners.delete(listener);
    };
  },

  // ─── Preload ──────────────────────────────────────────────────────

  /**
   * Imperatively preload a list of items (L1 cache pre-download + L2 warm pool).
   *
   * Items are preloaded in the background. DRM and live content are skipped.
   * Preloading must be enabled via `setup({ preload })` or `setPreloadEnabled(true)` first.
   *
   * @example
   * ```ts
   * const items = uris.map(uri => MediaItem.create({ uri }));
   * Aviation.preload(items);
   * ```
   */
  preload(items: MediaItemHybrid[]): void {
    this.getEngine().preload(items);
  },

  /**
   * Update preload configuration at runtime.
   * Changes take effect on the next queue change event.
   */
  setPreloadConfig(config: PreloadConfig): void {
    this.getEngine().setPreloadConfig(config);
  },

  /** Enable or disable preloading at runtime. */
  setPreloadEnabled(enabled: boolean): void {
    this.getEngine().setPreloadEnabled(enabled);
  },

  /** Update buffer configuration at runtime. Takes effect on next load. */
  setBufferConfig(config: BufferConfig): void {
    this.getEngine().setBufferConfig(config);
  },

  // ─── Ads Controller ─────────────────────────────────────────────

  /**
   * Register an ads controller (e.g., from @aviation/ima-ads).
   *
   * The ads controller operates as a sidecar to the playback engine.
   * It subscribes to ad events and exposes ad state to hooks.
   */
  setAdsController(controller: AdsController): void {
    _adsController = controller;

    // Wire ad event callbacks to update snapshot state
    controller.onAdBreakStarted((info) => {
      _isPlayingAd = true;
      _currentAdBreak = info;
      notifySet(_adStateListeners);
    });

    controller.onAdBreakEnded((_info) => {
      _isPlayingAd = false;
      _currentAdBreak = undefined;
      _currentAd = undefined;
      notifySet(_adStateListeners);
    });

    controller.onAdStarted((info) => {
      _currentAd = info;
      notifySet(_adStateListeners);
    });

    controller.onAdCompleted((_info) => {
      _currentAd = undefined;
      notifySet(_adStateListeners);
    });

    controller.onAdProgress((info) => {
      _currentAd = info;
      notifySet(_adStateListeners);
    });

    controller.onAdSkipped((_info) => {
      _currentAd = undefined;
      notifySet(_adStateListeners);
    });

    controller.onAllAdsCompleted(() => {
      _isPlayingAd = false;
      _currentAdBreak = undefined;
      _currentAd = undefined;
      notifySet(_adStateListeners);
    });

    controller.onAdError((_adError) => {
      _isPlayingAd = false;
      _currentAdBreak = undefined;
      _currentAd = undefined;
      notifySet(_adStateListeners);
    });
  },

  /**
   * Get the registered ads controller, or undefined if none.
   */
  getAdsController(): AdsController | undefined {
    return _adsController ?? undefined;
  },

  // ─── Ad state snapshot readers (for hooks) ──────────────────────

  /** @internal */ get isPlayingAd(): boolean {
    return _isPlayingAd;
  },
  /** @internal */ get currentAdBreak(): AdBreakInfo | undefined {
    return _currentAdBreak;
  },
  /** @internal */ get currentAd(): AdInfo | undefined {
    return _currentAd;
  },

  /** @internal */ subscribeAdState(cb: Listener): () => void {
    _adStateListeners.add(cb);
    return () => {
      _adStateListeners.delete(cb);
    };
  },
};
