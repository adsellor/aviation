/// <reference types="bun-types" />
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import React from 'react';
import type { AviationError as AviationErrorType } from '../errors';
import type { PluginContext } from '../plugins/MediaPlugin';

(globalThis as any).__DEV__ = false;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const TestRenderer = require('react-test-renderer') as any;
const { act } = TestRenderer;

type TestEngine = {
  engineId: string;
  state: string;
  queueIndex: number;
  queueCount: number;
  repeatMode: string;
  shuffleEnabled: boolean;
  queueItems: any[];
  currentItem: any;
  mediaPosition: { currentMs: number };
  playCalls: number;
  pauseCalls: number;
  callbacks: {
    state?: (state: string) => void;
    queueEnd?: () => void;
    queueChange?: () => void;
    playbackEnded?: () => void;
    remote?: (event: {
      command: string;
      positionMs?: number;
      intervalMs?: number;
    }) => void;
    domainEvent?: (event: unknown) => void;
  };
  setAudioSession: ReturnType<typeof mock>;
  setEnabledCommands: ReturnType<typeof mock>;
  setCompactCommands: ReturnType<typeof mock>;
  setSkipIntervalMs: ReturnType<typeof mock>;
  clearCallbacks: ReturnType<typeof mock>;
  onStateChange: ReturnType<typeof mock>;
  onMediaPositionChange: ReturnType<typeof mock>;
  onCurrentItemChange: ReturnType<typeof mock>;
  onPlaybackMetric: ReturnType<typeof mock>;
  onDomainEvent: ReturnType<typeof mock>;
  setInterruptionMode: ReturnType<typeof mock>;
  setBecomingNoisyBehavior: ReturnType<typeof mock>;
  onError: ReturnType<typeof mock>;
  onPlaybackEnded: ReturnType<typeof mock>;
  onQueueEnd: ReturnType<typeof mock>;
  onQueueChange: ReturnType<typeof mock>;
  onRemoteCommand: ReturnType<typeof mock>;
  overrideRemoteCommand: ReturnType<typeof mock>;
  clearRemoteCommandOverride: ReturnType<typeof mock>;
  setQueue: ReturnType<typeof mock>;
  skipToIndex: ReturnType<typeof mock>;
  pause: ReturnType<typeof mock>;
  play: ReturnType<typeof mock>;
  stop: ReturnType<typeof mock>;
  seekTo: ReturnType<typeof mock>;
  skipToNext: ReturnType<typeof mock>;
  skipToPrevious: ReturnType<typeof mock>;
  load: ReturnType<typeof mock>;
  loadAndPlay: ReturnType<typeof mock>;
  release: ReturnType<typeof mock>;
};

type TestSession = {
  activate: ReturnType<typeof mock>;
  deactivate: ReturnType<typeof mock>;
  onRouteChange: ReturnType<typeof mock>;
  routeChange?: (event: unknown) => void;
  routeListeners: Array<(event: unknown) => void>;
};

let createdEngines: TestEngine[] = [];
let createdSessions: TestSession[] = [];
let aviations: Array<{ dispose: () => Promise<void> }> = [];
let skipToIndexImpl: (
  engine: TestEngine,
  index: number,
  autoPlay: boolean
) => Promise<void>;
let activateImpl: (session: TestSession) => Promise<void>;
let deactivateImpl: (session: TestSession) => Promise<void>;

function createEngine(): TestEngine {
  const engineIndex = createdEngines.length + 1;
  const engine = {
    engineId: `engine-${engineIndex}`,
    state: 'idle',
    queueIndex: -1,
    queueCount: 0,
    repeatMode: 'off',
    shuffleEnabled: false,
    queueItems: [],
    currentItem: undefined,
    mediaPosition: { currentMs: 0 },
    playCalls: 0,
    pauseCalls: 0,
    callbacks: {
      state: undefined,
      playbackEnded: undefined,
      queueEnd: undefined,
      queueChange: undefined,
      remote: undefined,
      domainEvent: undefined,
    } as {
      state?: (state: string) => void;
      playbackEnded?: () => void;
      queueEnd?: () => void;
      queueChange?: () => void;
      remote?: (event: {
        command: string;
        positionMs?: number;
        intervalMs?: number;
      }) => void;
      domainEvent?: (event: unknown) => void;
    },
    setAudioSession: mock(() => {}),
    setEnabledCommands: mock(() => {}),
    setCompactCommands: mock(() => {}),
    setSkipIntervalMs: mock(() => {}),
    clearCallbacks: mock(() => {}),
    onStateChange: mock((callback: (state: string) => void) => {
      engine.callbacks.state = callback;
      return () => {
        if (engine.callbacks.state === callback) {
          engine.callbacks.state = undefined;
        }
      };
    }),
    onMediaPositionChange: mock(() => {}),
    onCurrentItemChange: mock(() => {}),
    onPlaybackMetric: mock(() => {}),
    onDomainEvent: mock((callback: (event: unknown) => void) => {
      engine.callbacks.domainEvent = callback;
    }),
    setInterruptionMode: mock(() => {}),
    setBecomingNoisyBehavior: mock(() => {}),
    onError: mock(() => {}),
    onPlaybackEnded: mock((callback: () => void) => {
      engine.callbacks.playbackEnded = callback;
    }),
    onQueueEnd: mock((callback: () => void) => {
      engine.callbacks.queueEnd = callback;
    }),
    onQueueChange: mock((callback: () => void) => {
      engine.callbacks.queueChange = callback;
    }),
    onRemoteCommand: mock(
      (
        callback: (event: {
          command: string;
          positionMs?: number;
          intervalMs?: number;
        }) => void
      ) => {
        engine.callbacks.remote = callback;
      }
    ),
    overrideRemoteCommand: mock(() => {}),
    clearRemoteCommandOverride: mock(() => {}),
    setQueue: mock((items: any[]) => {
      engine.queueItems = items;
      engine.queueCount = items.length;
    }),
    skipToIndex: mock((index: number, autoPlay: boolean) =>
      skipToIndexImpl(engine, index, autoPlay)
    ),
    pause: mock(async () => {
      engine.pauseCalls++;
    }),
    play: mock(async () => {
      engine.playCalls++;
    }),
    stop: mock(async () => {}),
    seekTo: mock(async () => {}),
    skipToNext: mock(async () => {}),
    skipToPrevious: mock(async () => {}),
    load: mock(async (item: any) => {
      engine.currentItem = item;
    }),
    loadAndPlay: mock(async (item: any) => {
      engine.currentItem = item;
      engine.playCalls++;
    }),
    release: mock(() => {}),
  } as TestEngine;

  createdEngines.push(engine);
  return engine;
}

