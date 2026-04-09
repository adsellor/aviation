# Migrating to Aviation

Aviation replaces both `react-native-video` and `react-native-track-player` with a unified, pluggable media engine. You compose only the capabilities you need.

---

## Packages

| Package | Purpose |
|---------|---------|
| `@react-native-aviation/core` | Engine, hooks, AudioSession, plugin system |
| `@react-native-aviation/video` | VideoView, AirPlayButton, video types |
| `@react-native-aviation/audio` | Thin facade — re-exports core for audio-only apps |
| `@react-native-aviation/cast` | Chromecast plugin |
| `@react-native-aviation/ima-ads` | Google IMA ads plugin |

Install what you need:

```bash
# Video app
npm install @react-native-aviation/core @react-native-aviation/video

# Audio-only app
npm install @react-native-aviation/audio

# Both + ads
npm install @react-native-aviation/core @react-native-aviation/video @react-native-aviation/ima-ads
```

---

## From `react-native-video`

### Setup

```ts
// Before
import Video from 'react-native-video';

// After
import { Aviation, CachePlugin, BufferPlugin } from '@react-native-aviation/core';
import { VideoPlugin } from '@react-native-aviation/video';

await Aviation.setup({
  plugins: [
    VideoPlugin,
    CachePlugin({ enabled: true, maxSizeBytes: 256 * 1024 * 1024 }),
    BufferPlugin({ maxBufferMs: 30000 }),
  ],
  audio: { category: 'playback' },
  // deferActivation defaults to true — won't interrupt background audio at launch
});
```

### Rendering video

```tsx
// Before
<Video source={{ uri: 'https://...' }} style={styles.video} />

// After
import { VideoView } from '@react-native-aviation/video';

<VideoView source={{ uri: 'https://...', mediaType: 'videoOnDemand' }} style={styles.video} />
```

The `source` prop loads and plays automatically (`autoPlay` defaults to `true`). To load without auto-playing:

```tsx
<VideoView
  source={{ uri: 'https://...', mediaType: 'videoOnDemand' }}
  autoPlay={false}
  style={styles.video}
/>
```

The engine is the singleton configured via `Aviation.setup()` — no need to pass it as a prop.

### Concept mapping

| `react-native-video` | Aviation |
|----------------------|----------|
| `<Video source={{ uri }}>` | `<VideoView source={{ uri, mediaType }}>` |
| `<Video autoPlay={false}>` | `<VideoView source={...} autoPlay={false}>` |
| `<Video onLoad={}>` | `usePlayback()` — watch for `state === 'ready'` |
| `<Video onProgress={}>` | `useMediaPosition()` |
| `<Video onEnd={}>` | `usePlayback()` — watch for `state === 'idle'` after playing |
| `<Video onError={}>` | `usePlayback().error` |
| `<Video paused={true}>` | `actions.pause()` |
| `<Video seek={posMs}>` | `actions.seekTo(posMs)` |
| `<Video resizeMode="contain">` | `<VideoView resizeMode="contain">` |
| `<Video pictureInPicture>` | `<VideoView pipEnabled>` |
| `onFullscreenPlayerDidPresent` | `<VideoView onFullscreenEnter>` |
| `onFullscreenPlayerDidDismiss` | `<VideoView onFullscreenExit>` |
| `videoRef.current.presentFullscreenPlayer()` | `videoRef.current.enterNativeFullscreen()` |
| DRM via `drm` prop | `MediaItemConfig.drmType` + `drmLicenseUri` |
| `selectedTextTrack` | `<VideoView selectedSubtitleTrack>` |
| `selectedAudioTrack` | `<VideoView selectedAudioTrack>` |
| `selectedVideoTrack` | `<VideoView selectedVideoTrack>` |

---

## From `react-native-track-player`

### Setup

```ts
// Before
import TrackPlayer from 'react-native-track-player';
await TrackPlayer.setupPlayer();

// After
import { Aviation } from '@react-native-aviation/core';
import { AudioPlugin } from '@react-native-aviation/audio';

await Aviation.setup({
  plugins: [AudioPlugin],
  audio: { category: 'playback' },
});
```

