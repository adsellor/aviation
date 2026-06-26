import { AudioSession } from './imperative/AudioSession';
import { PlaybackEngine } from './imperative/PlaybackEngine';
import { MediaItem, isMediaItem } from './imperative/MediaItem';
import { createAviationStore, type AviationStore } from './store';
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
import type { MediaPlugin, PluginContext } from './plugins/MediaPlugin';
import {
  createRemoteCommandHub,
  type RemoteCommandHandler,
} from './modules/remoteCommands';
import {
  createCastWiring,
  type CastControllerLike,
} from './modules/castWiring';
import { createAdsWiring } from './modules/adsWiring';
import {
  createAudioFocusArbiter,
  type AudioFocusArbiter,
  type AudioFocusHandle,
  type AudioFocusPolicy,
} from './services/audioFocus';
import {
  createAviationLogger,
  type AviationLogger,
  type LogLevel,
} from './logger';

export type { CastControllerLike, RemoteCommandHandler };
export type { AudioFocusPolicy };

/** Options for {@link createAviation}. */
export interface CreateAviationOptions {
  audioFocusPolicy?: AudioFocusPolicy;
  logLevel?: LogLevel;
  logger?: AviationLogger;
}

/**
 * Instance-scoped services shared by all players of one Aviation instance:
 * the audio-focus arbiter and logger, plus a `dispose()` that tears them down.
 */
interface AviationServices {
  readonly audioFocus: AudioFocusArbiter;
  readonly log: AviationLogger;
  dispose(): Promise<void>;
}

export interface CreatePlayerOptions {
  id?: string;
  plugins?: MediaPlugin[];
  audio?: AudioSessionConfig;
  deferActivation?: boolean;
  enabledCommands?: RemoteCommand[];
  compactCommands?: RemoteCommand[];
  skipIntervalMs?: number;
  autoDeactivateOnQueueEnd?: boolean;
  queue?: SetQueueOptions;
}

export interface SetQueueOptions {
  items: Array<MediaItemConfig | MediaItemHybrid>;
  startIndex?: number;
  autoPlay?: boolean;
}

export type PlayerLifecycleState =
  | 'idle'
  | 'settingUp'
  | 'ready'
  | 'tearingDown'
  | 'failed'
  | 'disposed';

export interface Aviation {
  createPlayer(options?: CreatePlayerOptions): Promise<AviationPlayer>;
  getPlayer(id: string): AviationPlayer | undefined;
  disposePlayer(id: string): Promise<void>;
  dispose(): Promise<void>;
}

export interface AviationPlayer {
  readonly id: string;
  readonly store: AviationStore;
  readonly state: PlayerLifecycleState;
  readonly engine: PlaybackEngineHybrid;
  readonly session: AudioSessionHybrid;

  onReady(): Promise<void>;
  tryGetEngine(): PlaybackEngineHybrid | undefined;
  /** Whether a plugin with the given name is installed on this player. */
  hasPlugin(name: string): boolean;
  setQueue(options: SetQueueOptions): Promise<void>;
  activateSession(): Promise<void>;
  deactivateSession(): Promise<void>;
  dispose(): Promise<void>;

  overrideRemoteCommand(
    command: RemoteCommand,
    handler: RemoteCommandHandler
  ): void;
  clearRemoteCommandOverride(command: RemoteCommand): void;
  onRemoteCommand(
    command: RemoteCommand,
    callback: RemoteCommandHandler
  ): () => void;

  clearCache(): Promise<void>;
  getCacheSize(): number;
  isCached(uri: string): boolean;
  setCacheEnabled(enabled: boolean): void;
  onCacheEvent(
    callback: (event: { uri: string; hit: boolean; bytes: number }) => void
  ): () => void;
  onPlaybackMetric(callback: (event: PlaybackMetricEvent) => void): () => void;
  /**
   * Fires when the current item finishes playing naturally (not on stop()
   * or skip). Returns an unsubscribe function.
   */
  onPlaybackEnded(callback: () => void): () => void;
  preload(items: MediaItemHybrid[]): void;
  setPreloadConfig(config: PreloadConfig): void;
  setPreloadEnabled(enabled: boolean): void;
  setBufferConfig(config: BufferConfig): void;

