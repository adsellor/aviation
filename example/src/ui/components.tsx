import { memo, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StatusBar,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  useMediaPosition,
  type PlaybackState,
} from '@react-native-aviation/core';
import { clamp, formatTime, type Option } from '../lib/format';
import { styles } from '../styles';

export function Button({
  title,
  onPress,
  tone = 'default',
  disabled = false,
  testID,
}: {
  title: string;
  onPress: () => void;
  tone?: 'default' | 'primary' | 'danger' | 'muted';
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        styles[`button_${tone}`],
        disabled && styles.button_disabled,
        pressed && !disabled && styles.button_pressed,
      ]}
    >
      <Text style={[styles.buttonText, disabled && styles.textMuted]}>
        {title}
      </Text>
    </Pressable>
  );
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
}: {
  options: Option<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <View style={styles.segmented}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            accessibilityRole="button"
            key={option.value}
            onPress={() => onChange(option.value)}
            style={[styles.segment, selected && styles.segment_selected]}
          >
            <Text
              style={[
                styles.segmentText,
                selected && styles.segmentText_selected,
              ]}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Section({
  title,
  children,
  trailing,
}: {
  title: string;
  children: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>{title}</Text>
        {trailing}
      </View>
      {children}
    </View>
  );
}

export function Stat({ label, value }: { label: string; value: string }) {
  // Rendered as "label:value" so Maestro can assert exact pairs like
  // 'Volume:80%' without depending on layout.
  return (
    <View style={styles.stat}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text
        testID={`stat-${label.toLowerCase()}`}
        style={styles.statValue}
        numberOfLines={1}
      >
        {value}
      </Text>
    </View>
  );
}

export function Meter({ progress }: { progress: number }) {
  const safeProgress = clamp(progress, 0, 1);
  return (
    <View style={styles.progressTrack}>
      <View style={[styles.progressFill, { flex: safeProgress }]} />
      <View style={{ flex: 1 - safeProgress }} />
    </View>
  );
}

/**
 * Progress bar + time/state row. Owns the `useMediaPosition()` subscription so
 * the ~4Hz position ticks re-render only this small component instead of the
 * whole PlayerExperience tree. `memo` keeps it from re-rendering when the
 * parent re-renders for unrelated reasons — only `playbackState` changes flow in.
 */
export const PositionReadout = memo(function PositionReadout({
  playbackState,
}: {
  playbackState: PlaybackState;
}) {
  const position = useMediaPosition();
  const progressText = position.isLive
    ? `Live edge ${formatTime(position.liveEdgeOffsetMs)}`
    : `${formatTime(position.currentMs)} / ${formatTime(position.durationMs)}`;
  return (
    <>
      <Meter progress={position.progress} />
      <View style={styles.timeRow}>
        <Text testID="position-text" style={styles.secondaryText}>
          {progressText}
        </Text>
        <Text testID="state-text" style={styles.secondaryText}>
          state:{playbackState}
        </Text>
      </View>
    </>
  );
});

export function LoadingScreen({ message }: { message: string }) {
  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="light-content" />
      <View style={styles.loading}>
        <ActivityIndicator color="#2ee59d" size="large" />
        <Text style={styles.loadingText}>{message}</Text>
      </View>
    </SafeAreaView>
  );
}
