/// <reference types="bun-types" />
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

import { createAviationStore, type AviationStore } from '../store';

let store: AviationStore;

afterEach(() => {
  store.reset();
});

describe('store notifications', () => {
  beforeEach(() => {
    store = createAviationStore();
  });

  it('notifies listeners that subscribe after a mutation but before microtask flush', async () => {
    const listener = mock(() => {});

    store.setPlaybackState('playing');
    store.subscribeState(listener);

    await Promise.resolve();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('does not notify listeners that unsubscribe before microtask flush', async () => {
    const listener = mock(() => {});
    const unsubscribe = store.subscribeState(listener);

    store.setPlaybackState('playing');
    unsubscribe();

    await Promise.resolve();

    expect(listener).toHaveBeenCalledTimes(0);
  });

  it('coalesces repeated notifications for the same listener set in one JS turn', async () => {
    const listener = mock(() => {});

    store.subscribeState(listener);
    store.setPlaybackState('playing');
    store.setPlaybackState('paused');

    await Promise.resolve();

    expect(listener).toHaveBeenCalledTimes(1);
  });
});