  setAdsController(controller: AdsController): void;
  clearAdsController(): void;
  getAdsController(): AdsController | undefined;

  setCastController(controller: CastControllerLike): void;
  clearCastController(): void;
  getCastController(): CastControllerLike | undefined;
}

type ReadyWaiter = {
  resolve: () => void;
  reject: (error: Error) => void;
};

function asError(error: unknown, fallback: string): Error {
  if (error instanceof Error) return error;
  return new Error(`${fallback} ${String(error)}`);
}

class AviationPlayerImpl implements AviationPlayer {
  readonly store: AviationStore;

  private sessionRef: AudioSessionHybrid | null = null;
  private engineRef: PlaybackEngineHybrid | null = null;
  private audioFocusHandle: AudioFocusHandle | null = null;
  private lifecycleState: PlayerLifecycleState = 'idle';
  private setupPromise: Promise<void> | null = null;
  private teardownPromise: Promise<void> | null = null;
  private sessionActivated = false;
  private readyWaiters: ReadyWaiter[] = [];
  private lastSetupError: Error | null = null;
  private autoDeactivateOnQueueEnd = true;
  private registeredPlugins: MediaPlugin[] = [];
  private nativeCallbackGeneration = 0;

  private readonly remoteCommands: ReturnType<typeof createRemoteCommandHub>;
  private readonly cast: ReturnType<typeof createCastWiring>;
  private readonly ads: ReturnType<typeof createAdsWiring>;

  constructor(
    readonly id: string,
    private readonly services: AviationServices,
    private readonly options: CreatePlayerOptions,
    private readonly onDisposed?: (player: AviationPlayerImpl) => void
  ) {
    this.store = createAviationStore(services.log);
    this.remoteCommands = createRemoteCommandHub(services.log);
    this.cast = createCastWiring(this.store, services.log);
    this.ads = createAdsWiring(this.store, services.log);
  }

  get state(): PlayerLifecycleState {
    return this.lifecycleState;
  }

  get engine(): PlaybackEngineHybrid {
    return this.getEngineOrThrow();
  }

  get session(): AudioSessionHybrid {
    if (!this.sessionRef) {
      throw new Error(`[Aviation:${this.id}] Player has no audio session.`);
    }
    return this.sessionRef;
  }

  private get log() {
    return this.services.log;
  }

  async setup(): Promise<void> {
    if (this.lifecycleState === 'ready') return;
    if (this.setupPromise) return this.setupPromise;
    if (this.lifecycleState !== 'idle' && this.lifecycleState !== 'failed') {
      throw new Error(
        `[Aviation:${this.id}] setup() is not valid from ${this.lifecycleState}.`
      );
    }

    this.lifecycleState = 'settingUp';
    this.lastSetupError = null;
    this.setupPromise = this.runSetup();

    try {
      await this.setupPromise;
    } finally {
      this.setupPromise = null;
    }
  }

