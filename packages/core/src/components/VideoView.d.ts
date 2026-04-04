import { type RefObject } from 'react';
import type { ViewProps } from 'react-native';
import type { PlaybackEngine as PlaybackEngineHybrid } from '../specs/PlaybackEngine.nitro';
import type { ResizeMode, SurfaceType, FullscreenConfig, SubtitleTrackSelection, AudioTrackSelection } from '../specs/types.nitro';
export interface VideoViewRef {
    startPictureInPicture(): void;
    stopPictureInPicture(): void;
    enterFullscreen(config?: FullscreenConfig): void;
    exitFullscreen(): void;
    isFullscreen(): boolean;
    enterNativeFullscreen(): void;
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
    selectedSubtitleTrack?: SubtitleTrackSelection;
    selectedAudioTrack?: AudioTrackSelection;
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
export declare function VideoView({ engine, resizeMode, pipEnabled, onPipStart, onPipStop, onFullscreenEnter, onFullscreenExit, surfaceType, selectedVideoTrack, selectedSubtitleTrack, selectedAudioTrack, videoRef, ...viewProps }: VideoViewProps): React.JSX.Element;
//# sourceMappingURL=VideoView.d.ts.map