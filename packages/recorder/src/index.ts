export {
  createRecorder,
  pendingRecordings,
  recordingsDirectory,
} from './createRecorder';

export type { Recorder, RecorderFactory } from './specs/Recorder.nitro';
export type {
  Recording,
  RecordingGap,
  RecordingOptions,
  RecordingEndReason,
  RecorderContainer,
  RecorderEncoding,
  RecorderEvent,
  RecorderEventType,
  RecorderGapReason,
  RecorderState,
} from './specs/types.nitro';
