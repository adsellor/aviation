import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import {
  useInterruption,
  type AviationPlayer,
  type DomainEvent,
} from '@react-native-aviation/core';
import { styles } from './styles';

interface HistoryEntry extends DomainEvent {
  key: string;
}

const MAX_HISTORY = 12;

/**
 * Live interruption feed for the Diagnostics tab. Subscribes through
 * useInterruption (snapshot) and accumulates a bounded local history so
 * both the began and ended halves of every interruption stay visible.
 */
export function DiagnosticsPanel({ player }: { player: AviationPlayer }) {
  const latest = useInterruption(player);
  const [history, setHistory] = useState<HistoryEntry[]>([]);

  useEffect(() => {
    if (!latest) return;
    setHistory((prev) => {
      const entry: HistoryEntry = { ...latest, key: `${Date.now()}` };
      return [entry, ...prev].slice(0, MAX_HISTORY);
    });
  }, [latest]);

  const mode = history[0]?.resumePolicy ?? 'resume';

  return (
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
  );
}
