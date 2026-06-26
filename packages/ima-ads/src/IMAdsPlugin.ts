import type { AdsConfig, MediaPlugin } from '@react-native-aviation/core';
import { enableIMAds, disableIMAds } from './IMAds';

/** Player-scoped Google IMA plugin. */
export function IMAdsPlugin(config: AdsConfig): MediaPlugin {
  return {
    name: 'ima-ads',
    setup({ player }) {
      enableIMAds(player, config);
    },
    teardown({ player }) {
      disableIMAds(player);
    },
  };
}