function createSession(): TestSession {
  const session = {
    routeListeners: [] as Array<(event: unknown) => void>,
    activate: mock(() => activateImpl(session)),
    deactivate: mock(() => deactivateImpl(session)),
    onRouteChange: mock((cb: (event: unknown) => void) => {
      // Real sessions fan out; the mock must too, or later wires clobber
      // earlier ones exactly as they would against a single-slot sensor.
      session.routeListeners.push(cb);
      session.routeChange = (event) => {
        for (const listener of session.routeListeners.slice()) listener(event);
      };
    }),
  } as TestSession;

  createdSessions.push(session);
  return session;
}

function createAdsController() {
  const callbacks: {
    adBreakStarted?: (info: {
      breakIndex: number;
      breakTimeMs: number;
      totalAdsInBreak: number;
    }) => void;
  } = {};

  return {
    callbacks,
    release: mock(() => {}),
    configure: mock(() => {}),
    requestAd: mock(async () => {}),
    setAdTagUrl: mock(() => {}),
    addCuePoint: mock(() => {}),
    removeCuePoint: mock(() => {}),
    clearCuePoints: mock(() => {}),
    skipAd: mock(() => {}),
    pauseAd: mock(() => {}),
    resumeAd: mock(() => {}),
    onAdBreakStarted: mock((callback: typeof callbacks.adBreakStarted) => {
      callbacks.adBreakStarted = callback;
    }),
    onAdBreakEnded: mock(() => {}),
    onAdStarted: mock(() => {}),
    onAdCompleted: mock(() => {}),
    onAdProgress: mock(() => {}),
    onAdSkipped: mock(() => {}),
    onAdTapped: mock(() => {}),
    onAdError: mock(() => {}),
    onAllAdsCompleted: mock(() => {}),
  };
}

mock.module('react-native-nitro-modules', () => ({
  NitroModules: {
    createHybridObject: (name: string) => {
      if (name === 'PlaybackEngineFactory') {
        return {
          create: () => createEngine(),
        };
      }
      if (name === 'AudioSessionFactory') {
        return {
          create: () => createSession(),
          createDefault: () => createSession(),
        };
      }
      if (name === 'MediaItemFactory') {
        return {
          create: (config: { uri: string }) => ({
            ...config,
            dispose: mock(() => {}),
          }),
          fromUri: (uri: string) => ({
            uri,
            dispose: mock(() => {}),
          }),
        };
      }
      throw new Error(`Unexpected hybrid object: ${name}`);
    },
  },
}));

const { createAviation } = await import('../Aviation');
const { AviationError } = await import('../errors');
const { AviationProvider } = await import('../AviationContext');
const { useAviationReady } = await import('../hooks/useAviationReady');
const { useAdState } = await import('../hooks/useAdState');
const { useCastState } = await import('../hooks/useCastState');
const { usePlayback } = await import('../hooks/usePlayback');
const { usePlayer } = await import('../hooks/usePlayer');
const { usePlayerActions } = await import('../hooks/usePlayerActions');
const { useQueueState } = await import('../hooks/useQueueState');

function createTestAviation() {
  const aviation = createAviation();
  aviations.push(aviation);
  return aviation;
}

function engineAt(index: number): TestEngine {
  const engine = createdEngines[index];
  if (!engine) throw new Error(`Expected test engine at index ${index}`);
  return engine;
}

function sessionAt(index: number): TestSession {
  const session = createdSessions[index];
  if (!session) throw new Error(`Expected test session at index ${index}`);
  return session;
}

beforeEach(() => {
  createdEngines = [];
  createdSessions = [];
  aviations = [];
  skipToIndexImpl = async (engine, index) => {
    engine.queueIndex = index;
  };
  activateImpl = async () => {};
  deactivateImpl = async () => {};
});

