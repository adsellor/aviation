/**
 * Aviation logging module with zero-cost disabled path.
 *
 * When logLevel is 'none' (the default), all log methods are no-op functions.
 * No conditional checks, no argument evaluation beyond normal JS function call
 * overhead. To avoid template literal evaluation at call sites, prefer:
 *   log.debug('tag', 'loaded item', { uri })
 * over:
 *   log.debug('tag', `loaded ${uri}`)
 */


export type LogLevel = 'none' | 'info' | 'debug' | 'verbose';

export interface AviationLogger {
  info(tag: string, message: string, data?: Record<string, unknown>): void;
  debug(tag: string, message: string, data?: Record<string, unknown>): void;
  verbose(tag: string, message: string, data?: Record<string, unknown>): void;
  warn(tag: string, message: string, data?: Record<string, unknown>): void;
  error(tag: string, message: string, data?: Record<string, unknown>): void;
}


const consoleLogger: AviationLogger = {
  info: (tag, msg, data) => console.info(`[Aviation:${tag}] ${msg}`, data ?? ''),
  debug: (tag, msg, data) =>
    console.debug(`[Aviation:${tag}] ${msg}`, data ?? ''),
  verbose: (tag, msg, data) =>
    console.debug(`[Aviation:${tag}] ${msg}`, data ?? ''),
  warn: (tag, msg, data) => console.warn(`[Aviation:${tag}] ${msg}`, data ?? ''),
  error: (tag, msg, data) =>
    console.error(`[Aviation:${tag}] ${msg}`, data ?? ''),
};


const noop = () => {};

/** Numeric priority for level comparison. */
const LEVEL_PRIORITY: Record<LogLevel, number> = {
  none: 0,
  info: 1,
  debug: 2,
  verbose: 3,
};

/**
 * Module-level log object. All methods start as no-ops.
 * `configureLogger()` replaces methods based on the configured level.
 */
export const log = {
  info: noop as AviationLogger['info'],
  debug: noop as AviationLogger['debug'],
  verbose: noop as AviationLogger['verbose'],
  warn: noop as AviationLogger['warn'],
  error: noop as AviationLogger['error'],
};


/**
 * Configure the logger with a level and optional custom logger implementation.
 *
 * - level='none': all methods become no-ops (zero cost)
 * - level='info': info + warn + error active
 * - level='debug': info + debug + warn + error active
 * - level='verbose': all methods active
 *
 * warn and error are always active unless level='none'.
 */
export function configureLogger(options: {
  level: LogLevel;
  logger?: AviationLogger;
}): void {
  const { level, logger } = options;
  const activeLogger = logger ?? consoleLogger;
  const priority = LEVEL_PRIORITY[level];

  if (priority === 0) {
    // level='none': everything is a no-op
    log.info = noop as AviationLogger['info'];
    log.debug = noop as AviationLogger['debug'];
    log.verbose = noop as AviationLogger['verbose'];
    log.warn = noop as AviationLogger['warn'];
    log.error = noop as AviationLogger['error'];
    return;
  }

  // info: active at info(1) and above
  log.info =
    priority >= LEVEL_PRIORITY.info
      ? (tag, msg, data) => activeLogger.info(tag, msg, data)
      : (noop as AviationLogger['info']);

  // debug: active at debug(2) and above
  log.debug =
    priority >= LEVEL_PRIORITY.debug
      ? (tag, msg, data) => activeLogger.debug(tag, msg, data)
      : (noop as AviationLogger['debug']);

  // verbose: active at verbose(3) only
  log.verbose =
    priority >= LEVEL_PRIORITY.verbose
      ? (tag, msg, data) => activeLogger.verbose(tag, msg, data)
      : (noop as AviationLogger['verbose']);

  // warn and error: always active when level != 'none'
  log.warn = (tag, msg, data) => activeLogger.warn(tag, msg, data);
  log.error = (tag, msg, data) => activeLogger.error(tag, msg, data);
}

/**
 * Reset logger to default state (all no-ops).
 * Called by Aviation.teardown().
 */
export function resetLogger(): void {
  log.info = noop as AviationLogger['info'];
  log.debug = noop as AviationLogger['debug'];
  log.verbose = noop as AviationLogger['verbose'];
  log.warn = noop as AviationLogger['warn'];
  log.error = noop as AviationLogger['error'];
}


/**
 * Emit a misuse warning that is always visible in development builds,
 * regardless of the configured logLevel.
 *
 * Use this for "you're using the API wrong" situations — not for
 * diagnostic output. The warning fires unconditionally in __DEV__ and
 * is completely stripped in production (dead-code eliminated by Metro/Hermes).
 *
 * Unlike `log.warn`, this is NOT silenced by logLevel='none'.
 */
export function devWarn(tag: string, message: string, data?: Record<string, unknown>): void {
  if (__DEV__) {
    console.warn(`[Aviation:${tag}] ${message}`, data ?? '');
  }
}
