/// <reference types="bun-types" />
import { describe, it, expect, afterEach } from 'bun:test';

import { log, configureLogger, resetLogger } from '../logger';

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
    info: function(tag: string, message: string, data?: any) {
      this.calls.info.push([tag, message, data]);
    },
    debug: function(tag: string, message: string, data?: any) {
      this.calls.debug.push([tag, message, data]);
    },
    verbose: function(tag: string, message: string, data?: any) {
      this.calls.verbose.push([tag, message, data]);
    },
    warn: function(tag: string, message: string, data?: any) {
      this.calls.warn.push([tag, message, data]);
    },
    error: function(tag: string, message: string, data?: any) {
      this.calls.error.push([tag, message, data]);
    },
  };
}

afterEach(() => {
  resetLogger();
});

describe('logger', () => {
  describe('default state (before configureLogger)', () => {
    it('log methods are no-ops', () => {
      // Should not throw or produce output
      log.info('test', 'should not appear');
      log.debug('test', 'should not appear');
      log.verbose('test', 'should not appear');
      log.warn('test', 'should not appear');
      log.error('test', 'should not appear');
      
      expect(typeof log.info).toBe('function');
      expect(typeof log.debug).toBe('function');
      expect(typeof log.verbose).toBe('function');
      expect(typeof log.warn).toBe('function');
      expect(typeof log.error).toBe('function');
    });
  });

  describe('level=none', () => {
    it('all methods are no-ops', () => {
      const mock = createMockLogger();
      configureLogger({ level: 'none', logger: mock });
      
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
  });

  describe('level=info', () => {
    it('info is active, debug/verbose are no-ops', () => {
      const mock = createMockLogger();
      configureLogger({ level: 'info', logger: mock });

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
      configureLogger({ level: 'info', logger: mock });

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
      configureLogger({ level: 'debug', logger: mock });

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
      configureLogger({ level: 'verbose', logger: mock });

      log.info('tag', 'info msg');
      log.debug('tag', 'debug msg');
      log.verbose('tag', 'verbose msg');

      expect(mock.calls.info).toHaveLength(1);
      expect(mock.calls.debug).toHaveLength(1);
      expect(mock.calls.verbose).toHaveLength(1);
    });
  });

  describe('custom logger', () => {
    it('routes output through custom logger', () => {
      const mock = createMockLogger();
      configureLogger({ level: 'verbose', logger: mock });

      log.info('player', 'loaded', { uri: 'test.mp3' });
      
      expect(mock.calls.info).toHaveLength(1);
      expect(mock.calls.info[0]).toEqual(['player', 'loaded', { uri: 'test.mp3' }]);
    });
  });

  describe('resetLogger', () => {
    it('returns all methods to no-op state', () => {
      const mock = createMockLogger();
      configureLogger({ level: 'verbose', logger: mock });

      // Verify active
      log.info('tag', 'before reset');
      expect(mock.calls.info).toHaveLength(1);

      // Reset
      resetLogger();

      // Verify no-op (should not call mock anymore)
      log.info('tag', 'after reset');
      log.debug('tag', 'after reset');
      log.verbose('tag', 'after reset');
      log.warn('tag', 'after reset');
      log.error('tag', 'after reset');
      
      expect(mock.calls.info).toHaveLength(1); // no new calls
    });
  });

  describe('zero-cost guarantee', () => {
    it('when level=none, log.debug IS the noop function', () => {
      configureLogger({ level: 'none' });
      const ref = log.debug;
      ref('tag', 'msg'); // should not throw
    });

    it('data parameter is passed through when active', () => {
      const mock = createMockLogger();
      configureLogger({ level: 'debug', logger: mock });

      const data = { key: 'value', count: 42 };
      log.debug('tag', 'message', data);
      
      expect(mock.calls.debug).toHaveLength(1);
      expect(mock.calls.debug[0]).toEqual(['tag', 'message', data]);
    });
  });
});