afterEach(async () => {
  await Promise.all(aviations.map((aviation) => aviation.dispose()));
});

describe('Aviation', () => {
  it('creates independent players with separate engines and stores', async () => {
    const aviation = createTestAviation();

    const first = await aviation.createPlayer({ id: 'first' });
    const second = await aviation.createPlayer({ id: 'second' });

    expect(first.engine).toBe(engineAt(0) as any);
    expect(second.engine).toBe(engineAt(1) as any);
    expect(first.engine).not.toBe(second.engine);
    expect(first.store).not.toBe(second.store);

    const firstListener = mock(() => {});
    const secondListener = mock(() => {});
    first.store.subscribeState(firstListener);
    second.store.subscribeState(secondListener);

    engineAt(0).callbacks.state?.('playing');
    await Promise.resolve();

    expect(first.store.playbackState).toBe('playing');
    expect(second.store.playbackState).toBe('idle');
    expect(firstListener).toHaveBeenCalledTimes(1);
    expect(secondListener).toHaveBeenCalledTimes(0);
  });

  it('rejects duplicate live player ids with a typed AviationError', async () => {
    const aviation = createTestAviation();

    await aviation.createPlayer({ id: 'main' });

    const err = await aviation.createPlayer({ id: 'main' }).then(
      () => null,
      (e) => e
    );
    expect(err).toBeInstanceOf(AviationError);
    expect((err as AviationErrorType).code).toBe('PLAYER_EXISTS');
    expect((err as AviationErrorType).message).toContain(
      "Player 'main' already exists"
    );
  });

  it('unregisters players disposed directly', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });

    await player.dispose();

    expect(aviation.getPlayer('main')).toBeUndefined();

    const replacement = await aviation.createPlayer({ id: 'main' });
    expect(replacement.engine).toBe(engineAt(1) as any);
  });

  it('removes a failed player and releases native resources', async () => {
    const aviation = createTestAviation();
    skipToIndexImpl = async () => {
      throw new Error('load failed');
    };

    await expect(
      aviation.createPlayer({
        id: 'broken',
        queue: {
          items: [{ uri: 'broken.mp3', mediaType: 'audioOnDemand' }],
          startIndex: 0,
        },
      })
    ).rejects.toThrow('load failed');

    expect(aviation.getPlayer('broken')).toBeUndefined();
    expect(engineAt(0).release).toHaveBeenCalledTimes(1);
    expect(sessionAt(0).deactivate).toHaveBeenCalledTimes(0);
  });

  it('isolates a non-critical plugin whose setup throws', async () => {
    const aviation = createTestAviation();
    const setupError = new Error('plugin failed');
    const plugin = {
      name: 'failing-plugin',
      setup: mock(() => {
        throw setupError;
      }),
      teardown: mock(() => {}),
    };

    const player = await aviation.createPlayer({
      id: 'main',
      plugins: [plugin],
    });

    expect(plugin.setup).toHaveBeenCalledTimes(1);
    const setupCalls = plugin.setup.mock.calls as unknown as Array<[any]>;
    expect(setupCalls[0]?.[0].player.id).toBe('main');
    expect(plugin.teardown).toHaveBeenCalledTimes(1);

    expect(player.state).toBe('ready');
    expect(player.hasPlugin('failing-plugin')).toBe(false);
    expect(player.getPluginStatus('failing-plugin')).toBe('failed');
    expect(engineAt(0).release).toHaveBeenCalledTimes(0);
  });

  it('aborts setup when a critical plugin throws', async () => {
    const aviation = createTestAviation();
    const setupError = new Error('critical plugin failed');
    const plugin = {
      name: 'critical-plugin',
      critical: true,
      setup: mock(() => {
        throw setupError;
      }),
      teardown: mock(() => {}),
    };

    await expect(
      aviation.createPlayer({ id: 'main', plugins: [plugin] })
    ).rejects.toThrow('critical plugin failed');

    expect(plugin.setup).toHaveBeenCalledTimes(1);
    expect(plugin.teardown).toHaveBeenCalledTimes(1);
    expect(engineAt(0).release).toHaveBeenCalledTimes(1);
  });

  it('keeps earlier plugins when a later non-critical plugin fails', async () => {
    const aviation = createTestAviation();
    const events: string[] = [];
    const first = {
      name: 'first',
      setup: mock(() => {}),
      teardown: mock(() => {
        events.push('first');
      }),
    };
    const failing = {
      name: 'failing',
      setup: mock(() => {
        throw new Error('nope');
      }),
      teardown: mock(() => {
        events.push('failing');
      }),
    };
    const last = {
      name: 'last',
      setup: mock(
        ({ player }: { player: { hasPlugin(n: string): boolean } }) => {
          if (!player.hasPlugin('first')) events.push('lost-first');
        }
      ),
      teardown: mock(() => {
        events.push('last');
      }),
    };

    const player = await aviation.createPlayer({
      id: 'main',
      plugins: [first, failing, last],
    });

    expect(player.hasPlugin('first')).toBe(true);
    expect(player.hasPlugin('last')).toBe(true);
    expect(events).toEqual(['failing']);

    await player.dispose();

    // Reverse install order; the failed plugin was torn down at failure time.
    expect(events).toEqual(['failing', 'last', 'first']);
    expect(player.getPluginStatus('first')).toBe('absent');
    expect(player.getPluginStatus('failing')).toBe('absent');
  });

  it('delivers every domain event losslessly to onDomainEvent', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    const types: string[] = [];

    player.onDomainEvent(undefined, (event) => types.push(event.type));

    const emit = engineAt(0).callbacks.domainEvent!;
    emit({ type: 'cacheHit', uri: 'a', bytes: 1 });
    emit({ type: 'cacheHit', uri: 'b', bytes: 2 });
    emit({ type: 'cacheMiss', uri: 'c' });

    expect(types).toEqual(['cacheHit', 'cacheHit', 'cacheMiss']);
  });

  it('filters onDomainEvent by type and unsubscribes cleanly', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    const events: string[] = [];

    const unsubscribe = player.onDomainEvent('adStarted', (event) =>
      events.push(event.type)
    );
    const emit = engineAt(0).callbacks.domainEvent!;
    emit({ type: 'adBreakStarted' });
    emit({ type: 'adStarted' });

    expect(events).toEqual(['adStarted']);

    unsubscribe();
    emit({ type: 'adStarted' });
    expect(events).toEqual(['adStarted']);
  });

  it('lets plugins observe ad events through the store channel alone', async () => {
    const aviation = createTestAviation();
    const seen: string[] = [];
    const plugin = {
      name: 'ad-telemetry',
      setup(context: PluginContext) {
        context.store.subscribeDomainEvent((event) => {
          if (event.type.startsWith('ad')) seen.push(event.type);
        });
      },
      teardown() {},
    };

    await aviation.createPlayer({ id: 'main', plugins: [plugin] });

    engineAt(0).callbacks.domainEvent!({ type: 'adStarted' });
    engineAt(0).callbacks.domainEvent!({ type: 'stateChanged' });

    expect(seen).toEqual(['adStarted']);
  });

  it('exposes a domain vocabulary that matches the C header', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');

    // Path is relative to packages/core/src/__tests__.
    const headerPath = join(
      import.meta.dir,
      '..',
      '..',
      'cpp',
      'core',
      'aviation_types.h'
    );
    const header = readFileSync(headerPath, 'utf8');
    const blockBody = header.match(
      /typedef enum \{([^]*?)\} AviationDomainEventType;/
    )?.[1];
    if (!blockBody)
      throw new Error('AviationDomainEventType missing from header');

    const ordinals = [
      ...blockBody.matchAll(/AVIATION_EVT_([A-Z_]+)\s*=\s*(\d+)/g),
    ].map(([, name, value]) => ({ name, value: Number(value) }));

    // Core event ordinals, in order. Feature telemetry (ads/cache/preload/
    // ttff) rides under EXTENSION and is decoded per code — its JS names are
    // pinned by the extension tests in crossLanguageParity.test.ts.
    const jsNames = [
      'stateChanged',
      'positionUpdated',
      'bufferingStarted',
      'bufferingEnded',
      'currentItemChanged',
      'playbackEnded',
      'queueEnd',
      'queueItemChanged',
      'errorOccurred',
      'rateChanged',
      'volumeChanged',
      'mutedChanged',
      'bitrateChanged',
      'interruption',
      null, // EXTENSION — no direct JS name
    ];

    expect(ordinals.map((_, i) => i)).toEqual(
      ordinals.map(({ value }) => value)
    );
    expect(ordinals.length).toBe(jsNames.length);
  });

  it('applies interruptionMode from options and runtime changes', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({
      id: 'main',
      interruptionMode: 'pause',
    });

    expect(engineAt(0).setInterruptionMode).toHaveBeenCalledWith('pause');

    player.setInterruptionMode('ignore');
    expect(engineAt(0).setInterruptionMode).toHaveBeenLastCalledWith('ignore');
  });

  it('defaults becoming-noisy to pause unless ignored', async () => {
    const aviation = createTestAviation();
    await aviation.createPlayer({ id: 'a' });
    expect(engineAt(0).setBecomingNoisyBehavior).toHaveBeenCalledWith('pause');

    await aviation.createPlayer({ id: 'b', becomingNoisyBehavior: 'ignore' });
    expect(engineAt(1).setBecomingNoisyBehavior).toHaveBeenCalledWith('ignore');
  });

  it('detects AirPlay structurally regardless of port name', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    const session = sessionAt(0);
    let latest: any;
    let renderer: any;

    function Probe() {
      latest = useCastState(player);
      return null;
    }
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(Probe));
    });

    // Localized / nonstandard port names must not matter.
    await act(async () => {
      session.routeChange!({
        reason: 'newDeviceAvailable',
        output: { portType: 'airplay', name: 'Wohnzimmer Fernseher' },
      });
      await Promise.resolve();
    });
    expect(latest.isConnected).toBe(true);
    expect(latest.device?.type).toBe('airplay');

    // A non-AirPlay arrival must not flip presence on.
    await act(async () => {
      session.routeChange!({
        reason: 'oldDeviceUnavailable',
        removedOutput: { portType: 'headphones', name: 'Kopfhörer' },
      });
      await Promise.resolve();
    });
    expect(latest.device?.type).toBe('airplay');

    await act(async () => {
      renderer?.unmount();
    });
  });

  it('records route changes into the store losslessly', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    const seen: string[] = [];

    const unsubscribe = player.store.subscribeRouteChange((event) =>
      seen.push(`${event.reason}:${event.removedOutput?.portType ?? '-'}`)
    );

    sessionAt(0).routeChange!({
      reason: 'oldDeviceUnavailable',
      removedOutput: { portType: 'bluetooth' },
    });
    sessionAt(0).routeChange!({
      reason: 'newDeviceAvailable',
      output: { portType: 'speaker' },
    });

    expect(seen).toEqual([
      'oldDeviceUnavailable:bluetooth',
      'newDeviceAvailable:-',
    ]);
    unsubscribe();
    expect(player.store.lastRouteChange?.reason).toBe('newDeviceAvailable');
  });

  it('delivers interruption events with their policy payload', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    const events: Array<Record<string, unknown>> = [];

    player.onDomainEvent('interruption', (event) =>
      events.push(event as unknown as Record<string, unknown>)
    );

    const emit = engineAt(0).callbacks.domainEvent!;
    emit({
      type: 'interruption',
      began: true,
      shouldResume: false,
      resumePolicy: 'resume',
    });
    emit({ type: 'stateChanged' });
    emit({
      type: 'interruption',
      began: false,
      shouldResume: true,
      resumePolicy: 'resume',
    });

    expect(events).toEqual([
      {
        type: 'interruption',
        began: true,
        shouldResume: false,
        resumePolicy: 'resume',
      },
      {
        type: 'interruption',
        began: false,
        shouldResume: true,
        resumePolicy: 'resume',
      },
    ]);
  });

  it('disposes all registered players', async () => {
    const aviation = createTestAviation();

    await aviation.createPlayer({ id: 'one' });
    await aviation.createPlayer({ id: 'two' });
    await aviation.dispose();

    expect(engineAt(0).release).toHaveBeenCalledTimes(1);
    expect(engineAt(1).release).toHaveBeenCalledTimes(1);
    expect(aviation.getPlayer('one')).toBeUndefined();
    expect(aviation.getPlayer('two')).toBeUndefined();
  });

  it('tears down plugins before releasing the engine', async () => {
    const aviation = createTestAviation();
    const events: string[] = [];
    const plugin = {
      name: 'order-plugin',
      setup: mock(() => {}),
      teardown: mock(() => {
        events.push(
          engineAt(0).release.mock.calls.length === 0 ? 'before' : 'after'
        );
      }),
    };

    await aviation.createPlayer({ id: 'main', plugins: [plugin] });
    await aviation.disposePlayer('main');

    expect(events).toEqual(['before']);
    expect(engineAt(0).release).toHaveBeenCalledTimes(1);
  });

  it('arbitrates audio focus inside the Aviation instance', async () => {
    const aviation = createTestAviation();
    const first = await aviation.createPlayer({ id: 'first' });
    const second = await aviation.createPlayer({ id: 'second' });

    await first.activateSession();

    expect(sessionAt(0).activate).toHaveBeenCalledTimes(1);
    expect(sessionAt(0).deactivate).toHaveBeenCalledTimes(0);

    await second.activateSession();

    expect(sessionAt(0).deactivate).toHaveBeenCalledTimes(1);
    expect(sessionAt(1).activate).toHaveBeenCalledTimes(1);

    await first.activateSession();

    expect(sessionAt(1).deactivate).toHaveBeenCalledTimes(1);
    expect(sessionAt(0).activate).toHaveBeenCalledTimes(2);
  });

  it('supports opt-in audio mixing without exposing handles to players', async () => {
    const aviation = createAviation({ audioFocusPolicy: 'mixWithOthers' });
    aviations.push(aviation);
    const first = await aviation.createPlayer({ id: 'first' });
    const second = await aviation.createPlayer({ id: 'second' });

    await first.activateSession();
    await second.activateSession();

    expect(sessionAt(0).activate).toHaveBeenCalledTimes(1);
    expect(sessionAt(1).activate).toHaveBeenCalledTimes(1);
    expect(sessionAt(0).deactivate).toHaveBeenCalledTimes(0);
  });

  it('keeps mixed audio active until the last active player releases', async () => {
    const aviation = createAviation({ audioFocusPolicy: 'mixWithOthers' });
    aviations.push(aviation);
    const first = await aviation.createPlayer({ id: 'first' });
    const second = await aviation.createPlayer({ id: 'second' });

    await first.activateSession();
    await second.activateSession();
    await first.deactivateSession();

    expect(sessionAt(0).deactivate).toHaveBeenCalledTimes(0);
    expect(sessionAt(1).deactivate).toHaveBeenCalledTimes(0);

    await second.deactivateSession();

    expect(sessionAt(0).deactivate).toHaveBeenCalledTimes(1);
    expect(sessionAt(1).deactivate).toHaveBeenCalledTimes(1);
  });
});

