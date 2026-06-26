import type { MediaPlugin } from '@react-native-aviation/core';

/**
 * VideoPlugin — declares the player video-capable.
 *
 * Registers the default platform decoder (AVPlayer on iOS, ExoPlayer on
 * Android) with the engine and marks the player as a valid attachment
 * target for `VideoView`. Without this plugin (or AudioPlugin), the
 * engine has no decoder and playback calls will fail.
 *
 * The capability marker is what distinguishes it from `AudioPlugin`:
 * `VideoView` checks `player.hasPlugin('video')` and warns in dev builds
 * when rendering into an audio-only player, so a missing video setup is
 * caught at the surface instead of silently sharing the audio pipeline.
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
 *
 * <VideoView source={{ uri: 'https://...', mediaType: 'videoOnDemand' }} />
 * ```
 */
export const VideoPlugin: MediaPlugin = {
  name: 'video',

  setup({ engine }): void {
    engine.activateDefaultDecoder();
  },

  teardown(): void {},
};
