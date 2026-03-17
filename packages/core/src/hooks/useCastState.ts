import { useSyncExternalStore } from 'react';
import { store } from '../store';
import type { CastState, CastDevice } from '../specs/types.nitro';

export interface CastStateInfo {
  /** Current cast connection state. */
  state: CastState;
  /** Connected device info, if any. */
  device: CastDevice | undefined;
  /** Whether audio/video is being sent to an external device. */
  isConnected: boolean;
}

/**
 * Subscribe to AirPlay/cast connection state changes.
 *
 * On iOS, this detects AirPlay output routes via AVAudioSession route changes.
 * On Android, this returns 'disconnected' (Chromecast support requires @aviation/cast package).
 *
 * @example
 * ```tsx
 * const { isConnected, device } = useCastState();
 * if (isConnected) {
 *   console.log(`Playing on ${device?.name}`);
 * }
 * ```
 */
export function useCastState(): CastStateInfo {
  const state = useSyncExternalStore(
    store.subscribeCastState,
    store.getCastStateSnapshot,
    store.getCastStateSnapshot
  );
  return state;
}
