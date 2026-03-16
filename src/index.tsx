// ─── Top-level API ──────────────────────────────────────────────────

export { Aviation } from './Aviation';
export type { SetupOptions, RemoteCommandHandler } from './Aviation';

// ─── Singleton-backed hooks ─────────────────────────────────────────

export { usePlayback } from './hooks/usePlayback';
export type { PlaybackInfo } from './hooks/usePlayback';
export { useMediaPosition } from './hooks/useMediaPosition';
export { useQueueState } from './hooks/useQueueState';
export type { QueueStateInfo } from './hooks/useQueueState';
export { useAdState } from './hooks/useAdState';
export type { AdStateInfo } from './hooks/useAdState';

// ─── Imperative API ─────────────────────────────────────────────────

export { PlaybackEngine } from './imperative/PlaybackEngine';
export { AudioSession } from './imperative/AudioSession';
export { MediaItem } from './imperative/MediaItem';

// ─── Components ─────────────────────────────────────────────────────

export { VideoView } from './components/VideoView';

// ─── Types ──────────────────────────────────────────────────────────

export type { VideoViewProps, VideoViewRef } from './components/VideoView';

// Re-export spec types for consumers
export type {
  PlaybackState,
  MediaType,
  MediaPosition,
  RepeatMode,
  AudioSessionCategory,
  AudioSessionMode,
  AudioSessionConfig,
  MediaItemConfig,
  NowPlayingInfo,
  RemoteCommand,
  RemoteCommandEvent,
  DrmType,
  ResizeMode,
  SurfaceType,
  RouteChangeReason,
  ItemSource,
  AdBreakInfo,
  AdInfo,
  AdsConfig,
  CuePoint,
  PlaybackMetricEvent,
  PlaybackMetricType,
  TtffSource,
  PreloadConfig,
  BufferConfig,
  CacheConfig,
} from './specs/types.nitro';

// Ads controller interface (for plugin implementors)
export type { AdsController } from './specs/AdsController.nitro';

// Re-export HybridObject instance types for advanced usage
export type { PlaybackEngine as PlaybackEngineInstance } from './specs/PlaybackEngine.nitro';
export type { AudioSession as AudioSessionInstance } from './specs/AudioSession.nitro';
export type { MediaItem as MediaItemInstance } from './specs/MediaItem.nitro';
