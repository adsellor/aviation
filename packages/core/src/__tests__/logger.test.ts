/// <reference types="bun-types" />
import { describe, it, expect } from 'bun:test';

import { createAviationLogger, noopLogger } from '../logger';

// Helper to create a mock logger with tracking
function createMockLogger() {
  return {
    calls: {
      info: [] as Array<[string, string, any?]>,
      debug: [] as Array<[string, string, any?]>,
      verbose: [] as Array<[string, string, any?]>,
      warn: [] as Array<[string, string, any?]>,
      error: [] as Array<[string, string, any?]>,
    },
    info: function (tag: string, message: string, data?: any) {
      this.calls.info.push([tag, message, data]);
    },
    debug: function (tag: string, message: string, data?: any) {
      this.calls.debug.push([tag, message, data]);
    },
    verbose: function (tag: string, message: string, data?: any) {
      this.calls.verbose.push([tag, message, data]);
    },
    warn: function (tag: string, message: string, data?: any) {
      this.calls.warn.push([tag, message, data]);
    },
    error: function (tag: string, message: string, data?: any) {
      this.calls.error.push([tag, message, data]);
    },
  };
}

describe('createAviationLogger', () => {
  describe('level=none', () => {
    it('all methods are no-ops', () => {
      const mock = createMockLogger();
      const log = createAviationLogger({ level: 'none', logger: mock });

      log.info('tag', 'msg');
      log.debug('tag', 'msg');
      log.verbose('tag', 'msg');
      log.warn('tag', 'msg');
      log.error('tag', 'msg');

      expect(mock.calls.info).toHaveLength(0);
      expect(mock.calls.debug).toHaveLength(0);
      expect(mock.calls.verbose).toHaveLength(0);
      expect(mock.calls.warn).toHaveLength(0);
      expect(mock.calls.error).toHaveLength(0);
    });

    it('returns the shared noopLogger instance', () => {
      const log = createAviationLogger({ level: 'none' });
      expect(log).toBe(noopLogger);
    });
  });

  describe('level=info', () => {
    it('info is active, debug/verbose are no-ops', () => {
      const mock = createMockLogger();
      const log = createAviationLogger({ level: 'info', logger: mock });

      log.info('tag', 'info msg');
      log.debug('tag', 'debug msg');
      log.verbose('tag', 'verbose msg');

      expect(mock.calls.info).toHaveLength(1);
      expect(mock.calls.info[0]).toEqual(['tag', 'info msg', undefined]);
      expect(mock.calls.debug).toHaveLength(0);
      expect(mock.calls.verbose).toHaveLength(0);
    });

    it('warn and error are active', () => {
      const mock = createMockLogger();
      const log = createAviationLogger({ level: 'info', logger: mock });

      log.warn('tag', 'warn msg');
      log.error('tag', 'error msg');

      expect(mock.calls.warn).toHaveLength(1);
      expect(mock.calls.warn[0]).toEqual(['tag', 'warn msg', undefined]);
      expect(mock.calls.error).toHaveLength(1);
      expect(mock.calls.error[0]).toEqual(['tag', 'error msg', undefined]);
    });
  });

  describe('level=debug', () => {
    it('info and debug are active, verbose is no-op', () => {
      const mock = createMockLogger();
      const log = createAviationLogger({ level: 'debug', logger: mock });

      log.info('tag', 'info msg');
      log.debug('tag', 'debug msg');
      log.verbose('tag', 'verbose msg');

      expect(mock.calls.info).toHaveLength(1);
      expect(mock.calls.info[0]).toEqual(['tag', 'info msg', undefined]);
      expect(mock.calls.debug).toHaveLength(1);
      expect(mock.calls.debug[0]).toEqual(['tag', 'debug msg', undefined]);
      expect(mock.calls.verbose).toHaveLength(0);
    });
  });

  describe('level=verbose', () => {
    it('all log methods are active', () => {
      const mock = createMockLogger();
      const log = createAviationLogger({ level: 'verbose', logger: mock });

      log.info('tag', 'info msg');
      log.debug('tag', 'debug msg');
      log.verbose('tag', 'verbose msg');

      expect(mock.calls.info).toHaveLength(1);
      expect(mock.calls.debug).toHaveLength(1);
      expect(mock.calls.verbose).toHaveLength(1);
    });
  });

  describe('custom logger', () => {
    it('routes output through the custom logger', () => {
      const mock = createMockLogger();
      const log = createAviationLogger({ level: 'verbose', logger: mock });

      log.info('player', 'loaded', { uri: 'test.mp3' });

      expect(mock.calls.info).toHaveLength(1);
      expect(mock.calls.info[0]).toEqual([
        'player',
        'loaded',
        { uri: 'test.mp3' },
      ]);
    });
  });

  describe('instance isolation', () => {
    it('two loggers do not share state', () => {
      const first = createMockLogger();
      const second = createMockLogger();
      const logA = createAviationLogger({ level: 'verbose', logger: first });
      const logB = createAviationLogger({ level: 'info', logger: second });

      logA.debug('tag', 'from A');
      logB.debug('tag', 'from B');

      expect(first.calls.debug).toHaveLength(1);
      expect(second.calls.debug).toHaveLength(0);
    });
  });

  describe('zero-cost guarantee', () => {
    it('data parameter is passed through when active', () => {
      const mock = createMockLogger();
      const log = createAviationLogger({ level: 'debug', logger: mock });

      const data = { key: 'value', count: 42 };
      log.debug('tag', 'message', data);

      expect(mock.calls.debug).toHaveLength(1);
      expect(mock.calls.debug[0]).toEqual(['tag', 'message', data]);
    });

    it('noopLogger methods do not throw', () => {
      noopLogger.info('tag', 'msg');
      noopLogger.debug('tag', 'msg');
      noopLogger.verbose('tag', 'msg');
      noopLogger.warn('tag', 'msg');
      noopLogger.error('tag', 'msg');
    });
  });
});
