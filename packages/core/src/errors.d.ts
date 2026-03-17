/**
 * Typed error codes emitted by the Aviation playback system.
 *
 * These map to the error codes flowing from native:
 * - C state machine: LOAD_ERROR, PLAYBACK_ERROR, BUFFER_ERROR
 * - iOS DRM adapter: DRM_CERTIFICATE_FAILED, DRM_LICENSE_FAILED, DRM_KEY_EXPIRED
 * - Android ExoPlayer: PLAYER_ERROR_* (mapped to DECODE_ERROR)
 * - Network layer: NETWORK_ERROR
 *
 * Unrecognized native codes are mapped to UNKNOWN.
 */
export type AviationErrorCode = 'LOAD_ERROR' | 'PLAYBACK_ERROR' | 'BUFFER_ERROR' | 'NETWORK_ERROR' | 'DECODE_ERROR' | 'DRM_LICENSE_FAILED' | 'DRM_CERTIFICATE_FAILED' | 'DRM_KEY_EXPIRED' | 'QUEUE_EMPTY' | 'INDEX_OUT_OF_RANGE' | 'NOT_INITIALIZED' | 'UNKNOWN';
/**
 * Structured playback error with a typed code and retryability hint.
 *
 * Extends `Error` so it works everywhere a plain error does —
 * `error.message` still returns the human-readable string.
 *
 * @example
 * ```ts
 * const { error } = usePlayback();
 * if (error) {
 *   switch (error.code) {
 *     case 'DRM_LICENSE_FAILED':
 *       showDrmAuthPrompt();
 *       break;
 *     case 'NETWORK_ERROR':
 *       if (error.isRetryable) showRetryButton();
 *       break;
 *     default:
 *       showGenericError(error.message);
 *   }
 * }
 * ```
 */
export declare class AviationError extends Error {
    /** Typed error code for programmatic handling. */
    readonly code: AviationErrorCode;
    /**
     * The raw error code string from the native layer before mapping.
     * Useful for debugging platform-specific issues (e.g. `"PLAYER_ERROR_1001"`).
     */
    readonly nativeCode: string;
    /**
     * Whether this error is typically transient and worth retrying.
     * `true` for NETWORK_ERROR, BUFFER_ERROR, DRM_LICENSE_FAILED.
     */
    readonly isRetryable: boolean;
    constructor(code: AviationErrorCode, message: string, nativeCode: string);
}
/**
 * Map a raw native error code string to a typed AviationErrorCode.
 *
 * Native codes arrive as:
 * - C state machine: "LOAD_ERROR", "PLAYBACK_ERROR", "BUFFER_ERROR"
 * - iOS DRM adapter: "DRM_CERTIFICATE_FAILED", "DRM_LICENSE_FAILED", "DRM_KEY_EXPIRED"
 * - Android ExoPlayer: "PLAYER_ERROR_${number}"
 * - Empty string: no code provided
 */
export declare function mapNativeErrorCode(nativeCode: string): AviationErrorCode;
//# sourceMappingURL=errors.d.ts.map