describe('queue application', () => {
  const items = [
    { uri: 'https://example.com/a.mp3', mediaType: 'audioOnDemand' as const },
    { uri: 'https://example.com/b.mp3', mediaType: 'audioOnDemand' as const },
  ];

  it('plays from index 0 when autoPlay is set without startIndex', async () => {
    const aviation = createTestAviation();
    await aviation.createPlayer({
      queue: { items, autoPlay: true },
    });

    const engine = engineAt(0);
    expect(engine.skipToIndex).toHaveBeenCalledWith(0, true);
    expect(engine.pauseCalls).toBe(0);
  });

  it('plays from the given startIndex when autoPlay is set', async () => {
    const aviation = createTestAviation();
    await aviation.createPlayer({
      queue: { items, startIndex: 1, autoPlay: true },
    });

    const engine = engineAt(0);
    expect(engine.skipToIndex).toHaveBeenCalledWith(1, true);
    expect(engine.pauseCalls).toBe(0);
  });

  it('does not position the queue when neither autoPlay nor startIndex is given', async () => {
    const aviation = createTestAviation();
    await aviation.createPlayer({
      queue: { items },
    });

    const engine = engineAt(0);
    expect(engine.setQueue).toHaveBeenCalledTimes(1);
    expect(engine.skipToIndex).not.toHaveBeenCalled();
    expect(engine.pauseCalls).toBe(0);
  });

  it('positions without playing via skipToIndex(autoPlay=false) — no pause dance', async () => {
    let resolveSkip: (() => void) | undefined;
    skipToIndexImpl = (engine, index) =>
      new Promise<void>((resolve) => {
        resolveSkip = () => {
          engine.queueIndex = index;
          resolve();
        };
      });

    const aviation = createTestAviation();
    const creation = aviation.createPlayer({
      queue: { items, startIndex: 1 },
    });

    // The native primitive handles "position without playing" directly: it is
    // asked with autoPlay=false and no pause() is issued.
    const engine = engineAt(0);
    expect(engine.skipToIndex).toHaveBeenCalledWith(1, false);
    expect(engine.pauseCalls).toBe(0);
    expect(resolveSkip).toBeDefined();

    resolveSkip!();
    await creation;
    expect(engine.playCalls).toBe(0);
  });
});

