import type { MediaPlugin } from '@react-native-aviation/core';
import type { PlaybackEngineInstance } from '@react-native-aviation/core';

/**
 * VideoPlugin — Activates video playback capabilities.
 *
 * Registers the default platform decoder (AVPlayer on iOS, ExoPlayer on
 * Android) with the engine. Without this plugin (or AudioPlugin), the
 * engine has no decoder and playback calls will fail.
 *
 * @example
 * ```ts
 * import { Aviation } from '@react-native-aviation/core';
 * import { VideoPlugin, VideoView } from '@react-native-aviation/video';
 *
 * await Aviation.setup({
 *   plugins: [VideoPlugin],
 *   audio: { category: 'playback' },
 * });
 *
 * <VideoView source={{ uri: 'https://...', mediaType: 'videoOnDemand' }} />
 * ```
 */
export const VideoPlugin: MediaPlugin = {
  name: 'video',

  onSetup(engine: PlaybackEngineInstance): void {
    engine.activateDefaultDecoder();
  },

  onTeardown(): void {},
};
