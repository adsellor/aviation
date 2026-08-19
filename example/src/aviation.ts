import {
  AudioPlugin,
  BufferPlugin,
  CachePlugin,
  PreloadPlugin,
  createAviation,
  type AviationLogger,
  type AviationPlayer,
  type RemoteCommand,
} from '@react-native-aviation/core';
import { VideoPlugin } from '@react-native-aviation/video';
import { CastPlugin } from '@react-native-aviation/cast';
import { IMAdsPlugin } from '@react-native-aviation/ima-ads';
import { PLAYLIST } from './playlist';

export const DEMO_AD_TAG =
  'https://pubads.g.doubleclick.net/gampad/ads?iu=/21775744923/external/single_ad_samples&description_url=https%3A%2F%2Fexample.com&tfcd=0&npa=0&sz=640x480&gdfp_req=1&output=vast&unviewed_position_start=1&env=vp&impl=s&correlator=';

const REMOTE_COMMANDS: RemoteCommand[] = [
  'play',
  'pause',
  'togglePlayPause',
  'nextTrack',
  'previousTrack',
  'skipForward',
  'skipBackward',
  'seekTo',
];

const logger: AviationLogger = {
  debug(tag, message, data) {
    console.log(`[aviation:${tag}] ${message}`, data ?? '');
  },
  error(tag, message, data) {
    console.error(`[aviation:${tag}] ${message}`, data ?? '');
  },
  info(tag, message, data) {
    console.info(`[aviation:${tag}] ${message}`, data ?? '');
  },
  warn(tag, message, data) {
    console.warn(`[aviation:${tag}] ${message}`, data ?? '');
  },
  verbose(tag, message, data) {
    console.log(`[aviation:${tag}:verbose] ${message}`, data ?? '');
  },
};

// Created once at import, outside any React lifecycle. The instance and its
// player live for the app's lifetime; components only observe them.
export const aviation = createAviation({
  audioFocusPolicy: 'exclusive',
  logLevel: 'debug',
  logger,
});

// The queue is loaded after setup on purpose: the demo streams from
// third-party hosts, and one flaky URL should degrade playback, not blank
// the whole app.
export const player: Promise<AviationPlayer> = aviation
  .createPlayer({
    id: 'aviation-spotify-clone',
    plugins: [
      AudioPlugin,
      VideoPlugin,
      CachePlugin({ maxSizeBytes: 512 * 1024 * 1024 }),
      PreloadPlugin({ itemCount: 3, ttlSeconds: 600 }),
      BufferPlugin({
        minBufferMs: 15000,
        maxBufferMs: 50000,
        playBufferMs: 2500,
      }),
      IMAdsPlugin({
        adTagUrl: DEMO_AD_TAG,
        enablePreroll: true,
        enablePostroll: true,
        cuePoints: [{ timeMs: 120000, adTagUrl: DEMO_AD_TAG }],
        language: 'en',
        maxRedirects: 4,
      }),
      CastPlugin({ appId: 'CC1AD845' }),
    ],
    audio: {
      category: 'playback',
      mode: 'moviePlayback',
      allowAirPlay: true,
      allowBluetooth: true,
    },
    enabledCommands: REMOTE_COMMANDS,
    compactCommands: ['previousTrack', 'togglePlayPause', 'nextTrack'],
    skipIntervalMs: 30000,
    autoDeactivateOnQueueEnd: false,
  })
  .then((resolved) => {
    resolved
      .setQueue({ items: PLAYLIST, startIndex: 0, autoPlay: false })
      .catch((error: unknown) => {
        logger.warn('example', 'Demo queue failed to load', { error });
      });
    return resolved;
  });
