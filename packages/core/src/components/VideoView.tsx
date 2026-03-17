import { createElement, useEffect, useRef, type RefObject } from 'react';
import type { ViewProps } from 'react-native';
import { getHostComponent, callback } from 'react-native-nitro-modules';
import type { PlaybackEngine as PlaybackEngineHybrid } from '../specs/PlaybackEngine.nitro';
import type {
  ResizeMode,
  SurfaceType,
  FullscreenConfig,
} from '../specs/types.nitro';
import type {
  VideoViewProps as NitroVideoViewProps,
  VideoViewMethods,
  VideoView as NitroVideoView,
} from '../specs/VideoView.nitro';
import VideoViewConfig from '../../nitrogen/generated/shared/json/VideoViewConfig.json';

const NativeVideoView = getHostComponent<NitroVideoViewProps, VideoViewMethods>(
  'VideoView',
  () => VideoViewConfig
);

const NOOP_CALLBACK = callback(() => {});

export interface VideoViewRef {
  startPictureInPicture(): void;
  stopPictureInPicture(): void;
  enterFullscreen(config?: FullscreenConfig): void;
  exitFullscreen(): void;
  isFullscreen(): boolean;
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
  /** Ref to imperative methods (startPictureInPicture, stopPictureInPicture, enterFullscreen, exitFullscreen). */
  videoRef?: RefObject<VideoViewRef | null>;
}

/**
 * React Native component for rendering video from a PlaybackEngine.
 *
 * The engine handles all playback logic. This component only provides
 * a rendering surface. Unmounting does NOT stop playback.
 *
 * Attachment lifecycle:
 * - hybridRef fires once when the native view mounts → initial attachEngine
 * - useEffect([engine]) fires when the engine prop changes → re-attach
 * - useEffect cleanup on unmount → detachEngine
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
  videoRef,
  ...viewProps
}: VideoViewProps): React.JSX.Element {
  const hybridViewRef = useRef<NitroVideoView | null>(null);
  const attachedEngineRef = useRef<PlaybackEngineHybrid | null>(null);

  // Handle engine changes and cleanup on unmount.
  useEffect(() => {
    if (hybridViewRef.current && attachedEngineRef.current !== engine) {
      hybridViewRef.current.attachEngine(engine);
      attachedEngineRef.current = engine;
    }
    return () => {
      if (hybridViewRef.current) {
        hybridViewRef.current.detachEngine();
        hybridViewRef.current = null;
        attachedEngineRef.current = null;
      }
    };
  }, [engine]);

  // Expose imperative methods via videoRef.
  useEffect(() => {
    if (!videoRef) return;
    (videoRef as React.MutableRefObject<VideoViewRef | null>).current = {
      startPictureInPicture() {
        hybridViewRef.current?.startPictureInPicture();
      },
      stopPictureInPicture() {
        hybridViewRef.current?.stopPictureInPicture();
      },
      enterFullscreen(config?: FullscreenConfig) {
        hybridViewRef.current?.enterFullscreen(config);
      },
      exitFullscreen() {
        hybridViewRef.current?.exitFullscreen();
      },
      isFullscreen() {
        return hybridViewRef.current?.isFullscreen() ?? false;
      },
    };
    return () => {
      (videoRef as React.MutableRefObject<VideoViewRef | null>).current = null;
    };
  }, [videoRef]);

  const pipStartCb = onPipStart ? callback(onPipStart) : NOOP_CALLBACK;
  const pipStopCb = onPipStop ? callback(onPipStop) : NOOP_CALLBACK;
  const fullscreenEnterCb = onFullscreenEnter
    ? callback(onFullscreenEnter)
    : NOOP_CALLBACK;
  const fullscreenExitCb = onFullscreenExit
    ? callback(onFullscreenExit)
    : NOOP_CALLBACK;

  return createElement(NativeVideoView, {
    ...viewProps,
    resizeMode,
    pipEnabled,
    surfaceType,
    onPipStart: pipStartCb,
    onPipStop: pipStopCb,
    onFullscreenEnter: fullscreenEnterCb,
    onFullscreenExit: fullscreenExitCb,
    hybridRef: callback((ref: NitroVideoView) => {
      hybridViewRef.current = ref;
      // Initial attach — only if useEffect hasn't already done it.
      if (attachedEngineRef.current !== engine) {
        ref.attachEngine(engine);
        attachedEngineRef.current = engine;
      }
    }),
  });
}