describe('playback ended events', () => {
  it('delivers playbackEnded to player subscribers and ignores stale callbacks after disposal', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    const engine = engineAt(0);

    let endedCount = 0;
    player.onPlaybackEnded(() => {
      endedCount++;
    });

    engine.callbacks.playbackEnded?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(endedCount).toBe(1);

    const staleCallback = engine.callbacks.playbackEnded!;
    await player.dispose();
    staleCallback();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(endedCount).toBe(1);
  });

  it('stops delivering after unsubscribe', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    const engine = engineAt(0);

    let endedCount = 0;
    const unsubscribe = player.onPlaybackEnded(() => {
      endedCount++;
    });
    unsubscribe();

    engine.callbacks.playbackEnded?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(endedCount).toBe(0);
  });
});

describe('player plugins', () => {
  it('reports installed plugins via hasPlugin', async () => {
    const aviation = createTestAviation();
    const plugin = {
      name: 'video',
      setup: mock(() => {}),
      teardown: mock(() => {}),
    };
    const player = await aviation.createPlayer({ plugins: [plugin] });

    expect(player.hasPlugin('video')).toBe(true);
    expect(player.hasPlugin('cast')).toBe(false);

    await player.dispose();
    expect(player.hasPlugin('video')).toBe(false);
  });

  it('exposes earlier plugins to later plugin setup via hasPlugin', async () => {
    const aviation = createTestAviation();
    const observed: boolean[] = [];
    const audio = {
      name: 'audio',
      setup: mock(() => {}),
      teardown: mock(() => {}),
    };
    const probe = {
      name: 'probe',
      setup: mock(
        ({ player }: { player: { hasPlugin(n: string): boolean } }) => {
          observed.push(player.hasPlugin('audio'), player.hasPlugin('probe'));
        }
      ),
      teardown: mock(() => {}),
    };

    await aviation.createPlayer({ plugins: [audio, probe] });
    expect(observed).toEqual([true, true]);
  });
});

