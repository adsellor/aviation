import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import {
  MediaItem,
  useAudioRoute,
  useInterruption,
  useMediaPosition,
  usePlayback,
  type AviationInterruptionMode,
  type AviationPlayer,
  type AudioRouteChangeEvent,
  type DomainEvent,
} from '@react-native-aviation/core';
import { styles } from './styles';
import { Button } from './ui/components';

interface HistoryEntry extends DomainEvent {
  key: string;
}

type RouteEntry = AudioRouteChangeEvent & { key: string };

const MAX_HISTORY = 12;

/**
 * Live interruption + route feeds for the Diagnostics tab. Subscribes
 * through useInterruption/useAudioRoute and accumulates bounded local
 * histories so sequences stay visible.
 */
const MODES: AviationInterruptionMode[] = ['resume', 'pause', 'ignore'];

/**
 * Single-screen playback matrix. The E2E flows drive every transport
 * variation from here — play/pause/stop, seek both directions, volume,
 * mute, rate, loop, queue navigation — so tests assert playback semantics,
 * not the example app's layout.
 */
function LabTransport({ player }: { player: AviationPlayer }) {
  const playback = usePlayback(player);
  const position = useMediaPosition(player);
  const engine = player.engine;
  const [volume, setVolumeState] = useState(1);
  const [muted, setMutedState] = useState(false);
  const [rate, setRateState] = useState(1);
  const [loop, setLoopState] = useState(false);

  const title = player.store.currentItem?.title ?? 'none';
  const seconds = Math.floor(position.currentMs / 1000);

  return (
    <View>
      <Text testID="lab-state" style={styles.secondaryText}>
        {`lab:state:${playback.state}`}
      </Text>
      <Text testID="lab-pos" style={styles.secondaryText}>
        {`lab-pos:${seconds}s`}
      </Text>
      <Text testID="lab-title" style={styles.secondaryText}>
        {`lab-title:${title}`}
      </Text>
      <Text testID="lab-flags" style={styles.secondaryText}>
        {`lab-vol:${Math.round(volume * 100)}% muted:${muted ? 'yes' : 'no'} rate:${rate.toFixed(2)} loop:${loop ? 'on' : 'off'}`}
      </Text>
      {playback.error ? (
        <Text testID="lab-error" style={styles.secondaryText}>
          {"lab-error:" + playback.error.code + ": " + playback.error.message}
        </Text>
      ) : null}
      <View style={styles.buttonRow}>
        <Button title="Lab play" testID="lab-play" onPress={() => void engine.play()} />
        <Button title="Lab pause" testID="lab-pause" onPress={() => void engine.pause()} />
        <Button title="Lab stop" testID="lab-stop" onPress={() => void engine.stop()} />
      </View>
      <View style={styles.buttonRow}>
        <Button title="Lab -30s" testID="lab-seek-back" onPress={() => void engine.seekTo(Math.max(0, position.currentMs - 30000))} />
        <Button title="Lab +30s" testID="lab-seek-fwd" onPress={() => {
          // Clamp to duration-5s so a long test sequence can never run the
          // item to its end and auto-advance mid-flow.
          const dur = Number.isFinite(position.durationMs) ? position.durationMs : 0;
          const target = dur > 0 ? Math.min(position.currentMs + 30000, dur - 5000) : position.currentMs + 30000;
          void engine.seekTo(Math.max(0, target));
        }} />
      </View>
      <View style={styles.buttonRow}>
        <Button title="Lab vol -" testID="lab-vol-down" onPress={() => { const v = Math.max(0, volume - 0.1); setVolumeState(v); engine.volume = v; }} />
        <Button title="Lab vol +" testID="lab-vol-up" onPress={() => { const v = Math.min(1, volume + 0.1); setVolumeState(v); engine.volume = v; }} />
        <Button title="Lab mute" testID="lab-mute" onPress={() => { const m = !muted; setMutedState(m); engine.muted = m; }} />
      </View>
      <View style={styles.buttonRow}>
        <Button title="Lab bad url" testID="lab-bad-url" onPress={() => {
          // Graceful-failure probe: an unreachable source must surface as a
          // typed, human-readable error state — never a thrown platform
          // exception — and the transport must recover afterwards.
          void engine.loadAndPlay(
            MediaItem.create({
              uri: 'https://invalid.invalid/nonexistent.mp4',
              mediaType: 'videoOnDemand',
              title: 'bad-url',
            })
          ).catch(() => {
            // Rejection observed; the error state + banner carry the detail.
          });
        }} />
        <Button title="Lab rate +" testID="lab-rate-up" onPress={() => { const r = rate + 0.25; setRateState(r); engine.rate = r; }} />
        <Button title="Lab loop" testID="lab-loop" onPress={() => { const l = !loop; setLoopState(l); engine.loop = l; }} />
        <Button title="Lab next" testID="lab-next" onPress={() => void engine.skipToNext().catch(() => {})} />
        <Button title="Lab prev" testID="lab-prev" onPress={() => void engine.skipToPrevious().catch(() => {})} />
      </View>
    </View>
  );
}

