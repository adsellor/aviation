package com.margelo.nitro.aviation.recorder

class RecorderException(message: String) : RuntimeException(message)

internal object RecorderErrors {
    fun busy(state: String) = RecorderException(
        "[Aviation] Recorder is $state; call stop() before starting again."
    )

    fun permissionDenied() = RecorderException(
        "[Aviation] Microphone permission was denied. Request RECORD_AUDIO before recording."
    )

    fun inputUnavailable() = RecorderException(
        "[Aviation] Failed to start audio capture. The microphone is likely held by another app."
    )

    fun unsupportedFormat(rate: Int, channels: Int) = RecorderException(
        "[Aviation] The device cannot capture at $rate Hz with $channels channel(s)."
    )

    fun outOfSpace(needed: Long) = RecorderException(
        "[Aviation] Not enough free space to record — $needed bytes required."
    )

    fun io(detail: String) = RecorderException("[Aviation] Recording I/O failed: $detail")
}
