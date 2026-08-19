import type { HybridObject } from 'react-native-nitro-modules';

// ─── Local type declarations for Nitrogen ───────────────────────────
//
// Nitrogen can't resolve cross-package imports. We declare all types
// that the CastController spec needs locally. These are structurally
// identical to their counterparts in react-native-aviation if/when
// CastState/CastDevice are added to the core types.

/**
 * CastConfig — Configuration for Google Cast initialization.
 */
export interface CastConfig {
  /** Cast Application ID from Google Cast Developer Console. Use 'CC1AD845' for the default media receiver. */
  appId: string;
  /** Namespace for custom messages. Optional. */
  messageNamespace?: string;
}

/**
 * CastMediaItem — Media item for Cast queue operations.
 * Maps to GCKMediaInformation (iOS) / MediaInfo (Android) on the native side.
 */
export interface CastMediaItem {
  /** Media URI (must be HTTPS for Cast receiver). */
  uri: string;
  /** Display title on Cast receiver. */
  title?: string;
  /** Artwork URL for Cast receiver UI. */
  imageUrl?: string;
  /** MIME type (e.g., 'video/mp4', 'audio/mpeg'). Defaults to 'video/mp4'. */
  contentType?: string;
  /** Duration hint in milliseconds. Used for queue preloading. */
  durationMs?: number;
}

/**
 * CastMediaStatus — Status of media playback on the Cast receiver.
 */
export type CastMediaStatus =
  | 'idle'
  | 'playing'
  | 'paused'
  | 'buffering'
  | 'loading';

/**
 * CastRepeatMode — Repeat mode for Cast receiver queue.
 */
export type CastRepeatMode = 'off' | 'one' | 'all';

// ─── CastController — Full spec ─────────────────────────────────────

/**
 * CastController — Native Google Cast session manager.
 *
 * Manages Cast device discovery, session lifecycle, and media routing.
 * Created via CastControllerFactory and registered on an AviationPlayer.
 */
export interface CastController
  extends HybridObject<{ ios: 'swift'; android: 'kotlin' }> {
  /** Start discovering Cast devices. Called automatically by enableCast(). */
  startDiscovery(): void;

  /** Stop discovering Cast devices. */
  stopDiscovery(): void;

  /** Load media on the connected Cast device. */
  loadMedia(
    uri: string,
    title?: string,
    imageUrl?: string,
    contentType?: string
  ): Promise<void>;

  /** Pause Cast playback. */
  pause(): void;

  /** Resume Cast playback. */
  play(): void;

  /** Seek to position in ms on Cast device. */
  seekTo(positionMs: number): void;

  /** Stop Cast playback (but keep session). */
  stop(): void;

  /** Disconnect from Cast device. */
  disconnect(): void;

  /** Release all resources. */
  release(): void;

  /** Current Cast session state. */
  readonly isConnected: boolean;

  /** Connected device name, or empty string. */
  readonly deviceName: string;

  /** Called when Cast session connects. */
  onSessionStarted(callback: () => void): void;

  /** Called when Cast session ends. */
  onSessionEnded(callback: () => void): void;

  /** Called when Cast device disconnects. */
  onDisconnected(callback: () => void): void;

  // ─── Volume Control ────────────────────────────────────────────
  // Uses device-level volume via GCKCastSession.setDeviceVolume (iOS)
  // and CastSession.setVolume (Android). NOT stream-level volume.

  /** Set Cast device stream volume (0.0 to 1.0). */
  setVolume(level: number): void;

  /** Set Cast device mute state. */
  setMuted(muted: boolean): void;

  /** Set Cast device hardware volume (0.0 to 1.0). */
  setDeviceVolume(level: number): void;

  /** Current stream volume level (0.0 to 1.0). */
  readonly currentVolume: number;

  /** Current mute state. */
  readonly isMuted: boolean;

  /** Called when Cast device volume or mute state changes. */
  onVolumeChanged(callback: (volume: number, muted: boolean) => void): void;

  // ─── Queue Management ──────────────────────────────────────────

  /** Load a queue of items on the Cast receiver and start playback at startIndex. */
  loadQueue(
    items: CastMediaItem[],
    startIndex: number,
    startPositionMs: number
  ): Promise<void>;

  /** Skip to next item in Cast queue. */
  queueNext(): void;

  /** Skip to previous item in Cast queue. */
  queuePrev(): void;

  /** Set repeat mode on Cast receiver queue. */
  setRepeatMode(mode: CastRepeatMode): void;

  /** Insert a media item into the Cast queue before the given item ID (0 = append). */
  insertQueueItem(item: CastMediaItem, beforeItemId: number): void;

  /** Remove a media item from the Cast queue by item ID. */
  removeQueueItem(itemId: number): void;

  /** Reorder Cast queue items. Items are moved to the position before beforeItemId (0 = end). */
  reorderQueueItems(itemIds: number[], beforeItemId: number): void;

  // ─── Media Status ──────────────────────────────────────────────

  /** Called when Cast receiver media status changes (play, pause, buffer, idle). */
  onMediaStatusUpdated(callback: (status: CastMediaStatus) => void): void;

  /** Called when the currently playing queue item changes (e.g., receiver auto-advance). Passes the new cast queue item ID. */
  onQueueItemChanged(callback: (itemId: number) => void): void;

  /** Set playback rate on Cast receiver (0.5 to 2.0). */
  setPlaybackRate(rate: number): void;

  // ─── Engine binding ────────────────────────────────────────────

  /**
   * Binds to a playback engine by id, so the receiver can take over playback
   * natively: while a session is live the engine redirects its decoder commands
   * here instead of to the local decoder, and this controller reports the
   * receiver's position and state back.
   *
   * Native binding is what makes notification and lock-screen controls work
   * while casting — those never reach JS.
   */
  bindToEngine(engineId: string): void;
  unbindFromEngine(): void;

  // ─── Position (for session transfer) ───────────────────────────

  /** Last known playback position on Cast device in milliseconds. */
  readonly currentPositionMs: number;

  /**
   * Called about once a second while media is loaded on the receiver, with the
   * receiver's playback position and the item's total duration in milliseconds.
   * `durationMs` is 0 for live streams and before the receiver reports one.
   *
   * Backed by RemoteMediaClient.addProgressListener on Android and by a
   * main-thread timer on iOS, whose Cast SDK has no progress callback.
   */
  onProgressUpdated(
    callback: (positionMs: number, durationMs: number) => void
  ): void;
}

// ─── Factory ────────────────────────────────────────────────────────

/**
 * CastControllerFactory — Nitro factory for creating Cast controllers.
 *
 * Registered in nitro.json autolinking. Called from enableCast() to create
 * the platform-specific Cast controller HybridObject.
 */
export interface CastControllerFactory
  extends HybridObject<{ ios: 'swift'; android: 'kotlin' }> {
  createCastController(config: CastConfig): CastController;
}
