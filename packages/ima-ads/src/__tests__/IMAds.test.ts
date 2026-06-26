/// <reference types="bun-types" />
import { beforeEach, describe, expect, it, mock } from 'bun:test';

(globalThis as any).__DEV__ = false;

let currentPlayerController: any;
let configureImpl: (controller: any) => void;
let setAdsControllerImpl: (controller: any) => void;
let createdControllers: any[] = [];

function createAdsController() {
  const controller = {
    bindToEngine: mock(() => {}),
    configure: mock(() => configureImpl(controller)),
    release: mock(() => {}),
  };
  createdControllers.push(controller);
  return controller;
}

const adsFactory = {
  createIMAdsController: mock(() => createAdsController()),
};

const player = {
  engine: {
    engineId: 'engine-main',
  },
  setAdsController: mock((controller: any) => {
    setAdsControllerImpl(controller);
    currentPlayerController = controller;
  }),
  clearAdsController: mock(() => {
    currentPlayerController?.release?.();
    currentPlayerController = undefined;
  }),
  getAdsController: mock(() => currentPlayerController),
};

mock.module('react-native-nitro-modules', () => ({
  NitroModules: {
    createHybridObject: mock(() => adsFactory),
  },
}));

const { enableIMAds, disableIMAds } = await import('../IMAds');

beforeEach(() => {
  try {
    disableIMAds(player as any);
  } catch {
    // Best effort reset if a previous test intentionally injected a failure.
  }

  currentPlayerController = undefined;
  configureImpl = () => {};
  setAdsControllerImpl = () => {};
  createdControllers = [];
  adsFactory.createIMAdsController.mockClear();
  player.setAdsController.mockClear();
  player.clearAdsController.mockClear();
  player.getAdsController.mockClear();
});

describe('IMA ads lifecycle', () => {
  it('disables the previous controller before enabling a replacement', () => {
    const first = enableIMAds(player as any, { adTagUrl: 'first' });
    const second = enableIMAds(player as any, { adTagUrl: 'second' });

    expect(createdControllers).toEqual([first, second]);
    expect(first.release).toHaveBeenCalledTimes(1);
    expect(createdControllers[0].bindToEngine).toHaveBeenCalledWith(
      'engine-main'
    );
    expect(createdControllers[1].bindToEngine).toHaveBeenCalledWith(
      'engine-main'
    );
    expect(player.clearAdsController).toHaveBeenCalledTimes(1);
    expect(player.setAdsController).toHaveBeenCalledTimes(2);
    expect(currentPlayerController).toBe(second);
  });

  it('releases a controller when configure fails before registration', () => {
    configureImpl = () => {
      throw new Error('configure failed');
    };

    expect(() => enableIMAds(player as any, { adTagUrl: 'broken' })).toThrow(
      'configure failed'
    );

    const controller = createdControllers[0];
    expect(controller.release).toHaveBeenCalledTimes(1);
    expect(player.setAdsController).toHaveBeenCalledTimes(0);
    expect(currentPlayerController).toBeUndefined();
  });

  it('clears the player when controller registration partially succeeds then fails', () => {
    setAdsControllerImpl = (controller) => {
      currentPlayerController = controller;
      throw new Error('registration failed');
    };

    expect(() => enableIMAds(player as any, { adTagUrl: 'partial' })).toThrow(
      'registration failed'
    );

    const controller = createdControllers[0];
    expect(controller.release).toHaveBeenCalledTimes(1);
    expect(player.clearAdsController).toHaveBeenCalledTimes(1);
    expect(currentPlayerController).toBeUndefined();
  });

  it('clears only the player that is passed in', () => {
    const otherController = { release: mock(() => {}) };
    const otherPlayer = {
      clearAdsController: mock(() => {
        otherController.release();
      }),
      getAdsController: mock(() => otherController),
    };

    disableIMAds(player as any);

    expect(player.clearAdsController).toHaveBeenCalledTimes(1);
    expect(otherPlayer.clearAdsController).toHaveBeenCalledTimes(0);
    expect(otherController.release).toHaveBeenCalledTimes(0);
  });
});
