import { createElement } from 'react';
import type { ViewProps } from 'react-native';
import { getHostComponent } from 'react-native-nitro-modules';
import type {
  CastButtonProps as NitroCastButtonProps,
  CastButtonMethods,
} from '../specs/CastButton.nitro';
import CastButtonConfig from '../../nitrogen/generated/shared/json/CastButtonConfig.json';

const NativeCastButton = getHostComponent<
  NitroCastButtonProps,
  CastButtonMethods
>('CastButton', () => CastButtonConfig);

export interface CastButtonProps extends ViewProps {
  /** Tint color for the Cast icon. Default: '#FFFFFF'. */
  tintColor?: string;
}

/**
 * CastButton — renders the native Google Cast device picker button.
 *
 * On iOS this wraps GCKUICastButton, on Android it wraps MediaRouteButton.
 * Tapping shows the Cast device picker dialog.
 *
 * Requires `enableCast()` to have been called first.
 */
export function CastButton({
  tintColor = '#FFFFFF',
  ...viewProps
}: CastButtonProps): React.JSX.Element {
  return createElement(NativeCastButton, {
    ...viewProps,
    tintColor,
  });
}
