// ─── Enums (string unions -> native enums) ──────────────────────────

/**
 * PlaybackState — Domain-level state of the playback engine.
 *
 * Maps 1:1 to the C++ PlaybackState enum. This is the engine's own
 * state, not the underlying decoder's state.
 *
 * 'buffering' means "was playing, now rebuffering" — distinct from
 * the initial loading state.
 */
export type PlaybackState =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'playing'
  | 'paused'
  | 'buffering'
  | 'stopped'
  | 'error';

/**
 * MediaType — Classifies media content by type and delivery method.
 *
 * Used by adapters to configure platform-specific behavior
 * (e.g., audio-only rendering, video surface setup, live buffering).
 */
export type MediaType =
  | 'audioOnDemand'
  | 'videoOnDemand'
  | 'audioLive'
  | 'videoLive';

/**
 * VideoMediaType — Media types valid for VideoView.
 *
 * Only video types are accepted. Audio-only types ('audioOnDemand',
 * 'audioLive') are not valid for a video rendering surface.
 */
export type VideoMediaType = 'videoOnDemand' | 'videoLive';

/**
 * VideoSource — Source configuration for VideoView.
 *
 * Passed as the `source` prop on `<VideoView>`. The view creates a
 * MediaItem from this config and loads (or loads + plays, depending
 * on `autoPlay`) on the attached engine.
 */
export interface VideoSource {
  uri: string;
  mediaType: VideoMediaType;
  headers?: Record<string, string>;
  drmType?: DrmType;
  drmLicenseUri?: string;
  drmHeaders?: Record<string, string>;
  startPositionMs?: number;
  title?: string;
  artist?: string;
  artworkUri?: string;
}

/**
 * ItemSource — How the current media item was loaded.
 *
 * Tracks the origin of the current item so consumers (UI, analytics)
 * can react appropriately.
 */
export type ItemSource = 'queue' | 'direct' | 'external' | 'none';

export type RepeatMode = 'off' | 'one' | 'all';

export type AudioSessionCategory =
  | 'ambient'
  | 'soloAmbient'
  | 'playback'
  | 'playAndRecord';

export type AudioSessionMode =
  | 'default'
  | 'moviePlayback'
  | 'spokenAudio'
  | 'voiceChat'
  | 'videoChat';

export type DrmType = 'fairplay' | 'widevine' | 'clearkey';

export type ResizeMode = 'contain' | 'cover' | 'stretch';

export type VideoTrackSelectionType =
  | 'auto'
  | 'disabled'
  | 'resolution'
  | 'index';

export interface VideoTrackSelection {
  type: VideoTrackSelectionType;
  value?: number;
}

// ─── Subtitle & Audio Track Selection ────────────────────────────────

export type SubtitleTrackSelectionType =
  | 'auto'
  | 'disabled'
  | 'language'
  | 'index';

export interface SubtitleTrackSelection {
  type: SubtitleTrackSelectionType;
  /** BCP-47 language code when type is 'language', track index when type is 'index'. */
  value?: string;
}

export type AudioTrackSelectionType = 'auto' | 'language' | 'index';

export interface AudioTrackSelection {
  type: AudioTrackSelectionType;
  /** BCP-47 language code when type is 'language', track index when type is 'index'. */
  value?: string;
}

// ─── Track Info Structs ─────────────────────────────────────────────

/**
 * SubtitleTrack — Metadata for an available subtitle/caption track.
 * Populated by decoder adapters from AVMediaSelectionOption (iOS) or
 * TrackGroup Format (Android).
 */
export interface SubtitleTrack {
  /** Zero-based index within the subtitle track group. */
  index: number;
  /** BCP-47 language code (e.g., 'en', 'es', 'fr'). Empty string if unknown. */
  language: string;
  /** Human-readable label (e.g., 'English', 'English (CC)'). Empty string if unavailable. */
  label: string;
  /** Whether this is a forced subtitle (e.g., foreign language segments only). */
  isForced: boolean;
  /** Whether this is a closed caption track (CEA-608/708). */
  isClosedCaption: boolean;
}

/**
 * AudioTrack — Metadata for an available audio track.
 * Populated by decoder adapters from AVMediaSelectionOption (iOS) or
 * TrackGroup Format (Android).
 */
export interface AudioTrack {
  /** Zero-based index within the audio track group. */
  index: number;
  /** BCP-47 language code (e.g., 'en', 'es'). Empty string if unknown. */
  language: string;
  /** Human-readable label (e.g., 'English', 'Commentary'). Empty string if unavailable. */
  label: string;
  /** Number of audio channels (2 = stereo, 6 = 5.1, etc.). 0 if unknown. */
  channelCount: number;
}

/**
 * AvailableTracks — Container for all discovered tracks.
 * Fired via onTracksAvailable when the decoder reports available tracks.
 */
