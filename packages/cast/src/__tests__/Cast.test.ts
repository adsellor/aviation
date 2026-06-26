/// <reference types="bun-types" />
import { beforeEach, describe, expect, it, mock } from 'bun:test';

let currentPlayerController: any;
let startDiscoveryImpl: (controller: any) => void;
let setCastControllerImpl: (controller: any) => void;
let createdControllers: any[] = [];

function createCastController() {
  const controller = {
    startDiscovery: mock(() => startDiscoveryImpl(controller)),
    stopDiscovery: mock(() => {}),
    disconnect: mock(() => {}),
    release: mock(() => {}),
  };
  createdControllers.push(controller);
  return controller;
}

const castFactory = {
  createCastController: mock(() => createCastController()),
};

const player = {
  setCastController: mock((controller: any) => {
    setCastControllerImpl(controller);
    currentPlayerController = controller;
  }),
  clearCastController: mock(() => {
    currentPlayerController?.release?.();
    currentPlayerController = undefined;
  }),
  getCastController: mock(() => currentPlayerController),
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

  currentPlayerController = undefined;
  startDiscoveryImpl = () => {};
  setCastControllerImpl = () => {};
  createdControllers = [];
  castFactory.createCastController.mockClear();
  player.setCastController.mockClear();
  player.clearCastController.mockClear();
  player.getCastController.mockClear();
});

describe('Cast lifecycle', () => {
  it('disables the previous controller before enabling a replacement', () => {
    const first = enableCast(player as any, { appId: 'first' });
    const second = enableCast(player as any, { appId: 'second' });

    expect(createdControllers).toEqual([first, second]);
    expect(first.stopDiscovery).toHaveBeenCalledTimes(1);
    expect(first.disconnect).toHaveBeenCalledTimes(1);
    expect(first.release).toHaveBeenCalledTimes(1);
    expect(player.clearCastController).toHaveBeenCalledTimes(1);
    expect(player.setCastController).toHaveBeenCalledTimes(2);
    expect(getCastController(player as any)).toBe(second);
  });

  it('releases a controller when discovery startup fails before registration', () => {
    const setupError = new Error('discovery failed');
    startDiscoveryImpl = () => {
      throw setupError;
    };

    expect(() => enableCast(player as any, { appId: 'broken' })).toThrow(
      'discovery failed'
    );

    const controller = createdControllers[0];
    expect(controller.stopDiscovery).toHaveBeenCalledTimes(1);
    expect(controller.disconnect).toHaveBeenCalledTimes(1);
    expect(controller.release).toHaveBeenCalledTimes(1);
    expect(player.setCastController).toHaveBeenCalledTimes(0);
    expect(getCastController(player as any)).toBeUndefined();
  });

  it('clears the player when controller registration partially succeeds then fails', () => {
    setCastControllerImpl = (controller) => {
      currentPlayerController = controller;
      throw new Error('registration failed');
    };

    expect(() => enableCast(player as any, { appId: 'partial' })).toThrow(
      'registration failed'
    );

    const controller = createdControllers[0];
    expect(controller.stopDiscovery).toHaveBeenCalledTimes(1);
    expect(controller.disconnect).toHaveBeenCalledTimes(1);
    expect(controller.release).toHaveBeenCalledTimes(1);
    expect(player.clearCastController).toHaveBeenCalledTimes(1);
    expect(getCastController(player as any)).toBeUndefined();
  });
});
