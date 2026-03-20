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

// ─── CastController — Full spec ─────────────────────────────────────

/**
 * CastController — Native Google Cast session manager.
 *
 * Manages Cast device discovery, session lifecycle, and media routing.
 * Created via CastControllerFactory and registered on Aviation singleton.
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
