import type { PlaybackEngine } from '../specs/PlaybackEngine.nitro';
import type { CacheConfig } from '../specs/types.nitro';
import type { MediaPlugin } from './MediaPlugin';

/**
 * Enable disk caching for media segments (HLS/DASH) or progressive files.
 *
 * @example `CachePlugin({ maxSizeBytes: 500 * 1024 * 1024 })`
 */
export function CachePlugin(config: CacheConfig): MediaPlugin {
  return {
    name: 'cache',
    onSetup(engine: PlaybackEngine): void {
      engine.setCacheEnabled(config.enabled !== false);
      if (config.maxSizeBytes !== undefined) {
        engine.setCacheMaxSize(config.maxSizeBytes);
      }
    },
    onTeardown(): void {},
  };
}
