import type { MediaPlugin } from '@react-native-aviation/core';

/**
 * Declares the player video-capable: registers the default platform decoder
 * and marks the player as a valid `VideoView` attachment target (VideoView
 * warns in dev builds when attached to an audio-only player).
 *
 * @example
 * ```ts
 * import { createAviation } from '@react-native-aviation/core';
 * import { VideoPlugin, VideoView } from '@react-native-aviation/video';
 *
 * await aviation.createPlayer({
 *   plugins: [VideoPlugin],
 *   audio: { category: 'playback' },
 * });
 * ```
 */
export const VideoPlugin: MediaPlugin = {
  name: 'video',

  setup({ engine }): void {
    engine.activateDefaultDecoder();
  },

  teardown(): void {},
};