export interface AvailableTracks {
  subtitleTracks: SubtitleTrack[];
  audioTracks: AudioTrack[];
}

export type SurfaceType = 'surfaceView' | 'textureView';

export type RemoteCommand =
  | 'play'
  | 'pause'
  | 'stop'
  | 'nextTrack'
  | 'previousTrack'
  | 'skipForward'
  | 'skipBackward'
  | 'seekTo'
  | 'togglePlayPause';

export type RouteChangeReason =
  | 'newDeviceAvailable'
  | 'oldDeviceUnavailable'
  | 'categoryChange'
  | 'override'
  | 'unknown';

/**
 * Normalized output port classification, mapped from AVAudioSession.Port on
 * iOS and AudioDeviceInfo type constants on Android. Structural — route
 * decisions must never depend on localized port names.
 */
export type RoutePortType =
  | 'headphones'
  | 'bluetooth'
  | 'airplay'
  | 'car'
  | 'hdmi'
  | 'usb'
  | 'speaker'
  | 'receiver'
  | 'unknown';

/** One audio output as reported by the OS. */
export interface AudioRouteDescriptor {
  /** Human-readable port name (localized by the OS); informational only. */
  name?: string;
  portType: RoutePortType;
}

/** Emitted whenever the system's audio outputs change. */
export interface AudioRouteChangeEvent {
  reason: RouteChangeReason;
  /** The output that vanished; populated for 'oldDeviceUnavailable'. */
  removedOutput?: AudioRouteDescriptor;
  /** Primary output after the change, when the platform exposes it. */
  output?: AudioRouteDescriptor;
}

/**
 * What the player does when the OS broadcasts "headphones unplugged".
 * 'pause' is today's Android behavior and iOS gains it here; 'ignore'
 * keeps playback running.
 */
export type BecomingNoisyBehavior = 'pause' | 'ignore';

// ─── Structs (plain interfaces -> eagerly serialized data) ──────────

/**
 * How this session treats other apps' audio. Mutually exclusive by nature,
 * so one field rather than two booleans with a hidden precedence:
 * - exclusive (default): take focus; other apps pause
 * - mix: play alongside; others keep playing
 * - duck: play alongside while asking others to lower their volume
 */
export type AudioCoexistence = 'exclusive' | 'mix' | 'duck';

export interface AudioSessionConfig {
  /** Defaults to 'playback' — the right category for a media player. */
  category?: AudioSessionCategory;
  mode?: AudioSessionMode;
  coexistence?: AudioCoexistence;
  allowBluetooth?: boolean;
  allowAirPlay?: boolean;
}

export interface MediaItemConfig {
  uri: string;
  /**
   * The type of media content. Required — omitting it causes undefined
   * behavior: the engine may select the wrong decoder pipeline
   * (audio-only vs video, live vs VOD buffering strategy).
   */
  mediaType: MediaType;
  mimeType?: string;
  title?: string;
  artist?: string;
  album?: string;
  artworkUri?: string;
  duration?: number;
  headers?: Record<string, string>;
  drmType?: DrmType;
  drmLicenseUri?: string;
  drmHeaders?: Record<string, string>;
  startPositionMs?: number;
  endPositionMs?: number;
}

/**
 * MediaPosition — Unified time model for live and on-demand media.
 *
 * Maps 1:1 to the C++ MediaPosition struct. The UI never needs to
 * branch on live vs. on-demand — it just reads this struct.
 *
 * For on-demand:
 *   - durationMs is finite, progress is 0.0–1.0
 *   - liveEdgeOffsetMs is 0, isAtLiveEdge is false
 *
 * For live:
 *   - durationMs is Infinity
 *   - progress is 0 (meaningless for live)
 *   - seekableStartMs/seekableEndMs define the DVR window
 *   - liveEdgeOffsetMs = seekableEndMs - currentMs
 *   - isAtLiveEdge = within 15s of live edge
 */
export interface MediaPosition {
  currentMs: number;
  durationMs: number;
  seekableStartMs: number;
  seekableEndMs: number;
  isLive: boolean;
  progress: number;
  liveEdgeOffsetMs: number;
  isAtLiveEdge: boolean;
}

export interface NowPlayingInfo {
  title?: string;
  artist?: string;
  album?: string;
  artworkUri?: string;
  durationMs?: number;
  currentTimeMs?: number;
  rate?: number;
  isLiveStream?: boolean;
}

export interface RemoteCommandEvent {
  command: RemoteCommand;
  positionMs?: number;
  intervalMs?: number;
}

// ─── Ads types ──────────────────────────────────────────────────────

/**
 * AdBreakInfo — Describes an ad break (pre-roll, mid-roll, post-roll).
 *
 * Maps 1:1 to the C++ AdBreakInfo struct.
 */