describe('player-scoped controller registries', () => {
  it('clears ad state and ignores stale ad callbacks after clearing the controller', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    let latestIsPlayingAd: boolean | undefined;
    let renderer: any;

    function Probe() {
      latestIsPlayingAd = useAdState(player).isPlayingAd;
      return null;
    }

    await act(async () => {
      renderer = TestRenderer.create(React.createElement(Probe));
    });

    const controller = createAdsController();
    player.setAdsController(controller as any);
    const staleAdBreakStartedCallback = controller.callbacks.adBreakStarted!;

    await act(async () => {
      staleAdBreakStartedCallback({
        breakIndex: 0,
        breakTimeMs: 0,
        totalAdsInBreak: 1,
      });
      await Promise.resolve();
    });

    expect(latestIsPlayingAd).toBe(true);

    await act(async () => {
      player.clearAdsController();
      await Promise.resolve();
    });

    expect(latestIsPlayingAd).toBe(false);

    await act(async () => {
      staleAdBreakStartedCallback({
        breakIndex: 0,
        breakTimeMs: 0,
        totalAdsInBreak: 1,
      });
      await Promise.resolve();
    });

    expect(latestIsPlayingAd).toBe(false);

    await act(async () => {
      renderer?.unmount();
    });
  });

  it('keeps an AirPlay route and a Cast session from clobbering each other', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    const session = sessionAt(0);
    let latest: any;
    let renderer: any;

    function Probe() {
      latest = useCastState(player);
      return null;
    }

    await act(async () => {
      renderer = TestRenderer.create(React.createElement(Probe));
    });

    // A route change puts audio on AirPlay. The local engine still plays.
    await act(async () => {
      session.routeChange!({
        reason: 'newDeviceAvailable',
        output: { portType: 'airplay', name: 'AirPort Express' },
      });
      await Promise.resolve();
    });

    expect(latest.isConnected).toBe(true);
    expect(latest.device?.type).toBe('airplay');

    // An output claims playback on top: it owns transport, so it wins.
    const output = player.registerOutput('cast');
    await act(async () => {
      output.claim({ name: 'Living Room', type: 'chromecast' });
      await Promise.resolve();
    });

    expect(latest.device?.type).toBe('chromecast');

    // The AirPlay route drops. This used to write the shared state pair and
    // report disconnected mid-session; the session must survive it.
    await act(async () => {
      session.routeChange!({
        reason: 'oldDeviceUnavailable',
        removedOutput: { portType: 'airplay', name: 'AirPort Express' },
      });
      await Promise.resolve();
    });

    expect(latest.isConnected).toBe(true);
    expect(latest.device?.type).toBe('chromecast');

    // Only the output releasing disconnects.
    await act(async () => {
      output.release();
      await Promise.resolve();
    });

    expect(latest.isConnected).toBe(false);

    await act(async () => {
      renderer?.unmount();
    });
  });

  it('sends transport to the engine even when an output owns playback', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    const engine = engineAt(0);

    const output = player.registerOutput('cast');
    output.claim({ name: 'Living Room', type: 'chromecast' });

    const pausesBefore = engine.pause.mock.calls.length;
    await player.pause();
    await player.stop();
    await player.seekTo(5_000);

    // Routing happens in the engine's command dispatch, which redirects to the
    // installed playback output natively. Short-circuiting in JS would bypass
    // the coordinator, and the state machine would stop being authoritative for
    // app-driven commands while staying authoritative for notification ones.
    expect(engine.pause.mock.calls.length).toBe(pausesBefore + 1);
    expect(engine.stop).toHaveBeenCalledTimes(1);
    expect(engine.seekTo).toHaveBeenCalledWith(5_000);
  });

  it('ignores a disposed output that keeps publishing', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    let latestIsConnected: boolean | undefined;
    let renderer: any;

    function Probe() {
      latestIsConnected = useCastState(player).isConnected;
      return null;
    }

    await act(async () => {
      renderer = TestRenderer.create(React.createElement(Probe));
    });

    const output = player.registerOutput('cast');
    await act(async () => {
      output.claim({ name: 'Living Room', type: 'chromecast' });
      await Promise.resolve();
    });

    expect(latestIsConnected).toBe(true);

    // Disposing releases the claim on the way out.
    await act(async () => {
      output.dispose();
      await Promise.resolve();
    });

    expect(latestIsConnected).toBe(false);

    // A native callback can outlive teardown and fire against a dead handle.
    // It must not resurrect a session that is over.
    await act(async () => {
      output.claim({ name: 'Living Room', type: 'chromecast' });
      await Promise.resolve();
    });

    expect(latestIsConnected).toBe(false);

    await act(async () => {
      renderer?.unmount();
    });
  });

  it('keeps a replaced output from publishing over its successor', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });

    const first = player.registerOutput('cast');
    const second = player.registerOutput('cast');
    second.claim({ name: 'Kitchen', type: 'chromecast' });

    // The superseded handle must be inert, not merely last-writer-wins.
    first.release();
    expect(player.store.getCastStateSnapshot().device?.name).toBe('Kitchen');

    first.claim({ name: 'Bedroom', type: 'chromecast' });
    expect(player.store.getCastStateSnapshot().device?.name).toBe('Kitchen');
  });
});