  private async runSetup(): Promise<void> {
    const options = this.options;
    const audioConfig = options.audio ?? { category: 'playback' as const };
    const enabledCommands = options.enabledCommands ?? [
      'play',
      'pause',
      'nextTrack',
      'previousTrack',
      'skipForward',
      'skipBackward',
      'seekTo',
      'togglePlayPause',
    ];
    const skipIntervalMs = options.skipIntervalMs ?? 15000;
    const deferActivation = options.deferActivation ?? true;

    this.autoDeactivateOnQueueEnd = options.autoDeactivateOnQueueEnd ?? true;
    const registered: MediaPlugin[] = [];

    try {
      this.sessionRef = AudioSession.create(audioConfig);
      this.engineRef = PlaybackEngine.create();
      const session = this.sessionRef;
      const engine = this.engineRef;
      const generation = this.nextNativeCallbackGeneration();
      this.audioFocusHandle = this.services.audioFocus.createHandle({
        playerId: this.id,
        session,
        onActiveChanged: (active) => {
          if (this.sessionRef === session) {
            this.sessionActivated = active;
          }
        },
      });

      if (!deferActivation) {
        await this.activateSession();
      }

      engine.setAudioSession(session);
      engine.setEnabledCommands(enabledCommands);
      if (options.compactCommands) {
        engine.setCompactCommands(options.compactCommands);
      }
      engine.setSkipIntervalMs(skipIntervalMs);

      this.wireNativeCallbacks(engine, generation);
      this.remoteCommands.wire(engine, () =>
        this.isCurrentNativeCallback(engine, generation)
      );
      this.remoteCommands.applyPendingOverrides(engine);

      this.cast.wireAirPlayDetection(session, () =>
        this.isCurrentNativeCallback(engine, generation)
      );

      // Share the array reference so hasPlugin() sees plugins as they are
      // registered, including from a later plugin's setup().
      this.registeredPlugins = registered;
      const seen = new Set<string>();
      for (const plugin of options.plugins ?? []) {
        if (seen.has(plugin.name)) {
          this.log.warn('setup', `duplicate plugin '${plugin.name}' ignored`);
          continue;
        }
        seen.add(plugin.name);
        registered.push(plugin);
        const context = this.createPluginContext(engine);
        await plugin.setup(context);
      }

      if (options.queue) {
        await this.applyQueue(options.queue);
      }

      this.lifecycleState = 'ready';
      this.store.setReady();
      this.resolveReadyWaiters();
      this.log.info('setup', 'Aviation player initialized', {
        playerId: this.id,
        plugins: registered.map((p) => p.name),
      });
    } catch (e) {
      await this.cleanupFailedSetup(registered, e);
      throw e;
    }
  }

  private async cleanupFailedSetup(
    registered: MediaPlugin[],
    setupError: unknown
  ): Promise<void> {
    this.nextNativeCallbackGeneration();

    for (const plugin of [...registered].reverse()) {
      try {
        await plugin.teardown(this.createPluginContext(this.engineRef));
      } catch (teardownError) {
        this.log.warn(
          'setup',
          `plugin ${plugin.name} teardown after setup failure failed`,
          { error: teardownError }
        );
      }
    }

    if (this.engineRef) {
      try {
        await this.engineRef.stop();
      } catch (stopError) {
        this.log.warn('setup', 'engine stop after setup failure failed', {
          error: stopError,
        });
      }
      try {
        this.engineRef.release();
      } catch (releaseError) {
        this.log.warn('setup', 'engine release after setup failure failed', {
          error: releaseError,
        });
      }
    }

    await this.releaseAudioFocus(
      'setup',
      'session deactivate after setup failure failed'
    );

    this.lifecycleState = 'failed';
    this.lastSetupError = asError(
      setupError,
      `[Aviation:${this.id}] setup failed.`
    );
    this.engineRef = null;
    this.sessionRef = null;
    this.audioFocusHandle = null;
    this.sessionActivated = false;
    this.autoDeactivateOnQueueEnd = true;
    this.registeredPlugins = [];
    this.cast.releaseController();
    this.ads.releaseController();
    this.cast.resetState();
    this.ads.resetController();
    this.store.resetSnapshotsForSetupFailure();
    this.rejectReadyWaiters(this.lastSetupError);
  }

  async dispose(): Promise<void> {
    if (this.lifecycleState === 'disposed') return;
    if (this.teardownPromise) return this.teardownPromise;
    if (this.setupPromise) {
      await this.setupPromise.catch(() => {});
    }

    this.lifecycleState = 'tearingDown';
    this.teardownPromise = this.runDispose();

    try {
      await this.teardownPromise;
    } finally {
      this.teardownPromise = null;
      this.onDisposed?.(this);
    }
  }

