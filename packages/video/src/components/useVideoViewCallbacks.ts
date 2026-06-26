import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  type RefObject,
} from 'react';
import { Platform } from 'react-native';
import { callback } from 'react-native-nitro-modules';
import type { PlaybackEngineInstance as PlaybackEngineHybrid } from '@react-native-aviation/core';
import type { FullscreenConfig } from '../types';
import type { NitroVideoView } from '@react-native-aviation/core';
import type { VideoViewRef } from './VideoView';
import {
  createVideoViewAttachmentState,
  detachVideoView,
  syncVideoViewAttachment,
} from './videoViewAttachment';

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
  const attachmentRef = useRef(
    createVideoViewAttachmentState<PlaybackEngineHybrid>()
  );

  const detachAttachedView = useCallback(() => {
    detachVideoView(attachmentRef.current);
  }, []);

  const attachCurrentView = useCallback(
    (engineToAttach: PlaybackEngineHybrid | undefined) => {
      syncVideoViewAttachment(
        attachmentRef.current,
        hybridViewRef.current,
        engineToAttach
      );
    },
    []
  );

  useEffect(() => {
    attachCurrentView(engine);
  }, [attachCurrentView, engine]);

  useEffect(
    () => () => {
      detachAttachedView();
      hybridViewRef.current = null;
    },
    [detachAttachedView]
  );

  // Expose the imperative API via useImperativeHandle instead of writing
  // videoRef.current during render. The handle only reads hybridViewRef (a
  // stable ref) at call time, so it never needs to be rebuilt; React assigns
  // it on mount and clears it on unmount.
  useImperativeHandle(
    videoRef,
    () => ({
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
    }),
    []
  );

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
      callback((ref: NitroVideoView | null) => {
        if (hybridViewRef.current != null && hybridViewRef.current !== ref) {
          detachAttachedView();
        }

        hybridViewRef.current = ref;
        attachCurrentView(engine);
      }),
    [attachCurrentView, detachAttachedView, engine]
  );

  return {
    pipStartCb,
    pipStopCb,
    fullscreenEnterCb,
    fullscreenExitCb,
    hybridRefCb,
  };
}
