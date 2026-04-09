# react-native-aviation

Unified React Native audio/video media library. A pluggable media engine that replaces both `react-native-video` and `react-native-track-player` — compose only the capabilities you need.

## Packages

| Package | Purpose |
|---------|---------|
| `@react-native-aviation/core` | Engine, hooks, AudioSession, plugin system |
| `@react-native-aviation/video` | `VideoView`, `AirPlayButton`, video types |
| `@react-native-aviation/audio` | Thin facade — re-exports core for audio-only apps |
| `@react-native-aviation/cast` | Chromecast plugin |
| `@react-native-aviation/ima-ads` | Google IMA ads plugin |

## Installation

```sh
# Video app
yarn add @react-native-aviation/core @react-native-aviation/video react-native-nitro-modules

# Audio-only app
yarn add @react-native-aviation/audio react-native-nitro-modules

# Both + ads
yarn add @react-native-aviation/core @react-native-aviation/video @react-native-aviation/ima-ads react-native-nitro-modules
```

[`react-native-nitro-modules`](https://nitro.margelo.com/) is a required peer dependency.

For iOS, install pods:

```sh
cd ios && pod install
```

## Quick Start

### Bootstrapping

Setup is global and one-time. Call `Aviation.setup()` once at module load (your entry `index.js`) — *not* inside a component effect. Hooks return safe idle state until setup resolves and update reactively afterwards, so consumer components don't gate on readiness.

```js
// index.js
import { AppRegistry } from 'react-native';
import { Aviation } from '@react-native-aviation/core';
import { AudioPlugin } from '@react-native-aviation/audio';
import App from './src/App';
import { name as appName } from './app.json';

Aviation.setup({
  plugins: [AudioPlugin],
  audio: { category: 'playback' },
  queue: {
    items: [
      { uri: 'https://example.com/track-1.mp3', mediaType: 'audioOnDemand', title: 'One' },
      { uri: 'https://example.com/track-2.mp3', mediaType: 'audioOnDemand', title: 'Two' },
    ],
    startIndex: 0,
    // autoPlay defaults to false — Aviation never grabs audio focus at boot
    // unless you explicitly ask for it.
  },
}).catch((e) => console.error('[Aviation] setup failed:', e));

AppRegistry.registerComponent(appName, () => App);
```

### Audio Playback

```ts
import { usePlayerActions } from '@react-native-aviation/core';

function PlayButton() {
  const { play } = usePlayerActions();
  return <Button title="Play" onPress={() => play()} />;
}
```

### Video Playback

```tsx
import { VideoView } from '@react-native-aviation/video';

<VideoView
  source={{ uri: 'https://example.com/video.m3u8', mediaType: 'videoOnDemand' }}
  style={{ width: '100%', aspectRatio: 16 / 9 }}
/>;
```

`VideoView` resolves the engine from the singleton configured in your `index.js`. The `source` prop triggers loading automatically (`autoPlay` defaults to `true`). Make sure `VideoPlugin` is in your `Aviation.setup({ plugins: [...] })` list.

### Queue at Runtime

`Aviation.setQueue` accepts the same shape as the setup option, so swapping the queue later doesn't require touching the engine directly:

```ts
import { Aviation } from '@react-native-aviation/core';

await Aviation.setQueue({
  items: nextEpisodes,                  // MediaItemConfig[]
  startIndex: 0,
  autoPlay: true,
});
```

For mid-session navigation, use the imperative hook actions:

```ts
const { skipToNext, skipToPrevious, skipToIndex } = usePlayerActions();
await skipToNext();
await skipToIndex(3);
```

## Features

| Feature                                     | Platform     |
| ------------------------------------------- | ------------ |
| Audio playback (HLS, DASH, MP3, MP4, etc.)  | iOS, Android |
| Video playback with `VideoView`             | iOS, Android |
| Queue management (shuffle, repeat)          | iOS, Android |
| Lock screen / notification controls         | iOS, Android |
| DRM (FairPlay)                              | iOS          |
| DRM (Widevine)                              | Android      |
| Disk caching with LRU eviction              | iOS, Android |
| Preloading (cache pre-download + warm pool) | iOS, Android |
| IMA ads (via `@react-native-aviation/ima-ads`) | iOS, Android |
| Chromecast (via `@react-native-aviation/cast`) | iOS, Android |
| Buffer configuration                        | iOS, Android |
| Picture-in-Picture                          | iOS, Android |
| Live streaming                              | iOS, Android |

## API Overview

### Hooks (from `@react-native-aviation/core`)

| Hook                 | Description                                     |
| -------------------- | ----------------------------------------------- |
| `usePlayer()`        | Combined state + actions                        |
| `usePlayerActions()` | Imperative actions (load, play, pause, seek…)   |
| `usePlayback()`      | Playback state, current item, error             |
| `usePlaybackFor(item)` | Scoped playback state for a specific item     |
| `useMediaPosition()` | Current position, duration, progress, live edge |
| `useQueueState()`    | Queue index, current item source                |
| `useAdState()`       | Ad break info, current ad, `isPlayingAd`        |
| `useCastState()`     | Cast session, available devices                 |

### Aviation Singleton

| Method                                    | Description                                              |
| ----------------------------------------- | -------------------------------------------------------- |
| `setup(options?)`                         | Initialize audio/video system. Call once at app startup. |
| `teardown()`                              | Tear down the engine and plugins.                        |
| `onReady()`                               | Resolves once `setup()` is complete.                     |
| `setQueue({ items, startIndex?, autoPlay? })` | Replace the playback queue. Same shape as `setup({ queue })`. |
| `getEngine()`                             | Get the `PlaybackEngine` instance                        |
| `tryGetEngine()`                          | Get the engine, or `undefined` before setup / after teardown — atomic, no throw |
| `getSession()`                            | Get the `AudioSession` instance                          |
| `activateSession()` / `deactivateSession()` | Manual audio focus control                             |
| `overrideRemoteCommand(command, handler)` | Override a lock screen command with custom JS handler    |
| `clearRemoteCommandOverride(command)`     | Restore native default for a command                     |
| `onRemoteCommand(command, callback)`      | Subscribe to remote command events (returns unsubscribe) |
| `clearCache()`                            | Clear the entire disk cache                              |
| `getCacheSize()`                          | Get current cache size in bytes                          |
| `isCached(uri)`                           | Check if a URI is cached                                 |
| `setCacheEnabled(enabled)`                | Enable/disable caching at runtime                        |
| `onCacheEvent(callback)`                  | Subscribe to cache hit/miss events                       |
| `onPlaybackMetric(callback)`              | Subscribe to playback metric events                      |
| `preload(items)`                          | Preload items (cache pre-download + warm pool)           |
| `setPreloadConfig(config)`                | Update preload config at runtime                         |
| `setPreloadEnabled(enabled)`              | Enable/disable preloading                                |
| `setBufferConfig(config)`                 | Update buffer config at runtime                          |
| `setAdsController(controller)`            | Register an ads controller                               |
| `getAdsController()`                      | Get the registered ads controller                        |
| `setCastController(controller)`           | Register a cast controller                               |
| `getCastController()`                     | Get the registered cast controller                       |

### Engine Methods

Available via `Aviation.getEngine()`:

| Method               | Description                           |
| -------------------- | ------------------------------------- |
| `loadAndPlay(item)`  | Load a `MediaItem` and start playback |
| `play()`             | Resume playback                       |
| `pause()`            | Pause playback                        |
| `stop()`             | Stop playback                         |
| `seekTo(positionMs)` | Seek to position in milliseconds      |
| `setQueue(items)`    | Set the playback queue                |
| `skipToNext()`       | Skip to next item in queue            |
| `skipToPrevious()`   | Skip to previous item in queue        |
| `skipToIndex(index)` | Skip to specific queue index          |
| `setRepeatMode(mode)` | `'off' \| 'one' \| 'all'`            |
| `setNowPlayingInfo(info)` | Update lock screen metadata      |

### Components (from `@react-native-aviation/video`)

**`VideoView`** — Native video surface.

| Prop          | Type                      | Description                                      |
| ------------- | ------------------------- | ------------------------------------------------ |
| `source`      | `VideoSource`             | Media to load. Auto-plays unless `autoPlay={false}`. |
| `autoPlay`    | `boolean`                 | Default `true`.                                  |
| `engine`      | `PlaybackEngineInstance`  | Optional. Defaults to the singleton engine.      |
| `resizeMode`  | `ResizeMode`              | `'contain'`, `'cover'`, `'fill'`, etc.           |
| `pipEnabled`  | `boolean`                 | Enable Picture-in-Picture                        |
| `onPipStart`  | `() => void`              | Called when PiP starts                           |
| `onPipStop`   | `() => void`              | Called when PiP stops                            |
| `onFullscreenEnter` / `onFullscreenExit` | `() => void` | Fullscreen lifecycle callbacks       |
| `surfaceType` | `SurfaceType`             | Android only: `'surfaceView'` or `'textureView'` |
| `selectedVideoTrack` / `selectedSubtitleTrack` / `selectedAudioTrack` | — | Track selection |
| `adTagUrl`    | `string`                  | VAST/VMAP ad tag (requires IMA plugin)           |
| `fullscreenControls` | `React.ReactNode`  | Overlay rendered during `enterFullscreen()`      |
| `videoRef`    | `RefObject<VideoViewRef>` | Ref for imperative control (PiP, fullscreen)     |

Accepts all standard `ViewProps`.

### Plugins

Compose capabilities via `Aviation.setup({ plugins: [...] })`:

| Plugin                           | From                                   | Description                                 |
| -------------------------------- | -------------------------------------- | ------------------------------------------- |
| `AudioPlugin`                    | `@react-native-aviation/audio`         | Audio decoder pipeline                      |
| `VideoPlugin`                    | `@react-native-aviation/video`         | Video decoder pipeline                      |
| `CachePlugin(config)`            | `@react-native-aviation/core`          | Disk cache with LRU eviction                |
| `PreloadPlugin(config)`          | `@react-native-aviation/core`          | Warm-pool preloading                        |
| `BufferPlugin(config)`           | `@react-native-aviation/core`          | Tune min/max buffer durations               |

See [MIGRATING.md](./MIGRATING.md) for migration guides from `react-native-video` and `react-native-track-player`.

## Platform Requirements

| Requirement   | Version               |
| ------------- | --------------------- |
| iOS           | 16.0+                 |
| Android       | API 24+ (Android 7.0) |
| React Native  | >= 0.76.0             |
| Nitro Modules | ^0.33.9               |

## License

MIT
