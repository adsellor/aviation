package com.margelo.nitro.aviation.bridge

/**
 * Rejection carrier for playback failures crossing the Nitro bridge.
 *
 * Nitro serializes a rejected Throwable for JS as `toString()` plus a
 * captured Java stack. A bare RuntimeException therefore delivered
 * "java.lang.RuntimeException: <diagnostic dump> at com.margelo…" as the
 * error consumers see — platform noise where the contract is
 * `"<human message> [CODE]"`. This subclass drops stack capture and
 * renders as its message only; the machine-readable code stays inside the
 * message and in `HybridPlaybackEngine.lastErrorCode`.
 */
class PlaybackRejection(message: String) : RuntimeException(message) {
    override fun fillInStackTrace(): Throwable = this
    override fun toString(): String = message ?: ""
}
