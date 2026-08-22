import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Image,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  Text,
  View,
  type ImageStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  MediaItem,
  useAdState,
  useAviationPlayer,
  useAviationReady,
  useCastState,
  usePlayback,
  usePlayerActions,
  useQueueState,
  type AviationPlayer,
  type AudioSessionCategory,
  type AudioSessionMode,
  type AudioTrack,
  type AudioTrackSelection,
  type PlaybackMetricEvent,
  type RemoteCommandEvent,
  type RepeatMode,
  type SubtitleTrack,
  type SubtitleTrackSelection,
  type VideoTrackSelection,
} from '@react-native-aviation/core';
import { AirPlayButton } from '@react-native-aviation/core';
import {
  VideoView,
  type ResizeMode,
  type SurfaceType,
  type VideoViewRef,
} from '@react-native-aviation/core';
import {
  getCastController,
  type CastController,
} from '@react-native-aviation/cast';
import { CastButton } from '@react-native-aviation/cast';
import { RecorderPanel } from './RecorderPanel';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import { DEMO_AD_TAG } from './aviation';
import { FIRST_ENTRY, PLAYLIST } from './playlist';
import {
  Button,
  PositionReadout,
  Section,
  SegmentedControl,
  Stat,
} from './ui/components';
import {
  clamp,
  formatBytes,
  formatError,
  runAsync,
  type MaybePromise,
  type Notice,
  type Option,
} from './lib/format';
import { castItems, toVideoSource } from './lib/media';
import { styles } from './styles';

type VisualMode = 'audio' | 'video';
type LibraryFilter = 'all' | 'audio' | 'video';
type TabKey = 'player' | 'recording' | 'diagnostics';

const TAB_OPTIONS: Option<TabKey>[] = [
  { value: 'player', label: 'Player' },
  { value: 'recording', label: 'Recording' },
  { value: 'diagnostics', label: 'Diagnostics' },
];

const VISUAL_OPTIONS: Option<VisualMode>[] = [
  { label: 'Audio', value: 'audio' },
  { label: 'Video', value: 'video' },
];

const FILTER_OPTIONS: Option<LibraryFilter>[] = [
  { label: 'All', value: 'all' },
  { label: 'Audio', value: 'audio' },
  { label: 'Video', value: 'video' },
];

const REPEAT_OPTIONS: Option<RepeatMode>[] = [
  { label: 'Off', value: 'off' },
  { label: 'One', value: 'one' },
  { label: 'All', value: 'all' },
];

const RESIZE_OPTIONS: Option<ResizeMode>[] = [
  { label: 'Cover', value: 'cover' },
  { label: 'Contain', value: 'contain' },
  { label: 'Stretch', value: 'stretch' },
];

const SURFACE_OPTIONS: Option<SurfaceType>[] = [
  { label: 'SurfaceView', value: 'surfaceView' },
  { label: 'TextureView', value: 'textureView' },
];

const CATEGORY_OPTIONS: Option<AudioSessionCategory>[] = [
  { label: 'Playback', value: 'playback' },
  { label: 'Ambient', value: 'ambient' },
  { label: 'Solo', value: 'soloAmbient' },
];

const MODE_OPTIONS: Option<AudioSessionMode>[] = [
  { label: 'Default', value: 'default' },
  { label: 'Movie', value: 'moviePlayback' },
  { label: 'Spoken', value: 'spokenAudio' },
  { label: 'Voice', value: 'voiceChat' },
  { label: 'Video', value: 'videoChat' },
];

/**
 * Local state mirrored onto a writable engine property. Returns the value and a
 * setter that assigns the (optionally clamped) value to the engine and updates
 * local state — replacing six near-identical volume/rate/muted/... setters.
 */
function useEngineMirror<T>(
  target: AviationPlayer,
  initial: T,
  assign: (engine: AviationPlayer['engine'], value: T) => void,
  clampValue: (value: T) => T = (v) => v
): [T, (next: T) => void] {
  const [value, setValue] = useState(initial);
  const set = useCallback(
    (next: T) => {
      const clamped = clampValue(next);
      assign(target.engine, clamped);
      setValue(clamped);
    },
    [target, assign, clampValue]
  );
  return [value, set];
}

