export { createAviation } from './Aviation';
export type {
  Aviation,
  AviationPlayer,
  CreateAviationOptions,
  AudioFocusPolicy,
  CreatePlayerOptions,
  PlayerLifecycleState,
  SetQueueOptions,
  RemoteCommandHandler,
} from './Aviation';
export type {
  AviationStore,
  AviationCacheEvent,
  CastStateSnapshot,
} from './store';
export { AviationProvider, useAviationPlayer } from './AviationContext';
export type {
  MediaPlugin,
  PluginContext,
  PluginPlayer,
  PluginStatus,
} from './plugins/MediaPlugin';
export type { PlaybackOutputHandle } from './ports/PlaybackOutput';
export { AudioPlugin } from './plugins/AudioPlugin';
export { CachePlugin } from './plugins/CachePlugin';
export { PreloadPlugin } from './plugins/PreloadPlugin';
export { BufferPlugin } from './plugins/BufferPlugin';
export type { LogLevel, AviationLogger } from './logger';
export { devWarn } from './logger';

export { AviationError } from './errors';
export type { AviationErrorCode } from './errors';

export { usePlayer } from './hooks/usePlayer';
export type { PlayerState } from './hooks/usePlayer';
export { usePlayerActions } from './hooks/usePlayerActions';
export type { PlayerActions } from './hooks/usePlayerActions';
export { useAviationReady } from './hooks/useAviationReady';
export { usePlayback } from './hooks/usePlayback';
export type { PlaybackInfo } from './hooks/usePlayback';
export { usePlaybackFor } from './hooks/usePlaybackFor';
export type {
  ScopedPlaybackInfo,
  PlaybackItemRef,
} from './hooks/usePlaybackFor';
export { useMediaPosition } from './hooks/useMediaPosition';
export { useMediaPositionFor } from './hooks/useMediaPositionFor';
export { useQueueState } from './hooks/useQueueState';
export type { QueueStateInfo } from './hooks/useQueueState';
export { useAdState } from './hooks/useAdState';
export type { AdStateInfo } from './hooks/useAdState';
export { useInterruption } from './hooks/useInterruption';
export { useAudioRoute } from './hooks/useAudioRoute';
export { useCastState } from './hooks/useCastState';
export type { CastStateInfo } from './hooks/useCastState';

export { PlaybackEngine } from './imperative/PlaybackEngine';
export { AudioSession } from './imperative/AudioSession';
export { MediaItem } from './imperative/MediaItem';
export type { MediaSource } from './imperative/MediaItem';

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
  RouteChangeReason,
  ItemSource,
  AdBreakInfo,
  AdInfo,
  AdsConfig,
  CuePoint,
  PlaybackMetricEvent,
  PlaybackMetricType,
  TtffSource,
  AviationInterruptionMode,
  BecomingNoisyBehavior,
  RoutePortType,
  AudioRouteDescriptor,
  AudioRouteChangeEvent,
  DomainEventType,
  DomainEvent,
  PreloadConfig,
  BufferConfig,
  CacheConfig,
  CastState,
  CastDevice,
  VideoTrackSelection,
  VideoTrackSelectionType,
  SubtitleTrackSelection,
  SubtitleTrackSelectionType,
  AudioTrackSelection,
  AudioTrackSelectionType,
  SubtitleTrack,
  AudioTrack,
  AvailableTracks,
} from './specs/types.nitro';

// Ads controller interface (for plugin implementors)
export type { AdsController } from './specs/AdsController.nitro';

// Re-export HybridObject instance types for advanced usage
export type { PlaybackEngine as PlaybackEngineInstance } from './specs/PlaybackEngine.nitro';
export type { AudioSession as AudioSessionInstance } from './specs/AudioSession.nitro';
export type { MediaItem as MediaItemInstance } from './specs/MediaItem.nitro';

// Re-export view specs and configs for the video package
export type {
  VideoViewProps as NitroVideoViewProps,
  VideoViewMethods,
  VideoView as NitroVideoView,
} from './specs/VideoView.nitro';
export type {
  AirPlayButtonProps as NitroAirPlayButtonProps,
  AirPlayButtonMethods,
} from './specs/AirPlayButton.nitro';
export { VideoViewConfig, AirPlayButtonConfig } from './nitrogen-configs';

// ─── Video surface (folded from @react-native-aviation/video) ────────

export { VideoPlugin } from './video/VideoPlugin';
export { VideoView } from './video/components/VideoView';
export type { VideoViewProps, VideoViewRef } from './video/components/VideoView';
export { AirPlayButton } from './video/components/AirPlayButton';
export type { AirPlayButtonProps } from './video/components/AirPlayButton';
export type {
  VideoSource,
  ResizeMode,
  SurfaceType,
  FullscreenConfig,
} from './video/types';
