import { createElement } from 'react';
import type { ViewProps } from 'react-native';
import { getHostComponent } from 'react-native-nitro-modules';
import type {
  NitroAirPlayButtonProps,
  AirPlayButtonMethods,
} from '@react-native-aviation/core';
import { AirPlayButtonConfig } from '@react-native-aviation/core';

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

/** iOS only — native AirPlay route picker. Renders an empty view on Android. */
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