describe('player-scoped remote commands', () => {
  it('routes remote commands to the owning player and ignores stale callbacks after disposal', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    const events: string[] = [];

    const unsubscribe = player.onRemoteCommand('pause', (event) => {
      events.push(event.command);
    });
    const staleRemoteCommandCallback = engineAt(0).callbacks.remote!;

    staleRemoteCommandCallback({ command: 'pause' });
    expect(events).toEqual(['pause']);

    await aviation.disposePlayer('main');

    staleRemoteCommandCallback({ command: 'pause' });
    expect(events).toEqual(['pause']);

    unsubscribe();
  });

  it('applies command overrides to the player engine', async () => {
    const aviation = createTestAviation();
    const handler = mock(() => {});
    const player = await aviation.createPlayer({ id: 'main' });

    player.overrideRemoteCommand('nextTrack', handler);

    expect(engineAt(0).overrideRemoteCommand).toHaveBeenCalledWith('nextTrack');
  });
});

describe('React hooks', () => {
  it('uses the provider player for actions and combined player state', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    let actions: ReturnType<typeof usePlayerActions> | undefined;
    let combined: ReturnType<typeof usePlayer> | undefined;
    let renderer: any;

    function Probe() {
      actions = usePlayerActions();
      combined = usePlayer();
      return null;
    }

    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(
          AviationProvider,
          { player },
          React.createElement(Probe)
        )
      );
    });

    await actions!.play();

    expect(engineAt(0).playCalls).toBe(1);
    expect(combined!.engine).toBe(engineAt(0) as any);

    await act(async () => {
      renderer?.unmount();
    });
  });

  it('tracks readiness when a player is disposed', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    let isReady: boolean | undefined;
    let renderer: any;

    function Probe() {
      isReady = useAviationReady(player);
      return null;
    }

    await act(async () => {
      renderer = TestRenderer.create(React.createElement(Probe));
    });

    expect(isReady).toBe(true);

    await act(async () => {
      await aviation.disposePlayer('main');
    });

    expect(isReady).toBe(false);

    await act(async () => {
      renderer?.unmount();
    });
  });

  it('ignores native callbacks from an engine after player disposal', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    const staleStateCallback = engineAt(0).callbacks.state!;
    let latestState: string | undefined;
    let renderer: any;

    function Probe() {
      latestState = usePlayback(player).state;
      return null;
    }

    await act(async () => {
      renderer = TestRenderer.create(React.createElement(Probe));
    });

    await act(async () => {
      staleStateCallback('playing');
      await Promise.resolve();
    });

    expect(latestState).toBe('playing');

    await act(async () => {
      await aviation.disposePlayer('main');
    });

    expect(latestState).toBe('idle');

    await act(async () => {
      staleStateCallback('playing');
      await Promise.resolve();
    });

    expect(latestState).toBe('idle');

    await act(async () => {
      renderer?.unmount();
    });
  });

  it('refreshes queue items for the selected player only', async () => {
    const aviation = createTestAviation();
    const first = await aviation.createPlayer({ id: 'first' });
    const second = await aviation.createPlayer({ id: 'second' });
    engineAt(0).queueItems = [{ uri: 'one.mp3' }];
    engineAt(0).queueCount = 1;
    engineAt(1).queueItems = [{ uri: 'two.mp3' }];
    engineAt(1).queueCount = 1;
    let firstItems: any[] | undefined;
    let secondItems: any[] | undefined;
    let renderer: any;

    function Probe() {
      firstItems = useQueueState(first).items;
      secondItems = useQueueState(second).items;
      return null;
    }

    await act(async () => {
      renderer = TestRenderer.create(React.createElement(Probe));
    });

    expect(firstItems?.[0]?.uri).toBe('one.mp3');
    expect(secondItems?.[0]?.uri).toBe('two.mp3');

    engineAt(0).queueItems = [{ uri: 'updated.mp3' }];
    await act(async () => {
      engineAt(0).callbacks.queueChange?.();
      await Promise.resolve();
    });

    expect(firstItems?.[0]?.uri).toBe('updated.mp3');
    expect(secondItems?.[0]?.uri).toBe('two.mp3');

    await act(async () => {
      renderer?.unmount();
    });
  });
});

