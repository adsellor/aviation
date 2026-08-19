/// <reference types="bun-types" />
import { describe, expect, it } from 'bun:test';
import {
  createAudioFocusArbiter,
  type AudioFocusOwner,
  type AudioFocusPolicy,
} from '../services/audioFocus';
import {
  AviationError,
  type AviationError as AviationErrorType,
} from '../errors';
import type { AudioSession as AudioSessionHybrid } from '../specs/AudioSession.nitro';

/** Minimal audio session double that records native activate/deactivate calls. */
function makeSession() {
  const session = {
    activateCount: 0,
    deactivateCount: 0,
    active: false,
    async activate() {
      this.activateCount++;
      this.active = true;
    },
    async deactivate() {
      this.deactivateCount++;
      this.active = false;
    },
  };
  return session;
}

function makeOwner(playerId: string) {
  const session = makeSession();
  const activeChanges: boolean[] = [];
  const owner: AudioFocusOwner = {
    playerId,
    session: session as unknown as AudioSessionHybrid,
    onActiveChanged(active) {
      activeChanges.push(active);
    },
  };
  return { owner, session, activeChanges };
}

function arbiter(policy: AudioFocusPolicy) {
  return createAudioFocusArbiter({ policy });
}

describe('AudioFocusArbiter — exclusive policy', () => {
  it('activates the native session on first request', async () => {
    const a = arbiter('exclusive');
    const p = makeOwner('p1');
    const handle = a.createHandle(p.owner);

    await handle.request();

    expect(handle.isActive).toBe(true);
    expect(p.session.activateCount).toBe(1);
    expect(p.activeChanges).toEqual([true]);
    expect(a.getActiveOwnerId()).toBe('p1');
  });

  it('steals focus from the previous owner when a second handle requests', async () => {
    const a = arbiter('exclusive');
    const p1 = makeOwner('p1');
    const p2 = makeOwner('p2');
    const h1 = a.createHandle(p1.owner);
    const h2 = a.createHandle(p2.owner);

    await h1.request();
    await h2.request();

    expect(h1.isActive).toBe(false);
    expect(h2.isActive).toBe(true);
    // p1's native session was deactivated when p2 took over.
    expect(p1.session.deactivateCount).toBe(1);
    expect(p1.activeChanges).toEqual([true, false]);
    expect(a.getActiveOwnerId()).toBe('p2');
  });
});

describe('AudioFocusArbiter — mixWithOthers policy', () => {
  it('keeps both handles active simultaneously', async () => {
    const a = arbiter('mixWithOthers');
    const p1 = makeOwner('p1');
    const p2 = makeOwner('p2');
    const h1 = a.createHandle(p1.owner);
    const h2 = a.createHandle(p2.owner);

    await h1.request();
    await h2.request();

    expect(h1.isActive).toBe(true);
    expect(h2.isActive).toBe(true);
    // Neither was stolen, so no deactivation happened.
    expect(p1.session.deactivateCount).toBe(0);
    expect(p2.session.deactivateCount).toBe(0);
  });

  it('deactivates native only once the last active handle releases', async () => {
    const a = arbiter('mixWithOthers');
    const p1 = makeOwner('p1');
    const p2 = makeOwner('p2');
    const h1 = a.createHandle(p1.owner);
    const h2 = a.createHandle(p2.owner);

    await h1.request();
    await h2.request();

    await h1.release();
    // One handle still active → its own native session stays up.
    expect(h2.isActive).toBe(true);
    expect(p2.session.active).toBe(true);

    await h2.release();
    expect(p2.session.active).toBe(false);
  });
});

describe('AudioFocusArbiter — disposal & error contract', () => {
  it('throws a typed DISPOSED error when creating a handle after dispose', async () => {
    const a = arbiter('exclusive');
    await a.dispose();

    let err: unknown;
    try {
      a.createHandle(makeOwner('p1').owner);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AviationError);
    expect((err as AviationErrorType).code).toBe('DISPOSED');
  });

  it('throws a typed DISPOSED error when requesting on a disposed handle', async () => {
    const a = arbiter('exclusive');
    const handle = a.createHandle(makeOwner('p1').owner);
    await handle.dispose();

    expect(() => handle.request()).toThrow(AviationError);
    try {
      handle.request();
    } catch (e) {
      expect((e as AviationErrorType).code).toBe('DISPOSED');
    }
  });

  it('deactivates active native sessions when the arbiter is disposed', async () => {
    const a = arbiter('exclusive');
    const p1 = makeOwner('p1');
    const handle = a.createHandle(p1.owner);
    await handle.request();
    expect(p1.session.active).toBe(true);

    await a.dispose();

    expect(p1.session.active).toBe(false);
    expect(a.getActiveOwnerId()).toBeUndefined();
  });

  it('is idempotent on double dispose', async () => {
    const a = arbiter('exclusive');
    await a.dispose();
    await expect(a.dispose()).resolves.toBeUndefined();
  });
});
