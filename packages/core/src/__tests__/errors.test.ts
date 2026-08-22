/// <reference types="bun-types" />
import { describe, expect, it } from 'bun:test';
import {
  AviationError,
  mapNativeErrorCode,
  type AviationErrorCode,
} from '../errors';

describe('AviationError', () => {
  it('is a real Error subclass and keeps the message', () => {
    const err = new AviationError('LOAD_ERROR', 'boom', 'LOAD_ERROR');
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(AviationError);
    expect(err.message).toBe('boom');
    expect(err.name).toBe('AviationError');
  });

  it('exposes the typed code and native code', () => {
    const err = new AviationError('DECODE_ERROR', 'boom', 'PLAYER_ERROR_1001');
    expect(err.code).toBe('DECODE_ERROR');
    expect(err.nativeCode).toBe('PLAYER_ERROR_1001');
  });

  it('defaults nativeCode to empty string for usage errors', () => {
    const err = new AviationError('NOT_READY', 'not ready');
    expect(err.nativeCode).toBe('');
  });

  it.each([
    ['NETWORK_ERROR', true],
    ['BUFFER_ERROR', true],
    ['DRM_LICENSE_FAILED', true],
    ['LOAD_ERROR', false],
    ['PLAYBACK_ERROR', false],
    ['UNKNOWN', false],
    // Usage errors are never retryable.
    ['NOT_READY', false],
    ['INVALID_STATE', false],
    ['DISPOSED', false],
    ['PLAYER_EXISTS', false],
    ['NO_PLAYER', false],
  ] as Array<[AviationErrorCode, boolean]>)(
    'marks %s isRetryable=%p',
    (code, retryable) => {
      expect(new AviationError(code, 'x').isRetryable).toBe(retryable);
    }
  );
});

describe('mapNativeErrorCode', () => {
  it.each([
    ['LOAD_ERROR', 'LOAD_ERROR'],
    ['PLAYBACK_ERROR', 'PLAYBACK_ERROR'],
    ['BUFFER_ERROR', 'BUFFER_ERROR'],
    ['NETWORK_ERROR', 'NETWORK_ERROR'],
    ['DRM_LICENSE_FAILED', 'DRM_LICENSE_FAILED'],
    ['DRM_CERTIFICATE_FAILED', 'DRM_CERTIFICATE_FAILED'],
    ['DRM_KEY_EXPIRED', 'DRM_KEY_EXPIRED'],
  ] as Array<[string, AviationErrorCode]>)(
    'maps %s to itself',
    (native, expected) => {
      expect(mapNativeErrorCode(native)).toBe(expected);
    }
  );

  it('maps ExoPlayer PLAYER_ERROR_* codes by numeric family', () => {
    // 1xxx: playback-position family (e.g. behind live window)
    expect(mapNativeErrorCode('PLAYER_ERROR_1001')).toBe('PLAYBACK_ERROR');
    // 2xxx: source/IO family (network, HTTP, file)
    expect(mapNativeErrorCode('PLAYER_ERROR_2001')).toBe('NETWORK_ERROR');
    expect(mapNativeErrorCode('PLAYER_ERROR_2004')).toBe('NETWORK_ERROR');
    // 3xxx: DRM family
    expect(mapNativeErrorCode('PLAYER_ERROR_3001')).toBe('DRM_LICENSE_FAILED');
    // 4xxx+: decoder/audio-output family
    expect(mapNativeErrorCode('PLAYER_ERROR_4001')).toBe('DECODE_ERROR');
    // Unrecognized small codes fall back to generic playback error.
    expect(mapNativeErrorCode('PLAYER_ERROR_42')).toBe('PLAYBACK_ERROR');
  });

  it('maps unknown or empty codes to UNKNOWN', () => {
    expect(mapNativeErrorCode('SOMETHING_ELSE')).toBe('UNKNOWN');
    expect(mapNativeErrorCode('')).toBe('UNKNOWN');
  });
});
