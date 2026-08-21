/// <reference types="bun-types" />
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

import {
  createAviationStore,
  type AviationCacheEvent,
  type AviationStore,
} from '../store';
import type { DomainEvent } from '../specs/types.nitro';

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

describe('store event channels', () => {
  beforeEach(() => {
    store = createAviationStore();
  });

  it('delivers every cache event without coalescing', () => {
    const events: AviationCacheEvent[] = [];
    store.subscribeCacheEvent((event) => events.push(event));

    store.setPlaybackMetric({ type: 'cacheHit', uri: 'a.mp3', bytes: 100 });
    store.setPlaybackMetric({ type: 'cacheHit', uri: 'b.mp3', bytes: 200 });
    store.setPlaybackMetric({ type: 'cacheMiss', uri: 'c.mp3' });

    expect(events.map((event) => `${event.uri}:${event.hit}`)).toEqual([
      'a.mp3:true',
      'b.mp3:true',
      'c.mp3:false',
    ]);
  });

  it('records interruptions with snapshot and lossless channel', () => {
    const events: string[] = [];
    const unsubscribe = store.subscribeInterruptions((event) =>
      events.push(`${event.type}:${String(event.began)}`)
    );
    const interruption: DomainEvent = {
      type: 'interruption',
      began: true,
      shouldResume: false,
      resumePolicy: 'resume',
    };

    store.dispatchDomainEvent({
      type: 'stateChanged',
    } as unknown as DomainEvent);
    store.recordInterruption(interruption);
    store.recordInterruption({ ...interruption, began: false });

    expect(store.lastInterruption?.began).toBe(false);
    expect(events).toEqual(['interruption:true', 'interruption:false']);

    unsubscribe();
    store.recordInterruption(interruption);
    expect(events).toEqual(['interruption:true', 'interruption:false']);
    expect(store.lastInterruption?.began).toBe(true);
  });

  it('delivers every playback metric and stops after unsubscribe', () => {
    const metrics: string[] = [];
    const unsubscribe = store.subscribePlaybackMetric((event) =>
      metrics.push(event.type)
    );

    store.setPlaybackMetric({ type: 'ttffTotal', durationMs: 120 });
    unsubscribe();
    store.setPlaybackMetric({ type: 'ttffDecoder', durationMs: 80 });

    expect(metrics).toEqual(['ttffTotal']);
  });

  it('keeps the last event readable as a snapshot for sync reads', () => {
    store.setPlaybackMetric({ type: 'cacheHit', uri: 'x.mp3', bytes: 5 });

    expect(store.lastCacheEvent).toEqual({
      uri: 'x.mp3',
      hit: true,
      bytes: 5,
    });
  });
});
