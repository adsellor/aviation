import Foundation

enum RecorderError: LocalizedError {
    case busy(String)
    case inputUnavailable
    case permissionDenied
    case unsupportedFormat(Double, Double)
    case outOfSpace(Int64)
    case io(String)

    var errorDescription: String? {
        switch self {
        case let .busy(state):
            "[Aviation] Recorder is \(state); call stop() before starting again."
        case .permissionDenied:
            "[Aviation] Microphone permission was denied. Enable it in Settings to record."
        case .inputUnavailable:
            """
            [Aviation] No audio input is available. Configure an audio session \
            with the `playAndRecord` category and activate it before recording — \
            see AudioSession in @react-native-aviation/core.
            """
        case let .unsupportedFormat(rate, channels):
            "[Aviation] The device cannot capture at \(Int(rate)) Hz with \(Int(channels)) channel(s)."
        case let .outOfSpace(needed):
            "[Aviation] Not enough free space to record — \(needed) bytes required."
        case let .io(detail):
            "[Aviation] Recording I/O failed: \(detail)"
        }
    }
}
