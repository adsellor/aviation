// ─── Configuration ──────────────────────────────────────────────────

/**
 * Container for the recorded file.
 *
 * `aac` (ADTS-framed) is the default: truncation-tolerant, and the only
 * format both platforms can write and read. `caf` is iOS-only — Android
 * has no muxer for it and Media3 cannot play it.
 */
export type RecorderContainer = 'aac' | 'caf' | 'wav';

export type RecorderEncoding = 'int16' | 'float32';

export interface RecordingOptions {
  /** Destination path. Written in place — there is no copy step. */
  destination: string;
  container?: RecorderContainer;
  encoding?: RecorderEncoding;
  /** Defaults to 16000. The negotiated rate is reported on `Recording`. */
  sampleRate?: number;
  channels?: number;
  /** AAC bitrate. Defaults to 24000 at the default sample rate. */
  bitrate?: number;
  maxDurationSeconds?: number;
  /** Finalize rather than fail once free space drops below this. */
  minFreeBytes?: number;
}

// ─── State ──────────────────────────────────────────────────────────

export type RecorderState = 'idle' | 'recording' | 'paused' | 'interrupted';

export type RecordingEndReason =
  | 'stopped'
  | 'maxDuration'
  | 'storageLow'
  | 'captureLost'
  | 'recovered';

export type RecorderGapReason = 'interruption' | 'captureLost' | 'paused';

export type RecorderEventType =
  | 'level'
  | 'interrupted'
  | 'resumed'
  | 'storageLow'
  | 'captureLost'
  | 'overrun';

// ─── Results ────────────────────────────────────────────────────────

export interface RecordingGap {
  startFrame: number;
  frameCount: number;
  reason: RecorderGapReason;
}

export interface Recording {
  /** Allocated before the first byte, stable across crash recovery. */
  id: string;
  uri: string;
  /** Derived from frame count, not wall clock. */
  durationSeconds: number;
  /** Negotiated, not requested. */
  sampleRate: number;
  channels: number;
  byteSize: number;
  createdAtEpochMs: number;
  /** Streaming SHA-256, computed during capture. */
  contentHash: string;
  /** RMS envelope, one byte per bucket. */
  peaks: ArrayBuffer;
  gaps: RecordingGap[];
  overruns: number;
  endedReason: RecordingEndReason;
}

export interface RecorderEvent {
  type: RecorderEventType;
  /** 0…1, present on `level`. */
  level?: number;
  /** Present on `storageLow`. */
  bytesRemaining?: number;
  message?: string;
}
