import type { MediaPlugin } from '@react-native-aviation/core';
import { enableCast, disableCast } from './Cast';
import type { CastConfig } from './specs/CastControllerFactory.nitro';

/** Plugin-shaped wrapper around `enableCast` for use in `Aviation.setup({ plugins })`. */
export function CastPlugin(config: CastConfig): MediaPlugin {
  return {
    name: 'cast',
    onSetup() {
      enableCast(config);
    },
    onTeardown() {
      disableCast();
    },
  };
}