export function PlayerExperience(): React.JSX.Element {
  const ready = useAviationReady();
  const playback = usePlayback();
  const queue = useQueueState();
  const actions = usePlayerActions();
  const adState = useAdState();
  const castState = useCastState();
  const providerPlayer = useAviationPlayer();
  const videoRef = useRef<VideoViewRef | null>(null);

  const [tab, setTab] = useState<TabKey>('player');
  const [visualMode, setVisualMode] = useState<VisualMode>('video');
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>('all');
  const [resizeMode, setResizeMode] = useState<ResizeMode>('cover');
  const [surfaceType, setSurfaceType] = useState<SurfaceType>('surfaceView');
  const [videoTrack, setVideoTrack] = useState<VideoTrackSelection>({
    type: 'auto',
  });
  const [subtitleTrack, setSubtitleTrack] = useState<SubtitleTrackSelection>({
    type: 'auto',
  });
  const [audioTrack, setAudioTrack] = useState<AudioTrackSelection>({
    type: 'auto',
  });
  const [audioCategory, setAudioCategory] =
    useState<AudioSessionCategory>('playback');
  const [audioMode, setAudioMode] = useState<AudioSessionMode>('moviePlayback');
  // Exclusive -> Mix -> Duck -> Exclusive
  const [coexistence, setCoexistence] = useState<
    'exclusive' | 'mix' | 'duck'
  >('exclusive');
  const [allowBluetooth, setAllowBluetooth] = useState(true);
  const [allowAirPlay, setAllowAirPlay] = useState(true);
  const [volume, setVolume] = useEngineMirror(
    providerPlayer,
    1,
    (e, v) => (e.volume = v),
    (v) => clamp(v, 0, 1)
  );
  const [rate, setRate] = useEngineMirror(
    providerPlayer,
    1,
    (e, v) => (e.rate = v),
    (v) => clamp(v, 0.5, 2)
  );
  const [muted, setMuted] = useEngineMirror(
    providerPlayer,
    false,
    (e, v) => (e.muted = v)
  );
  const [loop, setLoop] = useEngineMirror(
    providerPlayer,
    false,
    (e, v) => (e.loop = v)
  );
  const [repeatMode, setRepeatMode] = useEngineMirror<RepeatMode>(
    providerPlayer,
    'off',
    (e, v) => (e.repeatMode = v)
  );
  const [shuffleEnabled, setShuffleEnabled] = useEngineMirror(
    providerPlayer,
    false,
    (e, v) => (e.shuffleEnabled = v)
  );
  const [cacheEnabled, setCacheEnabledState] = useState(true);
  const [preloadEnabled, setPreloadEnabledState] = useState(true);
  const [preloadCount, setPreloadCount] = useState(3);
  const [bufferMaxMs, setBufferMaxMs] = useState(50000);
  const [cacheSize, setCacheSize] = useState(0);
  const [currentCached, setCurrentCached] = useState(false);
  const [lastMetric, setLastMetric] = useState('No metric yet');
  const [lastCacheEvent, setLastCacheEvent] = useState('No cache event yet');
  const [remoteOverride, setRemoteOverride] = useState(false);
  const [remoteLog, setRemoteLog] = useState('No remote command yet');
  const [castStatus, setCastStatus] = useState('idle');
  const [castQueueItem, setCastQueueItem] = useState('none');
  const [castVolume, setCastVolume] = useState('system');
  const [subtitleTracks, setSubtitleTracks] = useState<SubtitleTrack[]>([]);
  const [audioTracks, setAudioTracks] = useState<AudioTrack[]>([]);
  const [notice, setNotice] = useState<Notice>({
    tone: 'info',
    text: `Running on ${Platform.OS}`,
  });

  const currentIndex = queue.currentIndex >= 0 ? queue.currentIndex : 0;
  const currentEntry = PLAYLIST[currentIndex] ?? FIRST_ENTRY;
  const videoSource = toVideoSource(currentEntry);
  const showVideo = visualMode === 'video' && videoSource != null;
  const castController = getCastController(providerPlayer);

  const filteredPlaylist = useMemo(
    () =>
      PLAYLIST.map((entry, index) => ({ entry, index })).filter(({ entry }) => {
        if (libraryFilter === 'all') return true;
        return entry.kind === libraryFilter;
      }),
    [libraryFilter]
  );

  const reportSuccess = useCallback((text: string) => {
    setNotice({ tone: 'info', text });
  }, []);

  const reportError = useCallback((text: string) => {
    setNotice({ tone: 'error', text });
  }, []);

  const run = useCallback(
    (successMessage: string, action: () => MaybePromise) => {
      runAsync(action, reportSuccess, reportError, successMessage);
    },
    [reportError, reportSuccess]
  );

  const refreshCacheState = useCallback(() => {
    setCacheSize(providerPlayer.getCacheSize());
    setCurrentCached(providerPlayer.isCached(currentEntry.uri));
  }, [currentEntry.uri, providerPlayer]);

  useEffect(() => {
    refreshCacheState();
  }, [refreshCacheState]);

  useEffect(() => {
    const unsubscribeCache = providerPlayer.onCacheEvent((event) => {
      setLastCacheEvent(
        `${event.hit ? 'hit' : 'miss'} - ${formatBytes(event.bytes)}`
      );
      refreshCacheState();
    });
    const unsubscribeMetric = providerPlayer.onPlaybackMetric(
      (event: PlaybackMetricEvent) => {
        const target = event.uri ? ` ${event.uri.split('/').pop()}` : '';
        const timing = event.durationMs ? ` ${event.durationMs}ms` : '';
        setLastMetric(`${event.type}${target}${timing}`);
      }
    );
    return () => {
      unsubscribeCache();
      unsubscribeMetric();
    };
  }, [providerPlayer, refreshCacheState]);

  useEffect(() => {
    const engine = providerPlayer.engine;
    setAudioTracks(engine.availableAudioTracks);
    setSubtitleTracks(engine.availableSubtitleTracks);
    engine.onTracksAvailable((tracks) => {
      setAudioTracks(tracks.audioTracks);
      setSubtitleTracks(tracks.subtitleTracks);
    });
  }, [providerPlayer]);

  useEffect(() => {
    const controller = getCastController(providerPlayer);
    if (!controller) return;
    setCastStatus(controller.isConnected ? 'connected' : 'idle');
    setCastVolume(
      `${Math.round(controller.currentVolume * 100)}%${
        controller.isMuted ? ' muted' : ''
      }`
    );
    controller.onMediaStatusUpdated((status) => {
      setCastStatus(status);
    });
    controller.onQueueItemChanged((itemId) => {
      setCastQueueItem(String(itemId));
    });
    controller.onVolumeChanged((level, isMuted) => {
      setCastVolume(`${Math.round(level * 100)}%${isMuted ? ' muted' : ''}`);
    });
  }, [providerPlayer]);

  useEffect(() => {
    return providerPlayer.onRemoteCommand(
      'togglePlayPause',
      (event: RemoteCommandEvent) => {
        setRemoteLog(`Observed ${event.command}`);
      }
    );
  }, [providerPlayer]);

  useEffect(() => {
    if (!remoteOverride) {
      providerPlayer.clearRemoteCommandOverride('nextTrack');
      return;
    }

    providerPlayer.overrideRemoteCommand('nextTrack', (event) => {
      setRemoteLog(`Override ${event.command}`);
      actions.skipToNext().catch((error: unknown) => {
        setRemoteLog(formatError(error));
      });
    });

    return () => {
      providerPlayer.clearRemoteCommandOverride('nextTrack');
    };
  }, [actions, providerPlayer, remoteOverride]);

  const selectIndex = useCallback(
    (index: number) => {
      const entry = PLAYLIST[index];
      if (!entry) return;
      run(`Playing ${entry.title}`, async () => {
        // The library list is backed by the static PLAYLIST. skipToIndex works
        // on the engine's live queue, so if that queue no longer mirrors
        // PLAYLIST at this index — e.g. after "Clear queue", remove, or move —
        // rebuild it first, otherwise the index would be out of range.
        if (queue.items[index]?.uri !== entry.uri) {
          await providerPlayer.setQueue({ items: PLAYLIST });
        }
        await actions.skipToIndex(index);
      });
    },
    [actions, run, queue.items, providerPlayer]
  );

  const preloadUpcoming = useCallback(() => {
    const upcoming = PLAYLIST.slice(
      currentIndex + 1,
      currentIndex + 1 + preloadCount
    );
    const items = upcoming.map((entry) => MediaItem.create(entry));
    providerPlayer.preload(items);
  }, [currentIndex, preloadCount, providerPlayer]);

  const updateBuffer = useCallback(
    (nextMaxBufferMs: number) => {
      const next = clamp(nextMaxBufferMs, 10000, 120000);
      const config = {
        minBufferMs: Math.min(15000, next),
        maxBufferMs: next,
        playBufferMs: 2500,
      };
      providerPlayer.setBufferConfig(config);
      setBufferMaxMs(next);
    },
    [providerPlayer]
  );

  const applyAudioSession = useCallback(() => {
    return providerPlayer.session.configure({
      category: audioCategory,
      mode: audioMode,
      coexistence,
      allowBluetooth,
      allowAirPlay,
    });
  }, [
    allowAirPlay,
    allowBluetooth,
    audioCategory,
    audioMode,
    coexistence,
    providerPlayer,
  ]);

  const adController = providerPlayer.getAdsController();

  const loadCastCurrent = useCallback(
    (controller: CastController | undefined) => {
      if (!controller) throw new Error('Cast controller is not ready.');
      return controller.loadMedia(
        currentEntry.uri,
        currentEntry.title,
        currentEntry.artworkUri,
        currentEntry.mimeType
      );
    },
    [currentEntry]
  );

  const loadCastQueue = useCallback(
    (controller: CastController | undefined) => {
      if (!controller) throw new Error('Cast controller is not ready.');
      return controller.loadQueue(
        castItems(),
        currentIndex,
        providerPlayer.store.mediaPosition.currentMs
      );
    },
    [currentIndex, providerPlayer]
  );

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="light-content" />
      <View style={styles.tabRow}>
        <SegmentedControl options={TAB_OPTIONS} value={tab} onChange={setTab} />
      </View>
      {tab === 'recording' ? (
        <ScrollView
          contentContainerStyle={styles.screen}
          showsVerticalScrollIndicator={false}
        >
          <RecorderPanel player={providerPlayer} />
        </ScrollView>
      ) : tab === 'diagnostics' ? (
        <ScrollView
          contentContainerStyle={styles.screen}
          showsVerticalScrollIndicator={false}
        >
          <DiagnosticsPanel player={providerPlayer} />
        </ScrollView>
      ) : (
        <ScrollView
          contentContainerStyle={styles.screen}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.header}>
            <View>
              <Text style={styles.eyebrow}>Aviation Example</Text>
              <Text style={styles.title}>Aviation Mix</Text>
            </View>
            <View style={styles.routeButtons}>
              {/* AirPlay is iOS-only and ships no Android ViewManager. */}
              {Platform.OS === 'ios' ? (
                <AirPlayButton
                  style={styles.nativeRouteButton}
                  tintColor="#fff"
                />
              ) : null}
              <CastButton style={styles.nativeRouteButton} tintColor="#fff" />
            </View>
          </View>

          <View style={styles.hero}>
            <View
              style={[
                styles.artworkFrame,
                { borderColor: currentEntry.accent },
              ]}
            >
              {showVideo ? (
                <VideoView
                  style={styles.video}
                  player={providerPlayer}
                  resizeMode={resizeMode}
                  surfaceType={surfaceType}
                  pipEnabled
                  playInBackground
                  selectedVideoTrack={videoTrack}
                  selectedSubtitleTrack={subtitleTrack}
                  selectedAudioTrack={audioTrack}
                  adTagUrl={DEMO_AD_TAG}
                  videoRef={videoRef}
                  fullscreenControls={
                    <View style={styles.fullscreenControls}>
                      <Text style={styles.fullscreenTitle}>
                        {currentEntry.title}
                      </Text>
                      <View style={styles.buttonRow}>
                        <Button
                          title="Pause"
                          onPress={() =>
                            run('Paused', () => providerPlayer.engine.pause())
                          }
                        />
                        <Button
                          title="Play"
                          tone="primary"
                          onPress={() =>
                            run('Playing', () => providerPlayer.engine.play())
                          }
                        />
                      </View>
                    </View>
                  }
                />
              ) : (
                <Image
                  source={{ uri: currentEntry.artworkUri }}
                  resizeMode="cover"
                  style={styles.artwork as ImageStyle}
                />
              )}
              <View style={styles.modeBadge}>
                <Text style={styles.modeBadgeText}>
                  {showVideo ? 'Video surface' : 'Audio artwork'}
                </Text>
              </View>
            </View>

            <View style={styles.nowPlaying}>
              <Text style={styles.trackKicker}>{currentEntry.energy}</Text>
              <Text style={styles.trackTitle}>{currentEntry.title}</Text>
              <Text style={styles.trackArtist}>{currentEntry.artist}</Text>
              <PositionReadout playbackState={playback.state} />
              <View style={styles.buttonRow}>
                <Button
                  testID="seek-back"
                  title="-30s"
                  onPress={() =>
                    run('Seeked backward', () =>
                      actions.seekTo(
                        Math.max(
                          0,
                          providerPlayer.store.mediaPosition.currentMs - 30000
                        )
                      )
                    )
                  }
                />
                <Button
                  testID="play-toggle"
                  title={playback.isPlaying ? 'Pause' : 'Play'}
                  tone="primary"
                  onPress={() =>
                    run(playback.isPlaying ? 'Paused' : 'Playing', () =>
                      playback.isPlaying ? actions.pause() : actions.play()
                    )
                  }
                />
                <Button
                  testID="seek-fwd"
                  title="+30s"
                  onPress={() =>
                    run('Seeked forward', () =>
                      actions.seekTo(
                        providerPlayer.store.mediaPosition.currentMs + 30000
                      )
                    )
                  }
                />
              </View>
            </View>
          </View>

          <View
            style={[
              styles.notice,
              notice.tone === 'error' && styles.notice_error,
            ]}
          >
            <Text style={styles.noticeText}>{notice.text}</Text>
          </View>

          <Section
            title="Library"
            trailing={<Text style={styles.pill}>Mixed</Text>}
          >
            <SegmentedControl
              options={FILTER_OPTIONS}
              value={libraryFilter}
              onChange={setLibraryFilter}
            />
            <View style={styles.playlist}>
              {filteredPlaylist.map(({ entry, index }) => {
                const selected = index === currentIndex;
                return (
                  <Pressable
                    accessibilityRole="button"
                    key={entry.id}
                    onPress={() => selectIndex(index)}
                    style={[
                      styles.playlistItem,
                      selected && styles.playlistItem_selected,
                    ]}
                  >
                    <Image
                      source={{ uri: entry.artworkUri }}
                      resizeMode="cover"
                      style={styles.playlistArt as ImageStyle}
                    />
                    <View style={styles.playlistCopy}>
                      <Text style={styles.playlistTitle} numberOfLines={1}>
                        {entry.title}
                      </Text>
                      <Text style={styles.secondaryText} numberOfLines={1}>
                        {entry.artist}
                      </Text>
                    </View>
                    <Text style={[styles.mediaKind, { color: entry.accent }]}>
                      {entry.kind}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </Section>

          <Section title="Playback">
            <View style={styles.buttonGrid}>
              <Button
                testID="btn-previous"
                title="Previous"
                onPress={() => run('Previous item', actions.skipToPrevious)}
              />
              <Button
                testID="btn-next"
                title="Next"
                onPress={() => run('Next item', actions.skipToNext)}
              />
              <Button
                testID="btn-stop"
                title="Stop"
                onPress={() => run('Stopped', actions.stop)}
              />
              <Button
                title="Reload"
                onPress={() =>
                  run('Loaded current item', () => actions.load(currentEntry))
                }
              />
            </View>
            <View style={styles.controlRow}>
              <Text style={styles.controlLabel}>Repeat</Text>
              <SegmentedControl
                options={REPEAT_OPTIONS}
                value={repeatMode}
                onChange={setRepeatMode}
              />
            </View>
            <View style={styles.buttonRow}>
              <Button
                title={shuffleEnabled ? 'Shuffle on' : 'Shuffle off'}
                tone={shuffleEnabled ? 'primary' : 'default'}
                onPress={() => setShuffleEnabled(!shuffleEnabled)}
              />
              <Button
                title={loop ? 'Loop on' : 'Loop off'}
                tone={loop ? 'primary' : 'default'}
                onPress={() => setLoop(!loop)}
              />
            </View>
          </Section>

          <Section title="Mode And Video">
            <SegmentedControl
              options={VISUAL_OPTIONS}
              value={visualMode}
              onChange={setVisualMode}
            />
            <View style={styles.controlRow}>
              <Text style={styles.controlLabel}>Resize</Text>
              <SegmentedControl
                options={RESIZE_OPTIONS}
                value={resizeMode}
                onChange={setResizeMode}
              />
            </View>
            <View style={styles.controlRow}>
              <Text style={styles.controlLabel}>Android surface</Text>
              <SegmentedControl
                options={SURFACE_OPTIONS}
                value={surfaceType}
                onChange={setSurfaceType}
              />
            </View>
            <View style={styles.buttonGrid}>
              <Button
                title="Start PiP"
                disabled={!showVideo}
                onPress={() => videoRef.current?.startPictureInPicture()}
              />
              <Button
                title="Stop PiP"
                disabled={!showVideo}
                onPress={() => videoRef.current?.stopPictureInPicture()}
              />
              <Button
                testID="btn-fullscreen"
                title="Fullscreen"
                disabled={!showVideo}
                onPress={() =>
                  videoRef.current?.enterFullscreen({ autoRotate: true })
                }
              />
              <Button
                title="Native full"
                disabled={!showVideo}
                onPress={() => videoRef.current?.enterNativeFullscreen()}
              />
            </View>
            <View style={styles.controlRow}>
              <Text style={styles.controlLabel}>Video track</Text>
              <SegmentedControl
                options={[
                  { label: 'Auto', value: 'auto' },
                  { label: 'Off', value: 'disabled' },
                  { label: '720p', value: '720' },
                  { label: '1080p', value: '1080' },
                ]}
                value={
                  videoTrack.type === 'resolution'
                    ? String(videoTrack.value)
                    : videoTrack.type
                }
                onChange={(value) => {
                  if (value === '720' || value === '1080') {
                    setVideoTrack({ type: 'resolution', value: Number(value) });
                    return;
                  }
                  setVideoTrack({ type: value as 'auto' | 'disabled' });
                }}
              />
            </View>
            <View style={styles.buttonRow}>
              <Button
                title="Subtitles auto"
                tone={subtitleTrack.type === 'auto' ? 'primary' : 'default'}
                onPress={() => setSubtitleTrack({ type: 'auto' })}
              />
              <Button
                title="Subtitles off"
                tone={subtitleTrack.type === 'disabled' ? 'primary' : 'default'}
                onPress={() => setSubtitleTrack({ type: 'disabled' })}
              />
              <Button
                title="First subtitle"
                disabled={subtitleTracks.length === 0}
                onPress={() => {
                  const first = subtitleTracks[0];
                  if (first) {
                    setSubtitleTrack({
                      type: 'language',
                      value: first.language || first.label,
                    });
                  }
                }}
              />
            </View>
            <View style={styles.buttonRow}>
              <Button
                title="Audio auto"
                tone={audioTrack.type === 'auto' ? 'primary' : 'default'}
                onPress={() => setAudioTrack({ type: 'auto' })}
              />
              <Button
                title="First audio"
                disabled={audioTracks.length === 0}
                onPress={() => {
                  const first = audioTracks[0];
                  if (first) {
                    setAudioTrack({
                      type: 'language',
                      value: first.language || first.label,
                    });
                  }
                }}
              />
            </View>
            <View style={styles.statsGrid}>
              <Stat label="Subtitles" value={String(subtitleTracks.length)} />
              <Stat label="Audio tracks" value={String(audioTracks.length)} />
            </View>
          </Section>

          <Section title="Queue">
            <View style={styles.statsGrid}>
              <Stat label="Ready" value={ready ? 'yes' : 'no'} />
              <Stat label="Items" value={String(queue.count)} />
              <Stat label="Index" value={String(queue.currentIndex)} />
              <Stat label="Source" value={playback.currentItemSource} />
            </View>
            <View style={styles.buttonGrid}>
              <Button
                title="Add current"
                onPress={() =>
                  run('Added to queue', () => {
                    providerPlayer.engine.addToQueue(
                      MediaItem.create(currentEntry)
                    );
                  })
                }
              />
              <Button
                title="Insert after"
                onPress={() =>
                  run('Inserted in queue', () => {
                    providerPlayer.engine.insertInQueue(
                      MediaItem.create(currentEntry),
                      currentIndex
                    );
                  })
                }
              />
              <Button
                title="Remove current"
                onPress={() =>
                  run('Removed queue item', () => {
                    providerPlayer.engine.removeFromQueue(currentIndex);
                  })
                }
              />
              <Button
                title="Move to top"
                onPress={() =>
                  run('Moved queue item', () => {
                    providerPlayer.engine.moveInQueue(currentIndex, 0);
                  })
                }
              />
              <Button
                title="Clear queue"
                tone="danger"
                onPress={() =>
                  run('Queue cleared', () => {
                    providerPlayer.engine.clearQueue();
                  })
                }
              />
              <Button
                title="Reset queue"
                tone="primary"
                onPress={() =>
                  run('Queue reset', () =>
                    providerPlayer.setQueue({
                      items: PLAYLIST,
                      startIndex: 0,
                      autoPlay: false,
                    })
                  )
                }
              />
            </View>
          </Section>

          <Section title="Audio Session">
            <View style={styles.controlRow}>
              <Text style={styles.controlLabel}>Category</Text>
              <SegmentedControl
                options={CATEGORY_OPTIONS}
                value={audioCategory}
                onChange={setAudioCategory}
              />
            </View>
            <View style={styles.controlRow}>
              <Text style={styles.controlLabel}>Mode</Text>
              <SegmentedControl
                options={MODE_OPTIONS}
                value={audioMode}
                onChange={setAudioMode}
              />
            </View>
            <View style={styles.buttonGrid}>
              <Button
                title={
                  coexistence === 'exclusive' ? 'Exclusive' : coexistence === 'mix' ? 'Mix' : 'Duck'
                }
                tone={coexistence === 'exclusive' ? 'default' : 'primary'}
                onPress={() =>
                  setCoexistence((mode) =>
                    mode === 'exclusive'
                      ? 'mix'
                      : mode === 'mix'
                        ? 'duck'
                        : 'exclusive'
                  )
                }
              />
              <Button
                title={allowBluetooth ? 'Bluetooth on' : 'Bluetooth off'}
                tone={allowBluetooth ? 'primary' : 'default'}
                onPress={() => setAllowBluetooth(!allowBluetooth)}
              />
              <Button
                title={allowAirPlay ? 'AirPlay on' : 'AirPlay off'}
                tone={allowAirPlay ? 'primary' : 'default'}
                onPress={() => setAllowAirPlay(!allowAirPlay)}
              />
              <Button
                title="Apply session"
                tone="primary"
                onPress={() => run('Audio session updated', applyAudioSession)}
              />
              <Button
                title="Activate"
                onPress={() =>
                  run('Audio session active', providerPlayer.activateSession)
                }
              />
              <Button
                title="Deactivate"
                onPress={() =>
                  run(
                    'Audio session inactive',
                    providerPlayer.deactivateSession
                  )
                }
              />
            </View>
          </Section>

          <Section title="Mix Controls">
            <View style={styles.statsGrid}>
              <Stat label="Volume" value={`${Math.round(volume * 100)}%`} />
              <Stat label="Rate" value={`${rate.toFixed(2)}x`} />
              <Stat label="Muted" value={muted ? 'yes' : 'no'} />
              <Stat label="Loop" value={loop ? 'yes' : 'no'} />
            </View>
            <View style={styles.buttonGrid}>
              <Button testID="vol-down"
              title="Vol -" onPress={() => setVolume(volume - 0.1)} />
              <Button testID="vol-up"
              title="Vol +" onPress={() => setVolume(volume + 0.1)} />
              <Button title="Rate -" onPress={() => setRate(rate - 0.25)} />
              <Button title="Rate +" onPress={() => setRate(rate + 0.25)} />
              <Button
                testID="mute-toggle"
                title={muted ? 'Unmute' : 'Mute'}
                onPress={() => setMuted(!muted)}
              />
              <Button
                title="Now playing"
                tone="primary"
                onPress={() =>
                  run('Now playing updated', () => {
                    providerPlayer.engine.updateNowPlaying({
                      title: currentEntry.title,
                      artist: currentEntry.artist,
                      album: currentEntry.album,
                      artworkUri: currentEntry.artworkUri,
                      durationMs: currentEntry.duration,
                      currentTimeMs:
                        providerPlayer.store.mediaPosition.currentMs,
                      rate,
                      isLiveStream: providerPlayer.store.mediaPosition.isLive,
                    });
                  })
                }
              />
            </View>
          </Section>

          <Section title="Cache Preload Buffer">
            <View style={styles.statsGrid}>
              <Stat label="Cache" value={formatBytes(cacheSize)} />
              <Stat
                label="Current cached"
                value={currentCached ? 'yes' : 'no'}
              />
              <Stat label="Metric" value={lastMetric} />
              <Stat label="Event" value={lastCacheEvent} />
            </View>
            <View style={styles.buttonGrid}>
              <Button
                title={cacheEnabled ? 'Cache on' : 'Cache off'}
                tone={cacheEnabled ? 'primary' : 'default'}
                onPress={() => {
                  const next = !cacheEnabled;
                  providerPlayer.setCacheEnabled(next);
                  setCacheEnabledState(next);
                  refreshCacheState();
                }}
              />
              <Button
                title="Clear cache"
                tone="danger"
                onPress={() =>
                  run('Cache cleared', async () => {
                    await providerPlayer.clearCache();
                    refreshCacheState();
                  })
                }
              />
              <Button
                title={preloadEnabled ? 'Preload on' : 'Preload off'}
                tone={preloadEnabled ? 'primary' : 'default'}
                onPress={() => {
                  const next = !preloadEnabled;
                  providerPlayer.setPreloadEnabled(next);
                  setPreloadEnabledState(next);
                }}
              />
              <Button
                title="Preload next"
                onPress={() => run('Preload queued', preloadUpcoming)}
              />
              <Button
                title="Preload -"
                onPress={() => {
                  const next = clamp(preloadCount - 1, 1, 5);
                  providerPlayer.setPreloadConfig({
                    itemCount: next,
                    ttlSeconds: 600,
                  });
                  setPreloadCount(next);
                }}
              />
              <Button
                title="Preload +"
                onPress={() => {
                  const next = clamp(preloadCount + 1, 1, 5);
                  providerPlayer.setPreloadConfig({
                    itemCount: next,
                    ttlSeconds: 600,
                  });
                  setPreloadCount(next);
                }}
              />
              <Button
                title="Buffer -"
                onPress={() => updateBuffer(bufferMaxMs - 10000)}
              />
              <Button
                title="Buffer +"
                onPress={() => updateBuffer(bufferMaxMs + 10000)}
              />
            </View>
            <View style={styles.statsGrid}>
              <Stat label="Preload count" value={String(preloadCount)} />
              <Stat label="Max buffer" value={`${bufferMaxMs / 1000}s`} />
            </View>
          </Section>

          <Section title="Ads">
            <View style={styles.statsGrid}>
              <Stat
                label="Playing ad"
                value={adState.isPlayingAd ? 'yes' : 'no'}
              />
              <Stat
                label="Break"
                value={
                  adState.currentAdBreak
                    ? String(adState.currentAdBreak.breakIndex)
                    : 'none'
                }
              />
              <Stat
                label="Ad"
                value={adState.currentAd ? adState.currentAd.title : 'none'}
              />
            </View>
            <View style={styles.buttonGrid}>
              <Button
                title="Request preroll"
                onPress={() =>
                  run('Ad requested', async () => {
                    if (!adController)
                      throw new Error('Ads controller missing.');
                    adController.setAdTagUrl(DEMO_AD_TAG);
                    await actions.load(currentEntry);
                    await adController.requestAd(DEMO_AD_TAG);
                    await actions.play();
                  })
                }
              />
              <Button
                title="Skip ad"
                onPress={() =>
                  run('Ad skip requested', () => {
                    adController?.skipAd();
                  })
                }
              />
              <Button
                title="Pause ad"
                onPress={() =>
                  run('Ad paused', () => {
                    adController?.pauseAd();
                  })
                }
              />
              <Button
                title="Resume ad"
                onPress={() =>
                  run('Ad resumed', () => {
                    adController?.resumeAd();
                  })
                }
              />
              <Button
                title="Add midroll"
                onPress={() =>
                  run('Cue point added', () => {
                    adController?.addCuePoint(90000, DEMO_AD_TAG);
                  })
                }
              />
              <Button
                title="Clear cues"
                onPress={() =>
                  run('Cue points cleared', () => {
                    adController?.clearCuePoints();
                  })
                }
              />
            </View>
          </Section>

          <Section title="Cast">
            <View style={styles.statsGrid}>
              <Stat label="Route" value={castState.state} />
              <Stat label="Device" value={castState.device?.name ?? 'none'} />
              <Stat label="Receiver" value={castStatus} />
              <Stat label="Cast item" value={castQueueItem} />
              <Stat label="Cast volume" value={castVolume} />
            </View>
            <View style={styles.buttonGrid}>
              <Button
                title="Load current"
                onPress={() =>
                  run('Cast current loaded', () =>
                    loadCastCurrent(castController)
                  )
                }
              />
              <Button
                title="Load queue"
                onPress={() =>
                  run('Cast queue loaded', () => loadCastQueue(castController))
                }
              />
              <Button
                title="Cast play"
                onPress={() =>
                  run('Cast play', () => {
                    castController?.play();
                  })
                }
              />
              <Button
                title="Cast pause"
                onPress={() =>
                  run('Cast pause', () => {
                    castController?.pause();
                  })
                }
              />
              <Button
                title="Cast next"
                onPress={() =>
                  run('Cast next', () => {
                    castController?.queueNext();
                  })
                }
              />
              <Button
                title="Cast prev"
                onPress={() =>
                  run('Cast previous', () => {
                    castController?.queuePrev();
                  })
                }
              />
              <Button
                title="Cast stop"
                onPress={() =>
                  run('Cast stop', () => {
                    castController?.stop();
                  })
                }
              />
              <Button
                title="Disconnect"
                tone="danger"
                onPress={() =>
                  run('Cast disconnected', () => {
                    castController?.disconnect();
                  })
                }
              />
              <Button
                title="Cast vol 50"
                onPress={() =>
                  run('Cast volume set', () => {
                    castController?.setVolume(0.5);
                  })
                }
              />
              <Button
                title="Cast mute"
                onPress={() =>
                  run('Cast muted', () => {
                    castController?.setMuted(true);
                  })
                }
              />
              <Button
                title="Cast rate"
                onPress={() =>
                  run('Cast rate set', () => {
                    castController?.setPlaybackRate(rate);
                  })
                }
              />
              <Button
                title="Cast repeat"
                onPress={() =>
                  run('Cast repeat set', () => {
                    castController?.setRepeatMode(repeatMode);
                  })
                }
              />
            </View>
          </Section>

          <Section title="Remote Commands">
            <View style={styles.statsGrid}>
              <Stat
                label="Override"
                value={remoteOverride ? 'nextTrack' : 'none'}
              />
              <Stat label="Last command" value={remoteLog} />
            </View>
            <View style={styles.buttonGrid}>
              <Button
                title={remoteOverride ? 'Clear override' : 'Override next'}
                tone={remoteOverride ? 'primary' : 'default'}
                onPress={() => setRemoteOverride(!remoteOverride)}
              />
              <Button
                title="Observe play"
                onPress={() => {
                  const unsubscribe = providerPlayer.onRemoteCommand(
                    'play',
                    (event) => setRemoteLog(`Observed ${event.command}`)
                  );
                  setTimeout(unsubscribe, 15000);
                  reportSuccess('Observing play for 15s');
                }}
              />
            </View>
          </Section>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}