describe('post-dispose tolerance', () => {
  it('resolves transport commands as no-ops without touching the released engine', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    const engine = engineAt(0);
    const playsBefore = engine.playCalls;
    const loadsBefore = engine.load.mock.calls.length;

    await player.dispose();

    await expect(player.play()).resolves.toBeUndefined();
    await expect(player.pause()).resolves.toBeUndefined();
    await expect(player.stop()).resolves.toBeUndefined();
    await expect(player.seekTo(1_000)).resolves.toBeUndefined();
    await expect(player.skipToNext()).resolves.toBeUndefined();
    await expect(player.skipToPrevious()).resolves.toBeUndefined();
    await expect(player.skipToIndex(0)).resolves.toBeUndefined();
    await expect(
      player.load({ uri: 'x.mp3', mediaType: 'audioOnDemand' })
    ).resolves.toBeUndefined();
    await expect(player.setQueue({ items: [] })).resolves.toBeUndefined();

    expect(engine.playCalls).toBe(playsBefore);
    expect(engine.load.mock.calls.length).toBe(loadsBefore);
    expect(engine.setQueue).not.toHaveBeenCalled();
  });

  it('returns neutral values from cache reads and resolves session calls', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    await player.dispose();

    expect(player.getCacheSize()).toBe(0);
    expect(player.isCached('https://example.com/a.mp3')).toBe(false);
    await expect(player.clearCache()).resolves.toBeUndefined();
    await expect(player.activateSession()).resolves.toBeUndefined();
    await expect(player.deactivateSession()).resolves.toBeUndefined();
  });

  it('keeps the raw engine escape hatch throwing after disposal', async () => {
    const aviation = createTestAviation();
    const player = await aviation.createPlayer({ id: 'main' });
    await player.dispose();

    const getEngine = () => player.engine;
    expect(getEngine).toThrow(AviationError);
    try {
      getEngine();
    } catch (e) {
      expect((e as AviationErrorType).code).toBe('NOT_READY');
    }
  });
});
