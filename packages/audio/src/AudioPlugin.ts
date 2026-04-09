import type { MediaPlugin } from '@react-native-aviation/core';
import type { PlaybackEngineInstance } from '@react-native-aviation/core';

/**
 * AudioPlugin — Activates audio playback capabilities.
 *
 * Registers the default platform decoder (AVPlayer on iOS, ExoPlayer on
 * Android) with the engine for headless audio playback. NowPlaying
 * (lock screen controls, remote commands) is handled by core automatically.
 *
 * @example
 * ```ts
 * import { Aviation } from '@react-native-aviation/core';
 * import { AudioPlugin } from '@react-native-aviation/audio';
 *
 * await Aviation.setup({
 *   plugins: [AudioPlugin],
 *   audio: { category: 'playback' },
 * });
 *
 * const { play } = usePlayerActions();
 * play({ uri: 'https://...', mediaType: 'audioOnDemand', title: 'My Song' });
 * ```
 */
export const AudioPlugin: MediaPlugin = {
  name: 'audio',

  onSetup(engine: PlaybackEngineInstance): void {
    engine.activateDefaultDecoder();
  },

  onTeardown(): void {},
};
