/**
 * Cache management and preload management module.
 *
 * Owns cache/preload/buffer setup-time configuration and runtime
 * methods. Aviation.ts delegates all cache and preload operations here.
 */
import { store } from '../store';
import { log } from '../logger';
import type { PlaybackEngine } from '../specs/PlaybackEngine.nitro';
import type { MediaItem } from '../specs/MediaItem.nitro';
import type {
  PreloadConfig,
  CacheConfig,
  BufferConfig,
  PlaybackMetricEvent,
} from '../specs/types.nitro';

// ─── Setup-time configuration ───────────────────────────────────────

/** Apply cache config during setup. Missing = disabled. */
export function applyCacheConfig(
  engine: PlaybackEngine,
  cache?: CacheConfig
): void {
  if (cache) {
    engine.setCacheEnabled(cache.enabled);
    if (cache.maxSizeBytes !== undefined) {
      engine.setCacheMaxSize(cache.maxSizeBytes);
    }
  } else {
    engine.setCacheEnabled(false);
  }
  log.debug('cache', 'configured', {
    enabled: !!cache,
    maxSizeBytes: cache?.maxSizeBytes,
  });
}

/** Apply preload config during setup. Missing = disabled. */
export function applyPreloadConfig(
  engine: PlaybackEngine,
  preload?: PreloadConfig
): void {
  if (preload) {
    engine.setPreloadConfig(preload);
    engine.setPreloadEnabled(true);
  } else {
    engine.setPreloadEnabled(false);
  }
  log.debug('preload', 'configured', { enabled: !!preload });
}

/** Apply buffer config during setup. Missing = platform defaults. */
export function applyBufferConfig(
  engine: PlaybackEngine,
  buffer?: BufferConfig
): void {
  if (buffer) {
    engine.setBufferConfig(buffer);
  }
  log.debug('setup', 'buffer configured', { buffer });
}

// ─── Runtime cache methods ──────────────────────────────────────────

/** Clear the entire disk cache. Resolves when complete. */
export async function clearCache(
  getEngine: () => PlaybackEngine
): Promise<void> {
  log.debug('cache', 'clearing cache');
  const engine = getEngine();
  return engine.clearCache();
}

/** Get current cache size in bytes. */
export function getCacheSize(getEngine: () => PlaybackEngine): number {
  return getEngine().getCacheSize();
}

/** Check if a specific URI is cached. */
export function isCached(
  getEngine: () => PlaybackEngine,
  uri: string
): boolean {
  return getEngine().isCached(uri);
}

/** Enable or disable caching at runtime. */
export function setCacheEnabled(
  getEngine: () => PlaybackEngine,
  enabled: boolean
): void {
  log.debug('cache', 'cache enabled changed', { enabled });
  getEngine().setCacheEnabled(enabled);
}

/**
 * Subscribe to cache hit/miss events.
 * Returns an unsubscribe function.
 */
export function onCacheEvent(
  callback: (event: { uri: string; hit: boolean; bytes: number }) => void
): () => void {
  return store.subscribeCacheEvent(() => {
    const evt = store.lastCacheEvent;
    if (evt) callback(evt);
  });
}

/**
 * Subscribe to playback metric events (cache, preload, TTFF).
 * Returns an unsubscribe function.
 */
export function onPlaybackMetric(
  callback: (event: PlaybackMetricEvent) => void
): () => void {
  return store.subscribePlaybackMetric(() => {
    const evt = store.lastPlaybackMetric;
    if (evt) callback(evt);
  });
}

// ─── Runtime preload methods ────────────────────────────────────────

/** Imperatively preload a list of items. */
export function preload(
  getEngine: () => PlaybackEngine,
  items: MediaItem[]
): void {
  log.debug('preload', 'preloading items', { count: items.length });
  getEngine().preload(items);
}

/** Update preload configuration at runtime. */
export function setPreloadConfig(
  getEngine: () => PlaybackEngine,
  config: PreloadConfig
): void {
  getEngine().setPreloadConfig(config);
}

/** Enable or disable preloading at runtime. */
export function setPreloadEnabled(
  getEngine: () => PlaybackEngine,
  enabled: boolean
): void {
  log.debug('preload', 'preload enabled changed', { enabled });
  getEngine().setPreloadEnabled(enabled);
}

/** Update buffer configuration at runtime. Takes effect on next load. */
export function setBufferConfig(
  getEngine: () => PlaybackEngine,
  config: BufferConfig
): void {
  getEngine().setBufferConfig(config);
}