### Playing a track

```ts
// Before
await TrackPlayer.add({ url: 'https://...', title: 'My Track', artist: 'Artist' });
await TrackPlayer.play();

// After
const { load, play } = usePlayerActions();
await load({ uri: 'https://...', mediaType: 'audioOnDemand', title: 'My Track', artist: 'Artist' });
await play();
```

### Queue management

```ts
// Before
await TrackPlayer.add([track1, track2, track3]);
await TrackPlayer.skipToNext();
await TrackPlayer.skip(2); // skip to index

// After
const engine = Aviation.getEngine();
await engine.setQueue([item1, item2, item3]);
const { skipToNext, skipToIndex } = usePlayerActions();
skipToNext();
skipToIndex(2);
```

### Concept mapping

| `react-native-track-player` | Aviation |
|-----------------------------|----------|
| `TrackPlayer.setupPlayer()` | `Aviation.setup({ plugins: [AudioPlugin] })` |
| `TrackPlayer.add(track)` | `actions.load(config)` |
| `TrackPlayer.play()` | `actions.play()` |
| `TrackPlayer.pause()` | `actions.pause()` |
| `TrackPlayer.stop()` | `actions.stop()` |
| `TrackPlayer.seekTo(s)` | `actions.seekTo(s * 1000)` *(Aviation uses ms, not seconds)* |
| `TrackPlayer.skipToNext()` | `actions.skipToNext()` |
| `TrackPlayer.skipToPrevious()` | `actions.skipToPrevious()` |
| `TrackPlayer.skip(index)` | `actions.skipToIndex(index)` |
| `TrackPlayer.reset()` | `actions.stop()` |
| `TrackPlayer.getQueue()` | `engine.queue` (sync read) |
| `TrackPlayer.getCurrentTrack()` | `usePlayback().currentItem` |
| `usePlaybackState()` | `usePlayback().state` |
| `useProgress()` | `useMediaPosition()` |
| `useActiveTrack()` | `usePlayback().currentItem` |
| `onPlaybackStateChanged` | `usePlayback()` — watch `state` |
| `onPlaybackError` | `usePlayback().error` |
| `onPlaybackQueueEnded` | subscribe to `store.subscribeQueueEnd` (advanced) |
| `TrackPlayer.updateNowPlayingInfo()` | `engine.setNowPlayingInfo(info)` |
| `TrackPlayer.setRepeatMode()` | `engine.setRepeatMode(mode)` |
| Audio session config | `Aviation.setup({ audio: { category, mode, mixWithOthers } })` |

### Key differences

**Units:** `react-native-track-player` uses seconds for position/duration. Aviation uses **milliseconds** throughout. Multiply/divide by 1000 when migrating seek calls and progress comparisons.

**Plugin architecture:** Aviation uses a composable plugin system. You only activate what you need:

```ts
await Aviation.setup({
  plugins: [
    AudioPlugin,                                          // decoder
    CachePlugin({ enabled: true, maxSizeBytes: 500_000_000 }), // optional
    PreloadPlugin({ itemCount: 2 }),                      // optional
  ],
});
```

**Separate audio/video:** Aviation uses a single engine for both audio and video. Use `mediaType` in `MediaItemConfig` to distinguish:
- `'audioOnDemand'` / `'audioLive'` — audio only, no video surface needed
- `'videoOnDemand'` / `'videoLive'` — requires a `<VideoView>` from `@react-native-aviation/video`

**Content ownership:** If your app plays both audio and video, use `usePlaybackFor(item)` instead of `usePlayback()` to prevent the audio UI from reacting to video state changes and vice versa.

**Audio focus:** Aviation does not interrupt background audio at launch (`deferActivation` defaults to `true`). When the queue ends (all items exhausted), the audio session is automatically deactivated, returning focus to other apps. The session re-activates on the next play. Set `autoDeactivateOnQueueEnd: false` in `Aviation.setup()` if you manage focus manually or load items one at a time without a queue. You can also call `Aviation.deactivateSession()` at any time to release focus without a full teardown.
