import type { MediaItem as MediaItemHybrid } from './specs/MediaItem.nitro';
import type { PlaybackState, MediaPosition, ItemSource, AdBreakInfo, AdInfo, PlaybackMetricEvent, CastState, CastDevice } from './specs/types.nitro';
/** Subscriber callback. */
type Listener = () => void;
export interface CastStateSnapshot {
    state: CastState;
    device: CastDevice | undefined;
    isConnected: boolean;
}
export declare const store: {
    readonly playbackState: PlaybackState;
    readonly mediaPosition: MediaPosition;
    readonly currentItem: MediaItemHybrid | undefined;
    readonly currentItemSource: ItemSource;
    readonly queueIndex: number;
    readonly error: AviationError | undefined;
    readonly isPlayingAd: boolean;
    readonly currentAdBreak: AdBreakInfo | undefined;
    readonly currentAd: AdInfo | undefined;
    readonly lastCacheEvent: {
        uri: string;
        hit: boolean;
        bytes: number;
    } | undefined;
    readonly lastPlaybackMetric: PlaybackMetricEvent | undefined;
    getCastStateSnapshot(): CastStateSnapshot;
    subscribeState(cb: Listener): () => void;
    subscribePosition(cb: Listener): () => void;
    subscribeCurrentItem(cb: Listener): () => void;
    subscribeError(cb: Listener): () => void;
    subscribeQueue(cb: Listener): () => void;
    subscribeAdState(cb: Listener): () => void;
    subscribeCacheEvent(cb: Listener): () => void;
    subscribePlaybackMetric(cb: Listener): () => void;
    subscribeCastState(cb: Listener): () => void;
    setPlaybackState(state: PlaybackState): void;
    setMediaPosition(position: MediaPosition): void;
    setCurrentItem(item: MediaItemHybrid | undefined, source: ItemSource, queueIndex: number): void;
    setError(message: string, nativeCode: string): void;
    notifyQueueEnd(): void;
    setPlaybackMetric(event: PlaybackMetricEvent): void;
    setAdPlaying(adBreak: AdBreakInfo): void;
    setAdBreakEnded(): void;
    setCurrentAd(ad: AdInfo | undefined): void;
    clearAdState(): void;
    setCastState(snapshot: CastStateSnapshot): void;
    reset(): void;
};
export {};
//# sourceMappingURL=store.d.ts.map