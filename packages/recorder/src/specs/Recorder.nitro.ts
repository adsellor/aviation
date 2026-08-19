import type { HybridObject } from 'react-native-nitro-modules';
import type {
  Recording,
  RecorderEvent,
  RecorderState,
  RecordingOptions,
} from './types.nitro';

export interface Recorder
  extends HybridObject<{ ios: 'swift'; android: 'kotlin' }> {
  start(options: RecordingOptions): Promise<void>;
  /** Idempotent — repeat calls resolve with the same result. */
  stop(): Promise<Recording>;
  pause(): void;
  resume(): void;

  readonly state: RecorderState;

  /**
   * Copies the most recent captured frames into `into` and returns the
   * frame count written. Allocate `into` once and reuse it.
   */
  readFrames(into: ArrayBuffer): number;

  /**
   * A worklet callback is delivered off the main JS thread.
   *
   * Returns an unsubscribe. Call it to stop delivery — the capture path skips
   * the per-buffer copy entirely once nothing is listening. Installing a new
   * callback supersedes the previous one, and that one's unsubscribe becomes a
   * no-op rather than clearing the new subscriber.
   */
  onFrames(
    callback: (frames: ArrayBuffer, firstFrameIndex: number) => void
  ): () => void;

  /** Returns an unsubscribe, with the same supersede semantics as onFrames. */
  onEvent(callback: (event: RecorderEvent) => void): () => void;

  /**
   * Suppresses playback commands on the given engine while capture is live,
   * natively, so the veto cannot race a JS state update. Binding survives
   * across recordings.
   */
  bindToEngine(engineId: string): void;
  unbindFromEngine(): void;
}

export interface RecorderFactory
  extends HybridObject<{ ios: 'swift'; android: 'kotlin' }> {
  create(): Recorder;

  /**
   * The app's Documents directory. Recordings do not have to live here —
   * `destination` is free — but `pendingRecordings` needs a directory to
   * scan, so callers need at least one path without an FS dependency.
   */
  readonly documentsDirectory: string;
  /** Repairs and returns sessions left behind by a crash or kill. */
  pendingRecordings(directory: string): Promise<Recording[]>;
}
