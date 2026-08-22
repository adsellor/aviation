import type { MediaItemConfig } from '@react-native-aviation/core';
import { Platform } from 'react-native';

export type PlaylistEntry = MediaItemConfig & {
  id: string;
  kind: 'audio' | 'video';
  accent: string;
  energy: string;
};

export const PLAYLIST: PlaylistEntry[] = [
  {
    id: 'bunny',
    kind: 'video',
    accent: '#2ee59d',
    energy: 'Video VOD',
    uri: 'https://media.w3.org/2010/05/bunny/movie.mp4',
    mediaType: 'videoOnDemand',
    mimeType: 'video/mp4',
    title: 'Big Buck Bunny',
    artist: 'Blender Foundation',
    album: 'Open Movie Collection',
    artworkUri: 'https://picsum.photos/seed/aviation-bunny/900/900',
    duration: 634000,
  },
  {
    id: 'helix-1',
    kind: 'audio',
    accent: '#ffcf5a',
    energy: 'Audio VOD',
    uri: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3',
    mediaType: 'audioOnDemand',
    mimeType: 'audio/mpeg',
    title: 'SoundHelix Song 1',
    artist: 'SoundHelix',
    album: 'Demo Signals',
    artworkUri: 'https://picsum.photos/seed/aviation-helix-one/900/900',
    duration: 372000,
  },
  {
    id: 'tears',
    kind: 'video',
    accent: '#8ab4ff',
    energy: 'Video HLS',
    uri: 'https://stream.mux.com/v69RSHhFelSm4701snP22dYz2jICy4E4FUyk02rW4gxRM.m3u8',
    mediaType: 'videoOnDemand',
    mimeType: 'application/x-mpegURL',
    title: 'Tears of Steel',
    artist: 'Blender Foundation',
    album: 'Open Movie Collection',
    artworkUri: 'https://picsum.photos/seed/aviation-tears/900/900',
    duration: 734000,
  },
  {
    id: 'helix-2',
    kind: 'audio',
    accent: '#ff7a90',
    energy: 'Audio VOD',
    uri: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-2.mp3',
    mediaType: 'audioOnDemand',
    mimeType: 'audio/mpeg',
    title: 'SoundHelix Song 2',
    artist: 'SoundHelix',
    album: 'Demo Signals',
    artworkUri: 'https://picsum.photos/seed/aviation-helix-two/900/900',
    duration: 326000,
  },
  {
    id: 'sintel',
    kind: 'video',
    accent: '#c792ff',
    energy: 'Video VOD',
    uri: 'https://media.w3.org/2010/05/sintel/trailer.mp4',
    mediaType: 'videoOnDemand',
    mimeType: 'video/mp4',
    title: 'Sintel (trailer)',
    artist: 'Blender Foundation',
    album: 'Open Movie Collection',
    artworkUri: 'https://picsum.photos/seed/aviation-sintel/900/900',
    duration: 52000,
  },
  {
    id: 'helix-3',
    kind: 'audio',
    accent: '#f79042',
    energy: 'Audio VOD',
    uri: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-3.mp3',
    mediaType: 'audioOnDemand',
    mimeType: 'audio/mpeg',
    title: 'SoundHelix Song 3',
    artist: 'SoundHelix',
    album: 'Demo Signals',
    artworkUri: 'https://picsum.photos/seed/aviation-helix-three/900/900',
    duration: 343000,
  },
  {
    id: 'live',
    kind: 'video',
    accent: '#5ad1ff',
    energy: 'Video LIVE',
    uri: 'https://dwamdstream102.akamaized.net/hls/live/2015525/dwstream102/index.m3u8',
    mediaType: 'videoLive',
    mimeType: 'application/x-mpegURL',
    title: 'DW Live',
    artist: 'Deutsche Welle',
    album: 'Live',
    artworkUri: 'https://picsum.photos/seed/aviation-live/900/900',
  },
  {
    id: 'live-local',
    kind: 'video',
    accent: '#9ef0ff',
    energy: 'Video LIVE (local fixture)',
    uri:
      Platform.OS === 'android'
        ? 'http://10.0.2.2:9090/live/index.m3u8'
        : 'http://localhost:9090/live/index.m3u8',
    mediaType: 'videoLive',
    mimeType: 'application/x-mpegURL',
    title: 'Live (local fixture)',
    artist: 'Aviation E2E',
    album: 'Live',
    artworkUri: 'https://picsum.photos/seed/aviation-live-local/900/900',
  },
];

export const FIRST_ENTRY = PLAYLIST[0] as PlaylistEntry;
