import { createElement, memo } from 'react';
import type { ViewProps } from 'react-native';
import { getHostComponent } from 'react-native-nitro-modules';
import type {
  CastButtonProps as NitroCastButtonProps,
  CastButtonMethods,
} from '../specs/CastButton.nitro';
import { CastButtonConfig } from '../nitrogen-configs';

const NativeCastButton = getHostComponent<
  NitroCastButtonProps,
  CastButtonMethods
>('CastButton', () => CastButtonConfig);

export interface CastButtonProps extends ViewProps {
  /** Tint color for the Cast icon. Default: '#FFFFFF'. */
  tintColor?: string;
  /**
   * Keep the button visible even when no Cast devices are on the network;
   * tapping shows a "no devices found" dialog. Default: true.
   */
  alwaysVisible?: boolean;
}

/** Native Google Cast device picker (GCKUICastButton iOS, MediaRouteButton Android). */
export const CastButton = memo(function CastButton({
  tintColor = '#FFFFFF',
  alwaysVisible = true,
  ...viewProps
}: CastButtonProps): React.JSX.Element {
  return createElement(NativeCastButton, {
    ...viewProps,
    tintColor,
    alwaysVisible,
  });
});
