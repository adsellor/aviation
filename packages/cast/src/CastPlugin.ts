import type { MediaPlugin } from '@react-native-aviation/core';
import { enableCast, disableCast } from './Cast';
import type { CastConfig } from './specs/CastControllerFactory.nitro';

/** Player-scoped Cast plugin. */
export function CastPlugin(config: CastConfig): MediaPlugin {
  return {
    name: 'cast',
    setup({ player }) {
      enableCast(player, config);
    },
    teardown({ player }) {
      disableCast(player);
    },
  };
}
