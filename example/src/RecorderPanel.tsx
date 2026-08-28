import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  PermissionsAndroid,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { AudioSession, type AviationPlayer } from '@react-native-aviation/core';
import {
  createRecorder,
  pendingRecordings,
  recordingsDirectory,
  type Recorder,
  type Recording,
} from '@react-native-aviation/recorder';

const PEAK_BARS = 48;

function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Downsamples the recorder's RMS envelope to a fixed bar count. */
function toBars(peaks: ArrayBuffer): number[] {
  const bytes = new Uint8Array(peaks);
  if (bytes.length === 0) return [];

  const bucket = Math.max(1, Math.floor(bytes.length / PEAK_BARS));
  const bars: number[] = [];
  for (let i = 0; i < bytes.length; i += bucket) {
    let peak = 0;
    for (let j = i; j < Math.min(i + bucket, bytes.length); j++) {
      peak = Math.max(peak, bytes[j] ?? 0);
    }
    bars.push(peak / 255);
  }
  return bars;
}

/**
 * iOS asks for the microphone inside `start()`; Android needs an Activity to
 * show the dialog, so the app owns the request and the recorder only verifies
 * the grant.
 */
async function ensureMicrophoneAccess(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const result = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO
  );
  return result === PermissionsAndroid.RESULTS.GRANTED;
}

/**
 * Exercises the capture path end to end: record to a durable file, read the
 * envelope the recorder built during capture, then play the result back
 * through the same Aviation player the rest of the demo uses. That last step
 * is the real test — it proves the ADTS-AAC the encoder wrote is decodable.
 */