  private async runDispose(): Promise<void> {
    this.nextNativeCallbackGeneration();

    const pluginErrors: Array<{ name: string; error: unknown }> = [];
    for (const plugin of [...this.registeredPlugins].reverse()) {
      try {
        await plugin.teardown(this.createPluginContext(this.engineRef));
      } catch (e) {
        this.log.warn('teardown', `plugin ${plugin.name} teardown failed`, {
          error: e,
        });
        pluginErrors.push({ name: plugin.name, error: e });
      }
    }

    this.registeredPlugins = [];
    this.cast.releaseController();
    this.ads.releaseController();

    if (this.engineRef) {
      try {
        await this.engineRef.stop();
      } catch (e) {
        this.log.warn('teardown', 'engine stop failed', { error: e });
      }
      try {
        this.engineRef.release();
      } catch (e) {
        this.log.warn('teardown', 'engine release failed', { error: e });
      }
    }

    await this.releaseAudioFocus('teardown', 'session deactivate failed');

    this.lifecycleState = 'disposed';
    this.lastSetupError = null;
    this.engineRef = null;
    this.sessionRef = null;
    this.audioFocusHandle = null;
    this.sessionActivated = false;
    this.autoDeactivateOnQueueEnd = true;
    this.remoteCommands.reset();
    this.cast.resetState();
    this.ads.resetController();
    this.store.reset();
    this.rejectReadyWaiters(
      new Error(`[Aviation:${this.id}] Player disposed before it became ready.`)
    );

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
  }

  onReady(): Promise<void> {
    if (this.lifecycleState === 'ready') return Promise.resolve();
    if (this.lifecycleState === 'failed') {
      return Promise.reject(
        this.lastSetupError ?? new Error(`[Aviation:${this.id}] setup failed.`)
      );
    }
    if (this.lifecycleState === 'disposed') {
      return Promise.reject(new Error(`[Aviation:${this.id}] disposed.`));
    }
    return new Promise<void>((resolve, reject) => {
      this.readyWaiters.push({ resolve, reject });
    });
  }

  tryGetEngine(): PlaybackEngineHybrid | undefined {
    return this.engineRef ?? undefined;
  }

  hasPlugin(name: string): boolean {
    return this.registeredPlugins.some((plugin) => plugin.name === name);
  }

  async setQueue(options: SetQueueOptions): Promise<void> {
    await this.applyQueue(options);
  }

  async activateSession(): Promise<void> {
    if (!this.audioFocusHandle) {
      throw new Error(`[Aviation:${this.id}] Player has no audio session.`);
    }
    await this.audioFocusHandle.request();
  }

  async deactivateSession(): Promise<void> {
    if (!this.audioFocusHandle) {
      throw new Error(`[Aviation:${this.id}] Player has no audio session.`);
    }
    await this.audioFocusHandle.release();
  }

  private async releaseAudioFocus(tag: string, message: string): Promise<void> {
    const handle = this.audioFocusHandle;
    if (!handle) {
      if (!this.sessionRef) return;
      try {
        await this.sessionRef.deactivate();
      } catch (e) {
        this.log.warn(tag, message, { error: e });
      }
      return;
    }

    try {
      await handle.dispose();
    } catch (e) {
      this.log.warn(tag, message, { error: e });
    }
  }

  overrideRemoteCommand(
    command: RemoteCommand,
    handler: RemoteCommandHandler
  ): void {
    this.remoteCommands.override(command, handler, this.engineRef ?? undefined);
  }

  clearRemoteCommandOverride(command: RemoteCommand): void {
    this.remoteCommands.clearOverride(command, this.engineRef ?? undefined);
  }

  onRemoteCommand(
    command: RemoteCommand,
    callback: RemoteCommandHandler
  ): () => void {
    return this.remoteCommands.observe(command, callback);
  }

  clearCache(): Promise<void> {
    this.log.debug('cache', 'clearing cache');
    return this.getEngineOrThrow().clearCache();
  }

  getCacheSize(): number {
    return this.getEngineOrThrow().getCacheSize();
  }

  isCached(uri: string): boolean {
    return this.getEngineOrThrow().isCached(uri);
  }

  setCacheEnabled(enabled: boolean): void {
    this.log.debug('cache', 'cache enabled changed', { enabled });
    this.getEngineOrThrow().setCacheEnabled(enabled);
  }