export interface AdBreakInfo {
  /** Index of this ad break (0, 1, 2...). */
  breakIndex: number;
  /** Cue point time: 0 = pre-roll, -1 = post-roll, >0 = mid-roll position in ms. */
  breakTimeMs: number;
  /** Total number of ads in this break. */
  totalAdsInBreak: number;
}

/**
 * AdInfo — Describes a single ad within an ad break.
 *
 * Maps 1:1 to the C++ AdInfo struct.
 */
export interface AdInfo {
  /** Unique identifier for this ad. */
  adId: string;
  /** Title/description of the ad. */
  title: string;
  /** Total duration of the ad in milliseconds. */
  durationMs: number;
  /** Current playback position within the ad in milliseconds. */
  currentMs: number;
  /** Index of this ad within its break (0-based). */
  adIndexInBreak: number;
  /** Total number of ads in the break. */
  totalAdsInBreak: number;
  /** Whether the user can skip this ad. */
  isSkippable: boolean;
  /** Time in ms until the skip button becomes available. */
  skipOffsetMs: number;
}

/**
 * AdsConfig — Configuration for an ads adapter.
 *
 * Generic config that any ads implementation (IMA, FreeWheel, etc.)
 * can accept. SDK-specific options are defined in the adapter package.
 */
export interface AdsConfig {
  /** VAST/VMAP ad tag URL. */
  adTagUrl?: string;
  /** Whether to show pre-roll ads. Default: true. */
  enablePreroll?: boolean;
  /** Whether to show post-roll ads. Default: true. */
  enablePostroll?: boolean;
  /** Programmatic mid-roll cue points. */
  cuePoints?: CuePoint[];
  /** Language for ad UI (ISO 639-1). */
  language?: string;
  /** Maximum number of VAST redirects. */
  maxRedirects?: number;
}

/**
 * CuePoint — A programmatic ad insertion point.
 *
 * Defines when to trigger an ad break and which VAST tag to use.
 */
export interface CuePoint {
  /** Position in content: 0 = pre-roll, -1 = post-roll, >0 = time in ms. */
  timeMs: number;
  /** VAST tag URL to request for this cue point. */
  adTagUrl: string;
}

// ─── Playback Metric types ──────────────────────────────────────────

export type PlaybackMetricType =
  | 'cacheHit'
  | 'cacheMiss'
  | 'preloadStarted'
  | 'preloadCompleted'
  | 'preloadFailed'
  | 'ttffTotal'
  | 'ttffDecoder';

export type TtffSource = 'cold' | 'cacheHit' | 'warmPool';

/**
 * PlaybackMetricEvent — Flat struct with optional fields per event type.
 * Matches C tagged union pattern (type field selects which fields are populated).
 * Nitro serializes this as a plain object.
 */
export interface PlaybackMetricEvent {
  type: PlaybackMetricType;
  uri?: string;
  bytes?: number; // cacheHit only
  layer?: number; // preload events (1 = cache pre-download, 2 = warm pool)
  durationMs?: number; // preloadCompleted, ttff events
  source?: TtffSource; // ttff events only
  error?: string; // preloadFailed only
}

// ─── Domain events ──────────────────────────────────────────────────

/**
 * Every event the C coordinator can emit, including ad events raised by
 * plugin packages through the same bus. Ordinals live in
 * cpp/core/aviation_types.h (AVIATION_EVT_*); Kotlin consumes them via the
 * generated bridge/DomainEvents.kt.
 */
export type DomainEventType =
  | 'stateChanged'
  | 'positionUpdated'
  | 'bufferingStarted'
  | 'bufferingEnded'
  | 'currentItemChanged'
  | 'playbackEnded'
  | 'queueEnd'
  | 'queueItemChanged'
  | 'errorOccurred'
  | 'rateChanged'
  | 'volumeChanged'
  | 'mutedChanged'
  | 'adBreakStarted'
  | 'adBreakEnded'
  | 'adStarted'
  | 'adCompleted'
  | 'adProgress'
  | 'adSkipped'
  | 'adTapped'
  | 'adError'
  | 'adBuffering'
  | 'allAdsCompleted'
  | 'cacheHit'
  | 'cacheMiss'
  | 'preloadStarted'
  | 'preloadCompleted'
  | 'ttff'
  | 'bitrateChanged'
  | 'interruption';

/**
 * Interruption resume policy applied by the coordinator.
 * - resume: pause on begin; on end, resume iff the OS allows and playback
 *   was interrupted while playing (default)
 * - pause: pause on begin; never auto-resume
 * - ignore: leave the transport untouched
 */
export type AviationInterruptionMode = 'resume' | 'pause' | 'ignore';

