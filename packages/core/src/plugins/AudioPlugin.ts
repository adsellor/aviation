import type { MediaPlugin } from './MediaPlugin';

/**
 * AudioPlugin — headless audio playback.
 *
 * Activates the default platform decoder (AVPlayer on iOS, ExoPlayer on
 * Android) for players that have no rendering surface: background audio,
 * music queues, podcasts. NowPlaying (lock screen controls, remote
 * commands) is handled by core automatically.
 *
 * This plugin does not declare video capability — a player with only
 * AudioPlugin is treated as audio-only, and `VideoView` warns in dev
 * builds when attached to it. Install `VideoPlugin` from
 * `@react-native-aviation/video` for players that render video.
 *
 * @example
 * ```ts
 * import { createAviation, AudioPlugin } from '@react-native-aviation/core';
 *
 * await aviation.createPlayer({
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

  setup({ engine }): void {
    engine.activateDefaultDecoder();
  },

  teardown(): void {},
};