  onCacheEvent(
    callback: (event: { uri: string; hit: boolean; bytes: number }) => void
  ): () => void {
    return this.store.subscribeCacheEvent(() => {
      const evt = this.store.lastCacheEvent;
      if (evt) callback(evt);
    });
  }

  onPlaybackMetric(callback: (event: PlaybackMetricEvent) => void): () => void {
    return this.store.subscribePlaybackMetric(() => {
      const evt = this.store.lastPlaybackMetric;
      if (evt) callback(evt);
    });
  }

  onPlaybackEnded(callback: () => void): () => void {
    return this.store.subscribePlaybackEnded(callback);
  }

  preload(items: MediaItemHybrid[]): void {
    this.log.debug('preload', 'preloading items', { count: items.length });
    this.getEngineOrThrow().preload(items);
  }

  setPreloadConfig(config: PreloadConfig): void {
    this.getEngineOrThrow().setPreloadConfig(config);
  }

  setPreloadEnabled(enabled: boolean): void {
    this.log.debug('preload', 'preload enabled changed', { enabled });
    this.getEngineOrThrow().setPreloadEnabled(enabled);
  }

  setBufferConfig(config: BufferConfig): void {
    this.getEngineOrThrow().setBufferConfig(config);
  }

  setAdsController(controller: AdsController): void {
    this.ads.setController(controller);
  }

  clearAdsController(): void {
    this.ads.clearController();
  }

  getAdsController(): AdsController | undefined {
    return this.ads.getController();
  }

  setCastController(controller: CastControllerLike): void {
    this.cast.setController(controller, this.engineRef);
  }

  clearCastController(): void {
    this.cast.clearController();
  }

  getCastController(): CastControllerLike | undefined {
    return this.cast.getController();
  }

  private async applyQueue(options: SetQueueOptions): Promise<void> {
    const engine = this.getEngineOrThrow();
    const hybrids = options.items.map((item) =>
      isMediaItem(item) ? item : MediaItem.create(item)
    );
    engine.setQueue(hybrids);

    // autoPlay without startIndex starts from the beginning.
    const autoPlay = options.autoPlay ?? false;
    const index = options.startIndex ?? (autoPlay ? 0 : undefined);
    if (index === undefined) return;
    if (index < 0 || index >= hybrids.length) {
      this.log.warn('queue', 'startIndex out of range, ignoring', {
        index,
        length: hybrids.length,
      });
      return;
    }

    // The native skipToIndex primitive positions and loads the item, only
    // auto-playing when asked. The promise resolves on the loading -> ready
    // transition either way, so a non-autoplay queue settles in 'ready'
    // without the old pause-during-LOADING dance.
    await engine.skipToIndex(index, autoPlay);
  }

  private wireNativeCallbacks(
    engine: PlaybackEngineHybrid,
    generation: number
  ): void {
    engine.clearCallbacks();

    engine.onStateChange((state) => {
      if (!this.isCurrentNativeCallback(engine, generation)) return;

      if (
        !this.sessionActivated &&
        this.audioFocusHandle &&
        (state === 'loading' || state === 'playing' || state === 'buffering')
      ) {
        const handle = this.audioFocusHandle;
        this.sessionActivated = true;
        handle.request().catch((e) => {
          if (
            !this.isCurrentNativeCallback(engine, generation) ||
            this.audioFocusHandle !== handle
          ) {
            return;
          }

          this.sessionActivated = false;
          this.log.warn('engine', 'lazy audio session activation failed', {
            error: e,
          });
        });
      }

      this.store.setPlaybackState(state);
    });

    engine.onMediaPositionChange((position) => {
      if (!this.isCurrentNativeCallback(engine, generation)) return;
      this.store.setMediaPosition(position);
    });

    engine.onCurrentItemChange((item, source) => {
      if (!this.isCurrentNativeCallback(engine, generation)) return;

      const queueIndex = source === 'queue' ? engine.queueIndex : -1;
      this.store.setCurrentItem(item, source, queueIndex);
    });

    engine.onPlaybackMetric((event) => {
      if (!this.isCurrentNativeCallback(engine, generation)) return;
      this.store.setPlaybackMetric(event);
    });

    engine.onError((message, code) => {
      if (!this.isCurrentNativeCallback(engine, generation)) return;
      this.store.setError(message, code);
    });

    engine.onPlaybackEnded(() => {
      if (!this.isCurrentNativeCallback(engine, generation)) return;
      this.store.notifyPlaybackEnded();
    });

    engine.onQueueEnd(() => {
      if (!this.isCurrentNativeCallback(engine, generation)) return;

      this.store.notifyQueueEnd();

      if (
        this.autoDeactivateOnQueueEnd &&
        this.sessionActivated &&
        this.audioFocusHandle
      ) {
        const handle = this.audioFocusHandle;
        handle.release().catch((e) => {
          if (
            !this.isCurrentNativeCallback(engine, generation) ||
            this.audioFocusHandle !== handle
          ) {
            return;
          }

          this.log.warn('engine', 'auto session deactivation failed', {
            error: e,
          });
        });
      }
    });

    engine.onQueueChange(() => {
      if (!this.isCurrentNativeCallback(engine, generation)) return;
      this.store.notifyQueueChanged();
    });
  }

