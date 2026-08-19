import Foundation

/// Builds the RMS envelope during capture so nothing has to decode the file
/// later to draw a waveform.
final class PeakAccumulator {
    /// Counted in samples, not frames: `append` is fed interleaved data, so a
    /// bucket has to span `channels` samples per frame to stay time-based.
    private let samplesPerBucket: Int
    private var bucketSamples = 0
    private var bucketSum: Float = 0
    private var peaks: [UInt8] = []

    init(sampleRate: Double, peaksPerSecond: Double, channels: Int) {
        let framesPerBucket = max(Int(sampleRate / max(peaksPerSecond, 1)), 1)
        samplesPerBucket = framesPerBucket * max(channels, 1)
        peaks.reserveCapacity(Int(peaksPerSecond) * 600)
    }

    func append(_ samples: UnsafePointer<Float>, count: Int) {
        for index in 0 ..< count {
            let sample = samples[index]
            bucketSum += sample * sample
            bucketSamples += 1

            if bucketSamples == samplesPerBucket {
                flushBucket()
            }
        }
    }

    /// Most recent bucket level, 0…1, for level events.
    private(set) var lastLevel: Float = 0

    func finish() -> Data {
        if bucketSamples > 0 { flushBucket() }
        return Data(peaks)
    }

    private func flushBucket() {
        let rms = (bucketSum / Float(bucketSamples)).squareRoot()
        lastLevel = min(rms, 1)
        peaks.append(UInt8(lastLevel * 255))
        bucketSum = 0
        bucketSamples = 0
    }
}
