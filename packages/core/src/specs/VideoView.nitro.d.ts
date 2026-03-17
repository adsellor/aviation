import type { HybridView, HybridViewProps, HybridViewMethods } from 'react-native-nitro-modules';
import type { ResizeMode, SurfaceType, FullscreenConfig } from './types.nitro';
import type { PlaybackEngine } from './PlaybackEngine.nitro';
/**
 * Props for the VideoView — set from React.
 */
export interface VideoViewProps extends HybridViewProps {
    /** How the video should be scaled within the view bounds. Default 'contain'. */
    resizeMode: ResizeMode;
    /** Enable Picture-in-Picture. Default false. */
    pipEnabled: boolean;
    /** Called when PiP starts. */
    onPipStart: () => void;
    /** Called when PiP stops. */
    onPipStop: () => void;
    /**
     * The type of rendering surface to use (Android only).
     * - 'surfaceView' (default): Dedicated surface, best performance, but doesn't
     *   support View animations/transforms.
     * - 'textureView': Renders through GPU composition pipeline, supports View
     *   animations/transforms but slightly slower.
     */
    surfaceType: SurfaceType;
    /** Called when fullscreen mode is entered. */
    onFullscreenEnter: () => void;
    /** Called when fullscreen mode is exited. */
    onFullscreenExit: () => void;
}
/**
 * Methods for the VideoView — called via hybridRef.
 */
export interface VideoViewMethods extends HybridViewMethods {
    /** Attach a PlaybackEngine to render its video output. */
    attachEngine(engine: PlaybackEngine): void;
    /** Detach the current engine. Video surface goes blank. */
    detachEngine(): void;
    /** Programmatically start Picture-in-Picture. */
    startPictureInPicture(): void;
    /** Programmatically stop Picture-in-Picture. */
    stopPictureInPicture(): void;
    /** Enter fullscreen mode. On iOS: presents modal AVPlayerViewController. On Android: expands to Activity window with system UI hidden. */
    enterFullscreen(config?: FullscreenConfig): void;
    /** Exit fullscreen mode. Returns to inline playback. */
    exitFullscreen(): void;
    /** Whether the view is currently in fullscreen mode. */
    isFullscreen(): boolean;
}
/**
 * VideoView renders video content from a PlaybackEngine.
 *
 * The PlaybackEngine handles all playback logic. This component
 * only provides a rendering surface (AVPlayerLayer on iOS,
 * SurfaceView on Android).
 *
 * Unmounting VideoView does NOT stop playback — audio continues.
 */
export type VideoView = HybridView<VideoViewProps, VideoViewMethods>;
//# sourceMappingURL=VideoView.nitro.d.ts.map