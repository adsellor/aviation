/// <reference types="bun-types" />
import { beforeEach, describe, expect, it, mock } from 'bun:test';

let startDiscoveryImpl: (controller: any) => void;
let bindToEngineImpl: (controller: any) => void;
let createdControllers: any[] = [];
let createdHandles: any[] = [];

function createCastController() {
  const controller = {
    startDiscovery: mock(() => startDiscoveryImpl(controller)),
    stopDiscovery: mock(() => {}),
    disconnect: mock(() => {}),
    release: mock(() => {}),
    bindToEngine: mock(() => bindToEngineImpl(controller)),
    unbindFromEngine: mock(() => {}),
    deviceName: 'Living Room',
    currentPositionMs: 0,
    loadQueue: mock(async () => {}),
    onSessionStarted: mock(() => {}),
    onSessionEnded: mock(() => {}),
    onDisconnected: mock(() => {}),
    onQueueItemChanged: mock(() => {}),
  };
  createdControllers.push(controller);
  return controller;
}

function createOutputHandle() {
  const handle = {
    claim: mock(() => {}),
    release: mock(() => {}),
    publishQueueIndex: mock(() => {}),
    dispose: mock(() => {}),
  };
  createdHandles.push(handle);
  return handle;
}

const castFactory = {
  createCastController: mock(() => createCastController()),
};

const player = {
  engine: { engineId: 'engine-1' },
  registerOutput: mock(() => createOutputHandle()),
};

mock.module('react-native-nitro-modules', () => ({
  NitroModules: {
    createHybridObject: mock(() => castFactory),
  },
}));

const { enableCast, disableCast, getCastController } = await import('../Cast');

beforeEach(() => {
  try {
    disableCast(player as any);
  } catch {
    // Best effort reset if a previous test intentionally injected a failure.
  }

  startDiscoveryImpl = () => {};
  bindToEngineImpl = () => {};
  createdControllers = [];
  createdHandles = [];
  castFactory.createCastController.mockClear();
  player.registerOutput.mockClear();
});

describe('Cast lifecycle', () => {
  it('disables the previous controller before enabling a replacement', () => {
    const first = enableCast(player as any, { appId: 'first' });
    const second = enableCast(player as any, { appId: 'second' });

    expect(createdControllers).toEqual([first, second]);
    expect(first.unbindFromEngine).toHaveBeenCalledTimes(1);
    expect(first.stopDiscovery).toHaveBeenCalledTimes(1);
    expect(first.disconnect).toHaveBeenCalledTimes(1);
    expect(first.release).toHaveBeenCalledTimes(1);
    // The superseded output must be disposed, or it would keep publishing
    // ownership over its replacement.
    expect(createdHandles[0].dispose).toHaveBeenCalledTimes(1);
    expect(getCastController(player as any)).toBe(second);
  });

  it('binds the controller to the player engine', () => {
    const controller = enableCast(player as any, { appId: 'bound' });

    // Without this the engine cannot redirect decoder commands, so notification
    // and lock-screen transport would keep driving local playback.
    expect(controller.bindToEngine).toHaveBeenCalledWith('engine-1');
    expect(player.registerOutput).toHaveBeenCalledWith('cast');
  });

  it('releases the controller and the output when discovery startup fails', () => {
    startDiscoveryImpl = () => {
      throw new Error('discovery failed');
    };

    expect(() => enableCast(player as any, { appId: 'broken' })).toThrow(
      'discovery failed'
    );

    const controller = createdControllers[0];
    expect(controller.stopDiscovery).toHaveBeenCalledTimes(1);
    expect(controller.disconnect).toHaveBeenCalledTimes(1);
    expect(controller.release).toHaveBeenCalledTimes(1);
    expect(createdHandles[0].dispose).toHaveBeenCalledTimes(1);
    expect(getCastController(player as any)).toBeUndefined();
  });

  it('releases the output when engine binding fails after discovery', () => {
    bindToEngineImpl = () => {
      throw new Error('binding failed');
    };

    expect(() => enableCast(player as any, { appId: 'partial' })).toThrow(
      'binding failed'
    );

    const controller = createdControllers[0];
    expect(controller.stopDiscovery).toHaveBeenCalledTimes(1);
    expect(controller.release).toHaveBeenCalledTimes(1);
    // A half-registered output left claimed would report casting forever.
    expect(createdHandles[0].dispose).toHaveBeenCalledTimes(1);
    expect(getCastController(player as any)).toBeUndefined();
  });

  it('tears down controller and output on disable', () => {
    const controller = enableCast(player as any, { appId: 'teardown' });
    disableCast(player as any);

    expect(controller.unbindFromEngine).toHaveBeenCalledTimes(1);
    expect(controller.release).toHaveBeenCalledTimes(1);
    expect(createdHandles[0].dispose).toHaveBeenCalledTimes(1);
    expect(getCastController(player as any)).toBeUndefined();
  });
});
