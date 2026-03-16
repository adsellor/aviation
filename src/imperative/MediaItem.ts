import { NitroModules } from 'react-native-nitro-modules';
import type { MediaItem as MediaItemHybrid } from '../specs/MediaItem.nitro';
import type { MediaItemFactory } from '../specs/MediaItem.nitro';
import type { MediaItemConfig } from '../specs/types.nitro';

const factory =
  NitroModules.createHybridObject<MediaItemFactory>('MediaItemFactory');

/**
 * Imperative API for creating MediaItem instances.
 *
 * @example
 * ```ts
 * const item = MediaItem.create({ uri: 'https://example.com/song.mp3', title: 'My Song' })
 * const item = MediaItem.fromUri('https://example.com/song.mp3')
 * ```
 */
export const MediaItem = {
  /**
   * Create a media item from a full configuration.
   */
  create(config: MediaItemConfig): MediaItemHybrid {
    return factory.create(config);
  },

  /**
   * Create a media item from just a URI.
   * Metadata will be empty; MIME type will be inferred.
   */
  fromUri(uri: string): MediaItemHybrid {
    return factory.fromUri(uri);
  },
};
