import type { AviationStore } from '../store';
import type { PlaybackEngine } from '../specs/PlaybackEngine.nitro';
import type { AdsController } from '../specs/AdsController.nitro';
import type { CastControllerLike } from '../modules/castWiring';
import type { RemoteCommand, RemoteCommandEvent } from '../specs/types.nitro';

export interface PluginPlayer {
  readonly id: string;
  readonly engine: PlaybackEngine;
  readonly store: AviationStore;
  /**
   * Whether a plugin with the given name is installed on this player.
   * During setup, reflects the plugins registered so far (in install order).
   */
  hasPlugin(name: string): boolean;
  setAdsController(controller: AdsController): void;
  clearAdsController(): void;
  getAdsController(): AdsController | undefined;
  setCastController(controller: CastControllerLike): void;
  clearCastController(): void;
  getCastController(): CastControllerLike | undefined;
  overrideRemoteCommand(
    command: RemoteCommand,
    handler: (event: RemoteCommandEvent) => void
  ): void;
}

export interface PluginContext {
  readonly player: PluginPlayer;
  readonly engine: PlaybackEngine;
  readonly store: AviationStore;
}

/**
 * Player-scoped plugin contract.
 *
 * Plugins receive the player they are attached to. They must not discover a
 * global engine or mutate process-wide Aviation state.
 */
export interface MediaPlugin {
  readonly name: string;
  setup(context: PluginContext): void | Promise<void>;
  teardown(context: PluginContext): void | Promise<void>;
}
