import { createElement, useState, type RefObject } from 'react';
import { Modal, StyleSheet, View, type ViewProps } from 'react-native';
import { getHostComponent } from 'react-native-nitro-modules';
import { Aviation } from '@react-native-aviation/core';
import type { PlaybackEngineInstance as PlaybackEngineHybrid } from '@react-native-aviation/core';
import type {
  VideoTrackSelection,
  SubtitleTrackSelection,
  AudioTrackSelection,
} from '@react-native-aviation/core';
import type { ResizeMode, SurfaceType, FullscreenConfig, VideoSource } from '../types';
import type {
  NitroVideoViewProps,
  VideoViewMethods,
} from '@react-native-aviation/core';
import { VideoViewConfig } from '@react-native-aviation/core';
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
  /** Native fullscreen (AVPlayerViewController on iOS). Momentary pause on exit is auto-resumed. */
  enterNativeFullscreen(): void;
  /** iOS: always true (iOS 14+). Android: checks PackageManager.FEATURE_PICTURE_IN_PICTURE. */
  isPipSupported(): boolean;
}

export interface VideoViewProps extends ViewProps {
  /** Media source. Changing this prop loads the new source automatically. */
  source?: VideoSource;
  /** When true (default), `source` loads and plays. When false, loads only. */
  autoPlay?: boolean;
  /** Defaults to the singleton from `Aviation.getEngine()`. Override for multi-engine setups. */
  engine?: PlaybackEngineHybrid;
  resizeMode?: ResizeMode;
  pipEnabled?: boolean;
  onPipStart?: () => void;
  onPipStop?: () => void;
  onFullscreenEnter?: () => void;
  onFullscreenExit?: () => void;
  /**
   * Android rendering surface.
   * - `surfaceView` (default): best performance, no View transforms.
   * - `textureView`: supports transforms/animations, slightly slower.
   */
  surfaceType?: SurfaceType;
  /** `auto` (default) | `disabled` | `{ type: 'resolution', value }` | `{ type: 'index', value }` (Android). */
  selectedVideoTrack?: VideoTrackSelection;
  /** `auto` (default) | `disabled` | `{ type: 'language', value: 'en' }` | `{ type: 'index', value }`. */
  selectedSubtitleTrack?: SubtitleTrackSelection;
  /** `auto` (default) | `{ type: 'language', value: 'en' }` | `{ type: 'index', value }`. */
  selectedAudioTrack?: AudioTrackSelection;
  /**
   * Subtree rendered above the video while `enterFullscreen()` is active.
   * Unmounted on exit. Not used by `enterNativeFullscreen()`.
   */
  fullscreenControls?: React.ReactNode;
  /**
   * VAST/VMAP ad tag URL for pre-roll ads. Requires `enableIMAds()` first.
   * Updating triggers a new ad request on the next content load.
   */
  adTagUrl?: string;
  videoRef?: RefObject<VideoViewRef | null>;
  /**
   * Hint that this view lives in a recycling container. Nitro recycling is
   * class-level so this is documentation-only — pass a unique `key` to force
   * a fresh native view.
   */
  recycle?: boolean;
}

const DEFAULT_VIDEO_TRACK: VideoTrackSelection = { type: 'auto' };
const DEFAULT_SUBTITLE_TRACK: SubtitleTrackSelection = { type: 'auto' };
const DEFAULT_AUDIO_TRACK: AudioTrackSelection = { type: 'auto' };
const EMPTY_SOURCE: VideoSource = { uri: '', mediaType: 'videoOnDemand' };

export function VideoView({
  source,
  autoPlay = true,
  engine: engineProp,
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
  fullscreenControls,
  adTagUrl,
  videoRef,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  recycle: _recycle = false,
  ...viewProps
}: VideoViewProps): React.JSX.Element {
  const engine = engineProp ?? Aviation.tryGetEngine();
  const [isFullscreen, setIsFullscreen] = useState(false);

  const handleFullscreenEnter = () => {
    setIsFullscreen(true);
    onFullscreenEnter?.();
  };

  const handleFullscreenExit = () => {
    setIsFullscreen(false);
    onFullscreenExit?.();
  };

  const { pipStartCb, pipStopCb, fullscreenEnterCb, fullscreenExitCb, hybridRefCb } =
    useVideoViewCallbacks({
      engine,
      onPipStart,
      onPipStop,
      onFullscreenEnter: handleFullscreenEnter,
      onFullscreenExit: handleFullscreenExit,
      videoRef,
    });

  return (
    <>
      {createElement(NativeVideoView, {
        ...viewProps,
        resizeMode,
        pipEnabled,
        surfaceType,
        selectedVideoTrack,
        selectedSubtitleTrack,
        selectedAudioTrack,
        adTagUrl: adTagUrl ?? '',
        source: source ?? EMPTY_SOURCE,
        autoPlay,
        onPipStart: pipStartCb,
        onPipStop: pipStopCb,
        onFullscreenEnter: fullscreenEnterCb,
        onFullscreenExit: fullscreenExitCb,
        hybridRef: hybridRefCb,
      })}
      {fullscreenControls != null && (
        <Modal
          visible={isFullscreen}
          transparent
          animationType="none"
          statusBarTranslucent
          supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
          onRequestClose={() => {}}
        >
          <View style={styles.fullscreenOverlay}>{fullscreenControls}</View>
        </Modal>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  fullscreenOverlay: {
    flex: 1,
  },
});
