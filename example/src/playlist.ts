import type { MediaItemConfig } from '@react-native-aviation/core';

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
    duration: 60000,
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
];

export const FIRST_ENTRY = PLAYLIST[0] as PlaylistEntry;
