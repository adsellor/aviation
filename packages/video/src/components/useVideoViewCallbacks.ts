import { useMemo, useRef, type RefObject } from 'react';
import { Platform } from 'react-native';
import { callback } from 'react-native-nitro-modules';
import type { PlaybackEngineInstance as PlaybackEngineHybrid } from '@react-native-aviation/core';
import type { FullscreenConfig } from '../types';
import type { NitroVideoView } from '@react-native-aviation/core';
import type { VideoViewRef } from './VideoView';

const NOOP_CALLBACK = callback(() => {});

type NitroVideoViewWithPipProbe = NitroVideoView & {
  isPipSupported?: () => boolean;
};

function hasPipProbe(
  view: NitroVideoView | null
): view is NitroVideoViewWithPipProbe & { isPipSupported: () => boolean } {
  return (
    view != null &&
    typeof (view as NitroVideoViewWithPipProbe).isPipSupported === 'function'
  );
}

interface UseVideoViewCallbacksArgs {
  engine: PlaybackEngineHybrid | undefined;
  onPipStart?: () => void;
  onPipStop?: () => void;
  onFullscreenEnter?: () => void;
  onFullscreenExit?: () => void;
  videoRef?: RefObject<VideoViewRef | null>;
}

export function useVideoViewCallbacks(args: UseVideoViewCallbacksArgs) {
  const {
    engine,
    onPipStart,
    onPipStop,
    onFullscreenEnter,
    onFullscreenExit,
    videoRef,
  } = args;
  const hybridViewRef = useRef<NitroVideoView | null>(null);
  const attachedEngineRef = useRef<PlaybackEngineHybrid | null>(null);

  if (videoRef) {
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
      enterNativeFullscreen() {
        hybridViewRef.current?.enterNativeFullscreen();
      },
      isPipSupported() {
        if (Platform.OS === 'ios') return true;
        const ref = hybridViewRef.current;
        return hasPipProbe(ref) ? ref.isPipSupported() : false;
      },
    };
  }

  // Memoize callback wrappers; without this every re-render (e.g. useMediaPosition at 10Hz)
  // creates new refs → Fabric updateProps loop.
  const pipStartCb = useMemo(
    () => (onPipStart ? callback(onPipStart) : NOOP_CALLBACK),
    [onPipStart]
  );
  const pipStopCb = useMemo(
    () => (onPipStop ? callback(onPipStop) : NOOP_CALLBACK),
    [onPipStop]
  );
  const fullscreenEnterCb = useMemo(
    () => (onFullscreenEnter ? callback(onFullscreenEnter) : NOOP_CALLBACK),
    [onFullscreenEnter]
  );
  const fullscreenExitCb = useMemo(
    () => (onFullscreenExit ? callback(onFullscreenExit) : NOOP_CALLBACK),
    [onFullscreenExit]
  );

  const hybridRefCb = useMemo(
    () =>
      callback((ref: NitroVideoView) => {
        hybridViewRef.current = ref;

        const previous = attachedEngineRef.current;
        if (previous != null && previous !== engine) {
          ref.detachEngine();
          attachedEngineRef.current = null;
        }

        if (engine != null && attachedEngineRef.current !== engine) {
          ref.attachEngine(engine);
          attachedEngineRef.current = engine;
        }
      }),
    [engine]
  );

  return {
    pipStartCb,
    pipStopCb,
    fullscreenEnterCb,
    fullscreenExitCb,
    hybridRefCb,
  };
}