  private createPluginContext(
    engine: PlaybackEngineHybrid | null
  ): PluginContext {
    return {
      player: this,
      engine: engine ?? this.getEngineOrThrow(),
      store: this.store,
    };
  }

  private nextNativeCallbackGeneration(): number {
    this.nativeCallbackGeneration++;
    return this.nativeCallbackGeneration;
  }

  private isCurrentNativeCallback(
    engine: PlaybackEngineHybrid,
    generation: number
  ): boolean {
    return (
      this.engineRef === engine &&
      this.nativeCallbackGeneration === generation &&
      (this.lifecycleState === 'settingUp' || this.lifecycleState === 'ready')
    );
  }

  private getEngineOrThrow(): PlaybackEngineHybrid {
    if (!this.engineRef) {
      throw new Error(`[Aviation:${this.id}] Player is not ready.`);
    }
    return this.engineRef;
  }

  private resolveReadyWaiters(): void {
    for (const { resolve } of this.readyWaiters) resolve();
    this.readyWaiters = [];
  }

  private rejectReadyWaiters(error: Error): void {
    for (const { reject } of this.readyWaiters) reject(error);
    this.readyWaiters = [];
  }
}

class AviationImpl implements Aviation {
  private readonly players = new Map<string, AviationPlayerImpl>();
  private nextPlayerId = 1;

  constructor(private readonly services: AviationServices) {}

  async createPlayer(
    options: CreatePlayerOptions = {}
  ): Promise<AviationPlayer> {
    const id = options.id ?? `player-${this.nextPlayerId++}`;
    if (this.players.has(id)) {
      throw new Error(`[Aviation] Player '${id}' already exists.`);
    }

    const player = new AviationPlayerImpl(
      id,
      this.services,
      {
        ...options,
        id,
      },
      (disposedPlayer) => {
        if (this.players.get(disposedPlayer.id) === disposedPlayer) {
          this.players.delete(disposedPlayer.id);
        }
      }
    );
    this.players.set(id, player);
    try {
      await player.setup();
      return player;
    } catch (e) {
      this.players.delete(id);
      throw e;
    }
  }

  getPlayer(id: string): AviationPlayer | undefined {
    return this.players.get(id);
  }

  async disposePlayer(id: string): Promise<void> {
    const player = this.players.get(id);
    if (!player) return;
    this.players.delete(id);
    await player.dispose();
  }

  async dispose(): Promise<void> {
    const players = Array.from(this.players.values());
    this.players.clear();
    await Promise.all(players.map((player) => player.dispose()));
    await this.services.dispose();
  }
}

export function createAviation(options: CreateAviationOptions = {}): Aviation {
  const audioFocus = createAudioFocusArbiter({
    policy: options.audioFocusPolicy ?? 'exclusive',
  });
  const log = createAviationLogger({
    level: options.logLevel ?? 'none',
    logger: options.logger,
  });

  return new AviationImpl({
    audioFocus,
    log,
    dispose: () => audioFocus.dispose(),
  });
}
