import { createElement, type RefObject } from 'react';
import type { ViewProps } from 'react-native';
import { getHostComponent } from 'react-native-nitro-modules';
import type { PlaybackEngine as PlaybackEngineHybrid } from '../specs/PlaybackEngine.nitro';
import type {
  ResizeMode,
  SurfaceType,
  FullscreenConfig,
  VideoTrackSelection,
  SubtitleTrackSelection,
  AudioTrackSelection,
} from '../specs/types.nitro';
import type {
  VideoViewProps as NitroVideoViewProps,
  VideoViewMethods,
} from '../specs/VideoView.nitro';
import { VideoViewConfig } from '../nitrogen-configs';
import { useVideoViewCallbacks } from './useVideoViewCallbacks';

const NativeVideoView = getHostComponent<NitroVideoViewProps, VideoViewMethods>(
  'VideoView',
  () => VideoViewConfig
);

export interface VideoViewRef {
  startPictureInPicture(): void;
  stopPictureInPicture(): void;
  /** Non-native fullscreen (window reparenting). No pause. Custom controls via JS. */
  enterFullscreen(config?: FullscreenConfig): void;
  exitFullscreen(): void;
  isFullscreen(): boolean;
  /**
   * Native fullscreen (AVPlayerViewController on iOS).
   * Provides system controls (scrubber, AirPlay, subtitles).
   * Causes a momentary pause on exit which is auto-resumed.
   */
  enterNativeFullscreen(): void;
  /**
   * Whether the device supports Picture-in-Picture.
   * iOS: always true (iOS 14+). Android: checks PackageManager.FEATURE_PICTURE_IN_PICTURE.
   */
  isPipSupported(): boolean;
}

export interface VideoViewProps extends ViewProps {
  /** The PlaybackEngine instance to render video from. */
  engine: PlaybackEngineHybrid;
  resizeMode?: ResizeMode;
  pipEnabled?: boolean;
  onPipStart?: () => void;
  onPipStop?: () => void;
  /** Called when fullscreen mode is entered. */
  onFullscreenEnter?: () => void;
  /** Called when fullscreen mode is exited. */
  onFullscreenExit?: () => void;
  /**
   * The type of rendering surface to use (Android only).
   * - 'surfaceView' (default): Dedicated surface, best performance, but doesn't
   *   support View animations/transforms.
   * - 'textureView': Renders through GPU composition pipeline, supports View
   *   animations/transforms but slightly slower.
   */
  surfaceType?: SurfaceType;
  /**
   * Video track selection. Controls which video track/resolution is used.
   * - `{ type: 'auto' }` — ABR (default)
   * - `{ type: 'disabled' }` — audio only
   * - `{ type: 'resolution', value: 480 }` — cap to height
   * - `{ type: 'index', value: 0 }` — select by index (Android only)
   */
  selectedVideoTrack?: VideoTrackSelection;
  /**
   * Subtitle track selection. Controls which subtitle/caption track is displayed.
   * - `{ type: 'auto' }` — system language preference (default)
   * - `{ type: 'disabled' }` — hide subtitles
   * - `{ type: 'language', value: 'en' }` — select by BCP-47 language code
   * - `{ type: 'index', value: '0' }` — select by track index
   */
  selectedSubtitleTrack?: SubtitleTrackSelection;
  /**
   * Audio track selection. Controls which audio track is used.
   * - `{ type: 'auto' }` — system language preference (default)
   * - `{ type: 'language', value: 'en' }` — select by BCP-47 language code
   * - `{ type: 'index', value: '0' }` — select by track index
   */
  selectedAudioTrack?: AudioTrackSelection;
  /** Ref to imperative methods (startPictureInPicture, stopPictureInPicture, enterFullscreen, exitFullscreen). */
  videoRef?: RefObject<VideoViewRef | null>;
}

const DEFAULT_VIDEO_TRACK: VideoTrackSelection = { type: 'auto' };
const DEFAULT_SUBTITLE_TRACK: SubtitleTrackSelection = { type: 'auto' };
const DEFAULT_AUDIO_TRACK: AudioTrackSelection = { type: 'auto' };

/**
 * React Native component for rendering video from a PlaybackEngine.
 *
 * The engine handles all playback logic. This component only provides
 * a rendering surface. Unmounting does NOT stop playback.
 *
 * Attachment lifecycle:
 * - hybridRef fires once when the native view mounts -> initial attachEngine
 * - useEffect([engine]) fires when the engine prop changes -> re-attach
 * - useEffect cleanup on unmount -> detachEngine
 *
 * The attachedEngineRef prevents double-attaching the same engine
 * (hybridRef and useEffect can overlap on mount).
 */
export function VideoView({
  engine,
  resizeMode = 'contain',
  pipEnabled = false,
  onPipStart,
  onPipStop,
  onFullscreenEnter,
  onFullscreenExit,
  surfaceType = 'surfaceView',
  selectedVideoTrack = DEFAULT_VIDEO_TRACK,
  selectedSubtitleTrack = DEFAULT_SUBTITLE_TRACK,
  selectedAudioTrack = DEFAULT_AUDIO_TRACK,
  videoRef,
  ...viewProps
}: VideoViewProps): React.JSX.Element {
  const { pipStartCb, pipStopCb, fullscreenEnterCb, fullscreenExitCb, hybridRefCb } =
    useVideoViewCallbacks({ engine, onPipStart, onPipStop, onFullscreenEnter, onFullscreenExit, videoRef });

  return createElement(NativeVideoView, {
    ...viewProps,
    resizeMode,
    pipEnabled,
    surfaceType,
    selectedVideoTrack,
    selectedSubtitleTrack,
    selectedAudioTrack,
    onPipStart: pipStartCb,
    onPipStop: pipStopCb,
    onFullscreenEnter: fullscreenEnterCb,
    onFullscreenExit: fullscreenExitCb,
    hybridRef: hybridRefCb,
  });
}
