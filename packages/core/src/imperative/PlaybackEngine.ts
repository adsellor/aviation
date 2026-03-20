import { NitroModules } from 'react-native-nitro-modules';
import type { PlaybackEngine as PlaybackEngineHybrid } from '../specs/PlaybackEngine.nitro';
import type { PlaybackEngineFactory } from '../specs/PlaybackEngine.nitro';

const factory = NitroModules.createHybridObject<PlaybackEngineFactory>(
  'PlaybackEngineFactory'
);

/**
 * Imperative API for creating PlaybackEngine instances.
 *
 * The PlaybackEngine is the unified playback interface — it replaces the
 * previous separate Player, Queue, and NowPlayingController objects with
 * a single object backed by the C++ PlaybackCoordinator.
 *
 * @example
 * ```ts
 * const engine = PlaybackEngine.create()
 * 
 * // Load without playing
 * await engine.load(item)
 * // ... later
 * await engine.play()
 * 
 * // Or load and play immediately
 * await engine.loadAndPlay(item)
 * 
 * engine.setQueue([item1, item2, item3])
 * await engine.skipToNext()
 * ```
 */
export const PlaybackEngine = {
  /**
   * Create a new PlaybackEngine instance.
   *
   * Each engine owns its own C++ PlaybackCoordinator, state machine,
   * event bus, and queue. It creates and wires native decoder adapters
   * (AVPlayer on iOS, ExoPlayer on Android) internally.
   */
  create(): PlaybackEngineHybrid {
    return factory.create();
  },
};
