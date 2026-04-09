import type {
  HybridView,
  HybridViewProps,
  HybridViewMethods,
} from 'react-native-nitro-modules';

/**
 * Props for CastButton — the native Google Cast device picker button.
 */
export interface CastButtonProps extends HybridViewProps {
  /** Tint color for the Cast icon. Default: white. */
  tintColor: string;
  /**
   * When true (default), the button is always visible regardless of whether
   * any Cast devices are discovered on the network. Tapping while no devices
   * are available shows a "no devices found" dialog.
   *
   * When false, the native GCKUICastButton / MediaRouteButton default behavior
   * applies: the button hides itself when no devices are discovered.
   *
   * Default: true — most apps want a visible Cast icon at all times.
   */
  alwaysVisible: boolean;
}

export interface CastButtonMethods extends HybridViewMethods {}

/**
 * CastButton renders the native Google Cast button.
 * On iOS: GCKUICastButton. On Android: MediaRouteButton.
 *
 * Tapping shows the Cast device picker.
 */
export type CastButton = HybridView<CastButtonProps, CastButtonMethods>;