/**
 * DomainEvent — Flat mirror of the C AviationDomainEvent tagged union.
 * Check `type` to know which fields are populated. Lossless: every emission
 * reaches every subscriber exactly once.
 */
export interface DomainEvent {
  type: DomainEventType;
  /** Queue index for item/queue events; -1 outside a queue context. */
  queueIndex?: number;
  oldState?: PlaybackState; // stateChanged
  newState?: PlaybackState; // stateChanged
  position?: MediaPosition; // positionUpdated
  itemSource?: ItemSource; // currentItemChanged
  errorMessage?: string; // errorOccurred
  errorCode?: string; // errorOccurred
  rate?: number; // rateChanged
  volume?: number; // volumeChanged
  muted?: boolean; // mutedChanged
  uri?: string; // cacheHit/cacheMiss/preload*/ttff
  bytes?: number; // cacheHit
  layer?: number; // preload* (1 = cache pre-download, 2 = warm pool)
  durationMs?: number; // preloadCompleted, ttff
  source?: TtffSource; // ttff
  error?: string; // preloadFailed
  videoBitrateBps?: number; // bitrateChanged
  audioBitrateBps?: number; // bitrateChanged
  adBreakIndex?: number; // ad*
  adBreakTimeMs?: number; // ad*
  totalAdsInBreak?: number; // ad*
  adId?: string; // ad*
  adTitle?: string; // ad*
  adDurationMs?: number; // ad*
  adCurrentMs?: number; // ad*
  adIndexInBreak?: number; // ad*
  isSkippable?: boolean; // ad*
  skipOffsetMs?: number; // ad*
  began?: boolean; // interruption
  shouldResume?: boolean; // interruption (OS hint, meaningful on end)
  resumePolicy?: AviationInterruptionMode; // interruption
}

// ─── Preload Configuration ─────────────────────────────────────────

/**
 * PreloadConfig — Configuration for the preload system.
 *
 * Controls how many upcoming queue items are pre-downloaded and
 * pre-constructed as warm player items for near-instant transitions.
 */
export interface PreloadConfig {
  /**
   * Number of upcoming queue items to preload (1-5).
   * Higher values use more memory and bandwidth but cover more skip-ahead scenarios.
   * Default: 2.
   */
  itemCount?: number;

  /**
   * Time-to-live in seconds for warm pool items.
   * Warm items older than this are evicted to prevent stale DRM keys
   * and excessive memory usage during long pauses.
   * Default: 300 (5 minutes).
   */
  ttlSeconds?: number;
}

// ─── Cache Configuration ───────────────────────────────────────────

/**
 * CacheConfig — Configuration for the disk cache system.
 */
export interface CacheConfig {
  /** Maximum cache size in bytes. Enforced during LRU eviction. */
  maxSizeBytes?: number;
}

// ─── Buffer Configuration ──────────────────────────────────────────

/**
 * BufferConfig — Configuration for playback buffer durations.
 *
 * On Android: all three values map to DefaultLoadControl.Builder.setBufferDurationsMs().
 * On iOS: only maxBufferMs is supported (AVPlayerItem.preferredForwardBufferDuration).
 * minBufferMs and playBufferMs are Android-only.
 */
export interface BufferConfig {
  /** Minimum buffer duration in milliseconds. Android only (DefaultLoadControl). */
  minBufferMs?: number;
  /** Maximum buffer duration in milliseconds. Both platforms. */
  maxBufferMs?: number;
  /** Buffer required before playback starts in milliseconds. Android only (DefaultLoadControl). */
  playBufferMs?: number;
}

// ─── Fullscreen Configuration ──────────────────────────────────────

/**
 * FullscreenConfig — Configuration for fullscreen mode.
 */
export interface FullscreenConfig {
  /** Whether to auto-rotate to landscape when entering fullscreen for landscape video. Default true. */
  autoRotate?: boolean;
}

// ─── Cast types ────────────────────────────────────────────────────

/** CastState — Whether media is being sent to an external device. */
export type CastState = 'disconnected' | 'connecting' | 'connected';

/** CastDevice — Information about the connected external device. */
export interface CastDevice {
  /** Device name (e.g., "Living Room Apple TV"). */
  name: string;
  /** Device type. */
  type: 'airplay' | 'chromecast' | 'unknown';
}

// ─── Track Selection ──────────────────────────────────────────────

// Track selection types and interfaces are already defined earlier in the file

export interface SubtitleTrack {
  index: number;
  language: string;
  label: string;
  isForced: boolean;
  isClosedCaption: boolean;
}

export interface AudioTrack {
  index: number;
  language: string;
  label: string;
  channelCount: number;
}

export interface AvailableTracks {
  subtitleTracks: SubtitleTrack[];
  audioTracks: AudioTrack[];
}

// ─── Bitrate Configuration ────────────────────────────────────────
