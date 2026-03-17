import { AudioSession } from './imperative/AudioSession';
import { PlaybackEngine } from './imperative/PlaybackEngine';
import { store } from './store';
import type { AudioSession as AudioSessionHybrid } from './specs/AudioSession.nitro';
import type { PlaybackEngine as PlaybackEngineHybrid } from './specs/PlaybackEngine.nitro';
import type { MediaItem as MediaItemHybrid } from './specs/MediaItem.nitro';
import type {
  AudioSessionConfig,
  RemoteCommand,
  RemoteCommandEvent,
  PlaybackMetricEvent,
  PreloadConfig,
  CacheConfig,
  BufferConfig,
  CastState,
  CastDevice,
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

// ─── Internal state ─────────────────────────────────────────────────

let _session: AudioSessionHybrid | null = null;
let _engine: PlaybackEngineHybrid | null = null;
let _adsController: AdsController | null = null;
let _isSetup = false;

// Cast state tracking (local to Aviation wiring, snapshots go to store)
let _castState: CastState = 'disconnected';
let _castDevice: CastDevice | undefined;

// Remote command system:
// - _commandObservers: per-command observer callbacks (always fire, for analytics/UI)
// - _commandOverrides: per-command override handlers (when set, native suppresses default)
const _commandObservers = new Map<RemoteCommand, Set<RemoteCommandHandler>>();
const _commandOverrides = new Map<RemoteCommand, RemoteCommandHandler>();

// ─── Native callback wiring ─────────────────────────────────────────

function wireNativeCallbacks(engine: PlaybackEngineHybrid) {
  engine.onStateChange((state) => {
    store.setPlaybackState(state);
  });

  engine.onMediaPositionChange((position) => {
    store.setMediaPosition(position);
  });

  engine.onCurrentItemChange((item, source) => {
    const queueIndex = source === 'queue' ? engine.queueIndex : -1;
    store.setCurrentItem(item, source, queueIndex);
  });

  engine.onPlaybackMetric((event) => {
    store.setPlaybackMetric(event);
  });

  engine.onError((message, code) => {
    store.setError(message, code);
  });

  engine.onPlaybackEnded(() => {
    // State will already update via onStateChange
  });

  engine.onQueueEnd(() => {
    store.notifyQueueEnd();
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

    // Subscribe to audio route changes for AirPlay/cast state detection.
    // The callback receives (reason, previousRoute) — the second arg is the
    // port name of the PREVIOUS route, not the new one. We use the reason
    // and previous route to infer state transitions:
    // - newDeviceAvailable + previous was not AirPlay → external device connected
    // - oldDeviceUnavailable + previous was AirPlay → AirPlay disconnected
    _session.onRouteChange((reason, previousRoute) => {
      const wasAirPlay = _castState === 'connected';
      const prevWasAirPlay = previousRoute.toLowerCase().includes('airplay');

      if (reason === 'newDeviceAvailable' && !prevWasAirPlay) {
        // A new output device became available. This fires for AirPlay,
        // headphones, car audio, etc. When triggered via the AirPlay route
        // picker, this indicates AirPlay connection.
        _castState = 'connected';
        _castDevice = { name: previousRoute, type: 'airplay' };
      } else if (reason === 'oldDeviceUnavailable' && prevWasAirPlay) {
        // The previous route was AirPlay and it became unavailable.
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
   * Tear down the audio/video system and release all resources.
   *
   * Stops playback, releases the engine and audio session, clears all
   * listeners, and resets the singleton to its pre-setup state. After
   * calling teardown, you can call `setup()` again to re-initialize.
   *
   * Typical use cases:
   * - User logout (stop all playback, free resources)
   * - App background cleanup
   * - Hot-reload during development
   *
   * Safe to call multiple times or before setup — extra calls are no-ops.
   *
   * @example
   * ```ts
   * // On logout
   * await Aviation.teardown();
   *
   * // Later, on re-login
   * await Aviation.setup({ audio: { category: 'playback' } });
   * ```
   */
  async teardown(): Promise<void> {
    if (!_isSetup) return;

    // Stop playback and release engine resources
    if (_engine) {
      try {
        await _engine.stop();
      } catch {
        // Ignore — engine may already be stopped or in error state
      }
      try {
        _engine.release();
      } catch {
        // Ignore — release is best-effort
      }
    }

    // Deactivate audio session
    if (_session) {
      try {
        await _session.deactivate();
      } catch {
        // Ignore — session may already be inactive
      }
    }

    // Release ads controller
    if (_adsController) {
      try {
        _adsController.release();
      } catch {
        // Ignore — controller may already be released
      }
    }

    // Reset local state
    _engine = null;
    _session = null;
    _adsController = null;
    _isSetup = false;
    _castState = 'disconnected';
    _castDevice = undefined;

    // Reset remote command maps
    _commandObservers.clear();
    _commandOverrides.clear();

    // Reset the reactive store (notifies hooks, then clears listeners)
    store.reset();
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
    return store.subscribeCacheEvent(() => {
      const evt = store.lastCacheEvent;
      if (evt) callback(evt);
    });
  },

  /**
   * Subscribe to playback metric events (cache, preload, TTFF).
   * Returns an unsubscribe function.
   */
  onPlaybackMetric(callback: (event: PlaybackMetricEvent) => void): () => void {
    return store.subscribePlaybackMetric(() => {
      const evt = store.lastPlaybackMetric;
      if (evt) callback(evt);
    });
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

    // Wire ad event callbacks to update store state
    controller.onAdBreakStarted((info) => {
      store.setAdPlaying(info);
    });

    controller.onAdBreakEnded((_info) => {
      store.setAdBreakEnded();
    });

    controller.onAdStarted((info) => {
      store.setCurrentAd(info);
    });

    controller.onAdCompleted((_info) => {
      store.setCurrentAd(undefined);
    });

    controller.onAdProgress((info) => {
      store.setCurrentAd(info);
    });

    controller.onAdSkipped((_info) => {
      store.setCurrentAd(undefined);
    });

    controller.onAllAdsCompleted(() => {
      store.clearAdState();
    });

    controller.onAdError((_adError) => {
      store.clearAdState();
    });
  },

  /**
   * Get the registered ads controller, or undefined if none.
   */
  getAdsController(): AdsController | undefined {
    return _adsController ?? undefined;
  },
};
