import type { PlaybackEngine } from '../specs/PlaybackEngine.nitro';

/**
 * Plugin interface for `Aviation.setup({ plugins: [...] })`.
 *
 * Zero-config plugins export a bare object (`AudioPlugin`, `VideoPlugin`);
 * configured plugins export a factory (`CachePlugin({ ... })`).
 * Setup dedupes by `name` and warns on duplicates.
 */
export interface MediaPlugin {
  readonly name: string;
  /** Called after the engine is created. Activate decoders, register adapters, wire callbacks. */
  onSetup(engine: PlaybackEngine): void;
  /** Called during `Aviation.teardown()`. Release plugin resources. */
  onTeardown(): void;
}
