/**
 * Audio-route detection.
 *
 * AirPlay is not Cast: it is an audio session route. The local engine keeps
 * playing and keeps owning transport — the sound simply comes out somewhere
 * else. Nothing here installs an output or takes commands away from the engine,
 * which is exactly what distinguishes it from a Cast session.
 */
import type { AudioSession } from '../specs/AudioSession.nitro';
import type { OutputPresence } from './outputPresence';

type CallbackGuard = () => boolean;

export interface RouteWiring {
  wireAirPlayDetection(
    session: AudioSession,
    isCurrentEvent?: CallbackGuard
  ): void;
}

export function createRouteWiring(presence: OutputPresence): RouteWiring {
  let onAirPlay = false;

  return {
    wireAirPlayDetection(
      session: AudioSession,
      isCurrentEvent: CallbackGuard = () => true
    ): void {
      session.onRouteChange((reason, previousRoute) => {
        if (!isCurrentEvent()) return;

        const prevWasAirPlay = previousRoute.toLowerCase().includes('airplay');

        // Only on a genuine transition: route changes fire for reasons that
        // have nothing to do with AirPlay, and republishing on each would
        // churn every useCastState subscriber.
        if (reason === 'newDeviceAvailable' && !prevWasAirPlay) {
          if (onAirPlay) return;
          onAirPlay = true;
          presence.setRoute({ name: previousRoute, type: 'airplay' });
        } else if (reason === 'oldDeviceUnavailable' && prevWasAirPlay) {
          if (!onAirPlay) return;
          onAirPlay = false;
          presence.setRoute(undefined);
        }
      });
    },
  };
}