export function DiagnosticsPanel({ player }: { player: AviationPlayer }) {
  const latest = useInterruption(player);
  const [history, setHistory] = useState<HistoryEntry[]>([]);

  const routeChange = useAudioRoute(player);
  const [routeLog, setRouteLog] = useState<RouteEntry[]>([]);

  useEffect(() => {
    if (!latest) return;
    setHistory((prev) => {
      const entry: HistoryEntry = { ...latest, key: `i${Date.now()}` };
      return [entry, ...prev].slice(0, MAX_HISTORY);
    });
  }, [latest]);

  useEffect(() => {
    if (!routeChange) return;
    setRouteLog((prev) => {
      const entry: RouteEntry = { ...routeChange, key: `r${Date.now()}` };
      return [entry, ...prev].slice(0, MAX_HISTORY);
    });
  }, [routeChange]);

  const mode = history[0]?.resumePolicy ?? 'resume';
  const [activeMode, setActiveMode] = useState<AviationInterruptionMode>(
    'resume'
  );

  return (
    <>
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Interruptions</Text>
          <Text testID="interrupt-policy-pill" style={styles.pill}>
            {mode}
          </Text>
        </View>
        {history.length === 0 ? (
          <Text style={styles.secondaryText}>
            No interruptions yet — trigger a phone call or play audio in another
            app to steal focus.
          </Text>
        ) : (
          history.map((event) => (
            <View key={event.key} style={styles.playlistItem}>
              <Text style={styles.trackKicker}>
                {event.began ? 'Began' : 'Ended'}
              </Text>
              <Text style={styles.secondaryText}>
                {event.began
                  ? 'Playback interrupted'
                  : event.shouldResume
                  ? 'OS allows resume'
                  : 'OS withheld resume'}
                {' · policy '}
                {event.resumePolicy}
              </Text>
            </View>
          ))
        )}
      </View>

      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Interruption lab</Text>
          <Text testID="mode-pill" style={styles.pill}>
            {activeMode}
          </Text>
        </View>
        <View style={styles.buttonRow}>
          {MODES.map((m) => (
            <Button
              key={m}
              title={`Mode ${m}`}
              testID={`interruption-mode-${m}`}
              onPress={() => {
                setActiveMode(m);
                void player.engine.setInterruptionMode(m);
              }}
            />
          ))}
        </View>
        <LabTransport player={player} />
      </View>

      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Audio routes</Text>
        </View>
        {routeLog.length === 0 ? (
          <Text style={styles.secondaryText}>
            No route changes yet — plug or unplug headphones, or connect a
            Bluetooth device.
          </Text>
        ) : (
          routeLog.map((event) => (
            <View key={event.key} style={styles.playlistItem}>
              <Text style={styles.trackKicker}>{event.reason}</Text>
              <Text style={styles.secondaryText}>
                {event.removedOutput
                  ? `removed ${
                      event.removedOutput.name ?? event.removedOutput.portType
                    }`
                  : null}
                {event.output
                  ? `now on ${event.output.name ?? event.output.portType}`
                  : null}
              </Text>
            </View>
          ))
        )}
      </View>
    </>
  );
}
