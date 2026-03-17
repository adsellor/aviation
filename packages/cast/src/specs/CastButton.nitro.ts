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
}

export interface CastButtonMethods extends HybridViewMethods {}

/**
 * CastButton renders the native Google Cast button.
 * On iOS: GCKUICastButton. On Android: MediaRouteButton.
 *
 * Tapping shows the Cast device picker.
 */
export type CastButton = HybridView<CastButtonProps, CastButtonMethods>;
