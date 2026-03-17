import { createElement } from 'react';
import type { ViewProps } from 'react-native';
import { getHostComponent } from 'react-native-nitro-modules';
import type {
  AirPlayButtonProps as NitroAirPlayButtonProps,
  AirPlayButtonMethods,
} from '../specs/AirPlayButton.nitro';
import AirPlayButtonConfig from '../../nitrogen/generated/shared/json/AirPlayButtonConfig.json';

const NativeAirPlayButton = getHostComponent<
  NitroAirPlayButtonProps,
  AirPlayButtonMethods
>('AirPlayButton', () => AirPlayButtonConfig);

export interface AirPlayButtonProps extends ViewProps {
  /** Tint color for the AirPlay icon. Default: system blue. */
  tintColor?: string;
  /** Tint color when AirPlay route is active. */
  activeTintColor?: string;
}

/**
 * AirPlayButton renders the native AirPlay route picker on iOS.
 * On Android, this renders an empty view (AirPlay is iOS-only).
 *
 * Tapping shows the system route picker sheet for selecting
 * AirPlay devices (Apple TV, HomePod, AirPlay speakers).
 *
 * @example
 * ```tsx
 * <AirPlayButton tintColor="#007AFF" style={{ width: 44, height: 44 }} />
 * ```
 */
export function AirPlayButton({
  tintColor = '',
  activeTintColor = '',
  ...viewProps
}: AirPlayButtonProps): React.JSX.Element {
  return createElement(NativeAirPlayButton, {
    ...viewProps,
    tintColor,
    activeTintColor,
  });
}
