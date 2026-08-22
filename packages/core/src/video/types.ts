import type { DrmType, VideoMediaType } from '../specs/types.nitro';

export type { VideoMediaType };


export interface VideoSource {
  uri: string;
  mediaType: VideoMediaType;
  headers?: Record<string, string>;
  drmType?: DrmType;
  drmLicenseUri?: string;
  drmHeaders?: Record<string, string>;
  startPositionMs?: number;
  title?: string;
  artist?: string;
  artworkUri?: string;
}

export type ResizeMode = 'contain' | 'cover' | 'stretch';

export type SurfaceType = 'surfaceView' | 'textureView';

export interface FullscreenConfig {
  /** Auto-rotate to landscape when the video is landscape. Default true. */
  autoRotate?: boolean;
}
