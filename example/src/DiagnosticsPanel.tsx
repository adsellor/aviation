import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import {
  useAudioRoute,
  useInterruption,
  type AviationPlayer,
  type AudioRouteChangeEvent,
  type DomainEvent,
} from '@react-native-aviation/core';
import { styles } from './styles';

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

  return (
    <>
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Interruptions</Text>
          <Text style={styles.pill}>{mode}</Text>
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
