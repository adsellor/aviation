# react-native-aviation

Unified React Native audio/video media library.

## Installation

```sh
yarn add react-native-aviation react-native-nitro-modules
# or
npm install react-native-aviation react-native-nitro-modules
```

[`react-native-nitro-modules`](https://nitro.margelo.com/) is a required peer dependency.

For iOS, install pods:

```sh
cd ios && pod install
```

## Quick Start

### Audio Playback

```ts
import { Aviation, MediaItem } from 'react-native-aviation';

await Aviation.setup();

const engine = Aviation.getEngine();
const item = MediaItem.create({ uri: 'https://example.com/track.mp3' });
await engine.loadAndPlay(item);
```

### Video Playback

```tsx
import { Aviation, MediaItem, VideoView } from 'react-native-aviation';

const engine = Aviation.getEngine();
const item = MediaItem.create({
  uri: 'https://example.com/video.m3u8',
  mediaType: 'video',
});
await engine.loadAndPlay(item);

<VideoView engine={engine} style={{ width: '100%', aspectRatio: 16 / 9 }} />;
```

### Queue Management

```ts
const engine = Aviation.getEngine();

const items = uris.map((uri) => MediaItem.create({ uri }));
engine.setQueue(items);

await engine.skipToNext();
await engine.skipToPrevious();
await engine.skipToIndex(3);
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
| IMA ads (via `@aviation/ima-ads`)           | iOS, Android |
| Buffer configuration                        | iOS, Android |
| Picture-in-Picture                          | iOS, Android |
| Live streaming                              | iOS, Android |

## API Overview

### Hooks

| Hook                 | Description                                     |
| -------------------- | ----------------------------------------------- |
| `usePlayback()`      | Playback state, current item, error             |
| `useMediaPosition()` | Current position, duration, progress, live edge |
| `useQueueState()`    | Queue index, current item source                |
| `useAdState()`       | Ad break info, current ad, `isPlayingAd`        |

### Aviation Singleton

| Method                                    | Description                                              |
| ----------------------------------------- | -------------------------------------------------------- |
| `setup(options?)`                         | Initialize audio/video system. Call once at app startup. |
| `getEngine()`                             | Get the `PlaybackEngine` instance                        |
| `getSession()`                            | Get the `AudioSession` instance                          |
| `overrideRemoteCommand(command, handler)` | Override a lock screen command with custom JS handler    |
| `clearRemoteCommandOverride(command)`     | Restore native default for a command                     |
| `onRemoteCommand(command, callback)`      | Subscribe to remote command events (observer)            |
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

### Components

**`VideoView`** — Native video surface.

| Prop          | Type                      | Description                                      |
| ------------- | ------------------------- | ------------------------------------------------ |
| `engine`      | `PlaybackEngineInstance`  | Required. The playback engine instance.          |
| `resizeMode`  | `ResizeMode`              | `'contain'`, `'cover'`, `'fill'`, etc.           |
| `pipEnabled`  | `boolean`                 | Enable Picture-in-Picture                        |
| `onPipStart`  | `() => void`              | Called when PiP starts                           |
| `onPipStop`   | `() => void`              | Called when PiP stops                            |
| `surfaceType` | `SurfaceType`             | Android only: `'surfaceView'` or `'textureView'` |
| `videoRef`    | `RefObject<VideoViewRef>` | Ref for imperative control                       |

Accepts all standard `ViewProps`.

## Platform Requirements

| Requirement   | Version               |
| ------------- | --------------------- |
| iOS           | 16.0+                 |
| Android       | API 24+ (Android 7.0) |
| React Native  | >= 0.76.0             |
| Nitro Modules | ^0.33.9               |

## Unstable Internal API

The following members on the `Aviation` singleton are marked `@internal`. They are used by hooks internally and are **not part of the public API**. They may change without notice.

### Snapshot Getters

| Getter               | Type                               |
| -------------------- | ---------------------------------- |
| `playbackState`      | `PlaybackState`                    |
| `mediaPosition`      | `MediaPosition`                    |
| `currentItem`        | `MediaItemInstance \| undefined`   |
| `currentItemSource`  | `ItemSource`                       |
| `queueIndex`         | `number`                           |
| `error`              | `string \| undefined`              |
| `isPlayingAd`        | `boolean`                          |
| `currentAdBreak`     | `AdBreakInfo \| undefined`         |
| `currentAd`          | `AdInfo \| undefined`              |
| `lastCacheEvent`     | `{ uri, hit, bytes } \| undefined` |
| `lastPlaybackMetric` | `PlaybackMetricEvent \| undefined` |

### Subscribe Methods

| Method                        | Notified On               |
| ----------------------------- | ------------------------- |
| `subscribeState(cb)`          | Playback state changes    |
| `subscribePosition(cb)`       | Position/duration updates |
| `subscribeCurrentItem(cb)`    | Current item changes      |
| `subscribeError(cb)`          | Error events              |
| `subscribeQueue(cb)`          | Queue changes             |
| `subscribeCacheEvent(cb)`     | Cache hit/miss events     |
| `subscribePlaybackMetric(cb)` | Playback metric events    |
| `subscribeAdState(cb)`        | Ad state changes          |

All subscribe methods return an unsubscribe function: `() => void`.

## License

MIT
