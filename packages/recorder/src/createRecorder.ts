import { NitroModules } from 'react-native-nitro-modules';
import type { Recorder, RecorderFactory } from './specs/Recorder.nitro';
import type { Recording } from './specs/types.nitro';

let cached: RecorderFactory | undefined;

function factory(): RecorderFactory {
  cached ??=
    NitroModules.createHybridObject<RecorderFactory>('RecorderFactory');
  return cached;
}

/**
 * Create a recorder.
 *
 * @example
 * ```ts
 * const recorder = createRecorder()
 * await recorder.start({ destination: `${dir}/take-1.aac` })
 * const recording = await recorder.stop()
 * ```
 */
export function createRecorder(): Recorder {
  return factory().create();
}

/** The app's Documents directory, for callers without an FS dependency. */
export function recordingsDirectory(): string {
  return factory().documentsDirectory;
}

/**
 * Sessions left behind by a crash, kill, or forced stop, repaired and
 * returned as ordinary recordings.
 */
export function pendingRecordings(directory: string): Promise<Recording[]> {
  return factory().pendingRecordings(directory);
}