export function RecorderPanel({
  player,
}: {
  player: AviationPlayer;
}): React.JSX.Element {
  const recorderRef = useRef<Recorder | undefined>(undefined);
  const [isRecording, setIsRecording] = useState(false);
  const [level, setLevel] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [status, setStatus] = useState('Idle');
  const [encoding, setEncoding] = useState<'int16' | 'float32'>('float32');
  const [pcmFrames, setPcmFrames] = useState(0);
  const pcmScratch = useRef<ArrayBuffer>(new ArrayBuffer(4096));

  useEffect(() => {
    const recorder = createRecorder();
    recorderRef.current = recorder;

    recorder.onEvent((event) => {
      if (event.type === 'level') {
        setLevel(event.level ?? 0);
        return;
      }
      setStatus(`${event.type}${event.message ? `: ${event.message}` : ''}`);
    });

    // Anything a crash or force-quit left behind, repaired into real recordings.
    pendingRecordings(recordingsDirectory())
      .then((recovered) => {
        if (recovered.length > 0) {
          setRecordings((current) => [...recovered, ...current]);
          setStatus(`Recovered ${recovered.length} interrupted recording(s)`);
        }
      })
      .catch(() => {});

    return () => {
      recorder.unbindFromEngine();
    };
  }, []);

  useEffect(() => {
    if (!isRecording) return;
    const started = Date.now();
    const timer = setInterval(() => {
      setElapsed((Date.now() - started) / 1000);
    }, 250);
    return () => clearInterval(timer);
  }, [isRecording]);

  useEffect(() => {
    if (!isRecording) return;
    const timer = setInterval(() => {
      const recorder = recorderRef.current;
      if (!recorder) return;
      setPcmFrames(recorder.readFrames(pcmScratch.current));
    }, 500);
    return () => clearInterval(timer);
  }, [isRecording]);

  const start = useCallback(async () => {
    const recorder = recorderRef.current;
    if (!recorder) return;

    try {
      if (!(await ensureMicrophoneAccess())) {
        setStatus('Microphone permission denied');
        return;
      }

      // Interim until the session workstream lands: the recorder configures
      // nothing itself, so the app owns the playAndRecord switch.
      const session = AudioSession.create({
        category: 'playAndRecord',
        mode: 'default',
        allowBluetooth: true,
      });
      await session.activate();

      const engine = player.tryGetEngine();
      if (engine) recorder.bindToEngine(engine.engineId);

      const destination = `${recordingsDirectory()}/take-${Date.now()}.aac`;
      await recorder.start({ destination, encoding });

      setElapsed(0);
      setPcmFrames(0);
      setIsRecording(true);
      setStatus(
        'Recording — playback is vetoed natively while capture is live'
      );
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }, [player, encoding]);

  const stop = useCallback(async () => {
    const recorder = recorderRef.current;
    if (!recorder) return;

    try {
      const recording = await recorder.stop();
      setIsRecording(false);
      setLevel(0);
      setRecordings((current) => [recording, ...current]);
      setStatus(
        `Saved ${formatDuration(recording.durationSeconds)} · ${formatBytes(
          recording.byteSize
        )} · ${recording.sampleRate} Hz · ended: ${recording.endedReason}`
      );
    } catch (error) {
      setIsRecording(false);
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const playBack = useCallback(
    (recording: Recording) => {
      player
        .setQueue({
          items: [
            {
              uri: recording.uri,
              mediaType: 'audioOnDemand',
              title: `Recording ${recording.id.slice(0, 8)}`,
              artist: 'Aviation Recorder',
              duration: recording.durationSeconds * 1000,
            },
          ],
          startIndex: 0,
          autoPlay: true,
        })
        .catch((error: unknown) => {
          setStatus(error instanceof Error ? error.message : String(error));
        });
    },
    [player]
  );

  return (
    <View style={styles.panel}>
      <View style={styles.header}>
        <Text style={styles.title}>Recorder</Text>
        <Text style={styles.timer}>{formatDuration(elapsed)}</Text>
      </View>

      <View style={styles.levelTrack}>
        <View style={[styles.levelFill, { flex: Math.min(level, 1) }]} />
        <View style={{ flex: 1 - Math.min(level, 1) }} />
      </View>

      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          testID="record-toggle"
          onPress={isRecording ? stop : start}
          style={({ pressed }) => [
            styles.button,
            isRecording ? styles.buttonStop : styles.buttonRecord,
            pressed && styles.buttonPressed,
          ]}
        >
          <Text style={styles.buttonText}>
            {isRecording ? 'Stop' : 'Record'}
          </Text>
        </Pressable>
      </View>

      <View style={styles.row}>
        {(['float32', 'int16'] as const).map((option) => (
          <Pressable
            accessibilityRole="button"
            disabled={isRecording}
            key={option}
            onPress={() => setEncoding(option)}
            style={[
              styles.encodingChip,
              encoding === option && styles.encodingChipActive,
            ]}
            testID={`encoding-${option}`}
          >
            <Text style={styles.encodingText}>{option}</Text>
          </Pressable>
        ))}
      </View>

      <Text testID="pcm-frames" style={styles.status}>
        {`pcm:${pcmFrames}`}
      </Text>

      <Text testID="recorder-status" style={styles.status} numberOfLines={3}>
        {status}
      </Text>

      {recordings.map((recording) => {
        const bars = toBars(recording.peaks);
        return (
          <Pressable
            accessibilityRole="button"
            key={recording.id}
            onPress={() => playBack(recording)}
            style={styles.take}
          >
            <View style={styles.waveform}>
              {bars.map((value, index) => (
                <View
                  key={index}
                  style={[
                    styles.bar,
                    { height: `${Math.max(4, value * 100)}%` },
                  ]}
                />
              ))}
            </View>
            <Text style={styles.takeMeta}>
              {formatDuration(recording.durationSeconds)} ·{' '}
              {formatBytes(recording.byteSize)} · {recording.gaps.length} gap(s)
              {recording.gaps.length > 0
                ? ` (${[...new Set(recording.gaps.map((g) => g.reason))].join(', ')})`
                : ''}
              {recording.overruns > 0 ? ` · ${recording.overruns} overrun` : ''}
            </Text>
            <Text style={styles.takeHash} numberOfLines={1}>
              {recording.contentHash.slice(0, 16)}… · tap to play
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    backgroundColor: '#171b1f',
    borderRadius: 16,
    padding: 16,
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: { color: '#f7fff9', fontSize: 16, fontWeight: '700' },
  timer: { color: '#2ee59d', fontSize: 16, fontVariant: ['tabular-nums'] },
  levelTrack: {
    flexDirection: 'row',
    height: 6,
    borderRadius: 3,
    backgroundColor: '#2b3136',
    overflow: 'hidden',
  },
  levelFill: { backgroundColor: '#2ee59d' },
  row: { flexDirection: 'row', gap: 8 },
  encodingChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#1c1c1e',
  },
  encodingChipActive: { backgroundColor: '#2c5f4f' },
  encodingText: { color: '#f2f2f7', fontSize: 13 },
  button: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: 'center',
  },
  buttonRecord: { backgroundColor: '#1d332b' },
  buttonStop: { backgroundColor: '#3a2026' },
  buttonPressed: { opacity: 0.7 },
  buttonText: { color: '#f7fff9', fontWeight: '600' },
  status: { color: '#8b9690', fontSize: 12 },
  take: {
    backgroundColor: '#101214',
    borderRadius: 12,
    padding: 12,
    gap: 6,
  },
  waveform: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    height: 40,
    gap: 2,
  },
  bar: { flex: 1, backgroundColor: '#2ee59d', borderRadius: 1 },
  takeMeta: { color: '#dce4df', fontSize: 12 },
  takeHash: { color: '#8b9690', fontSize: 11 },
});
