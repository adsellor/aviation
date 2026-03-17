import type { ViewProps } from 'react-native';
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
export declare function AirPlayButton({ tintColor, activeTintColor, ...viewProps }: AirPlayButtonProps): React.JSX.Element;
//# sourceMappingURL=AirPlayButton.d.ts.map