import type { AdsConfig, MediaPlugin } from '@react-native-aviation/core';
import { enableIMAds, disableIMAds } from './IMAds';

/** Plugin-shaped wrapper around `enableIMAds` for use in `Aviation.setup({ plugins })`. */
export function IMAdsPlugin(config: AdsConfig): MediaPlugin {
  return {
    name: 'ima-ads',
    onSetup() {
      enableIMAds(config);
    },
    onTeardown() {
      disableIMAds();
    },
  };
}
