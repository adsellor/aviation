import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { Platform } from 'react-native';
import { callback } from 'react-native-nitro-modules';
import type { PlaybackEngine as PlaybackEngineHybrid } from '../specs/PlaybackEngine.nitro';
import type { FullscreenConfig } from '../specs/types.nitro';
import type { VideoView as NitroVideoView } from '../specs/VideoView.nitro';
import type { VideoViewRef } from './VideoView';

const NOOP_CALLBACK = callback(() => {});

interface UseVideoViewCallbacksArgs {
  engine: PlaybackEngineHybrid;
  onPipStart?: () => void;
  onPipStop?: () => void;
  onFullscreenEnter?: () => void;
  onFullscreenExit?: () => void;
  videoRef?: RefObject<VideoViewRef | null>;
}

/**
 * Extracts callback memoization and imperative ref wiring from VideoView.
 *
 * Handles:
 * - Nitro callback wrapping with NOOP_CALLBACK to prevent Fabric updateProps spam
 * - Engine attach/detach lifecycle via hybridRef callback
 * - Imperative videoRef exposure (PiP, fullscreen methods)
 */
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
      enterNativeFullscreen() {
        // enterNativeFullscreen is iOS-only, implemented in Swift.
        // On the native side it's not part of the Nitro spec, so we call it
        // via the hybridRef's underlying object if available.
        const ref = hybridViewRef.current as any;
        if (typeof ref?.enterNativeFullscreen === 'function') {
          ref.enterNativeFullscreen();
        } else {
          // Fallback: use regular fullscreen
          hybridViewRef.current?.enterFullscreen();
        }
      },
      isPipSupported() {
        if (Platform.OS === 'ios') return true;
        // On Android, check via the native hybridRef if available,
        // otherwise assume not supported.
        const ref = hybridViewRef.current as any;
        if (typeof ref?.isPipSupported === 'function') {
          return ref.isPipSupported();
        }
        return false;
      },
    };
    return () => {
      (videoRef as React.MutableRefObject<VideoViewRef | null>).current = null;
    };
  }, [videoRef]);

  // Memoize Nitro callback wrappers to prevent Fabric updateProps spam.
  // Without this, every re-render (e.g., from useMediaPosition at 10Hz)
  // creates new callback refs -> Fabric sees "changed" props -> updateProps loop.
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
        // Initial attach — only if useEffect hasn't already done it.
        if (attachedEngineRef.current !== engine) {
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
