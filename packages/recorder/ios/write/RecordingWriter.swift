import AVFoundation
import CryptoKit
import Foundation

struct WriterResult {
    let url: URL
    let byteSize: Int64
    let contentHash: String
}

/// A sink for captured PCM. Implementations write to `<url>.part` and rename
/// on `finish()`, so a file at `url` is complete or absent — never half.
protocol RecordingWriter: AnyObject {
    var url: URL { get }
    var bytesWritten: Int64 { get }
    func write(_ buffer: AVAudioPCMBuffer) throws
    func finish() throws -> WriterResult
    func discard()
}

extension RecordingWriter {
    var partURL: URL { url.appendingPathExtension("part") }
}

func hexDigest(ofFileAt url: URL) throws -> String {
    guard let handle = try? FileHandle(forReadingFrom: url) else {
        throw RecorderError.io("cannot read \(url.lastPathComponent) for hashing")
    }
    defer { try? handle.close() }

    var hasher = SHA256()
    while let chunk = try handle.read(upToCount: 1 << 20), !chunk.isEmpty {
        hasher.update(data: chunk)
    }
    return hasher.finalize().map { String(format: "%02x", $0) }.joined()
}

/// LPCM into CAF or WAV. Both tolerate truncation; neither is small.
final class PCMFileWriter: RecordingWriter {
    let url: URL
    private(set) var bytesWritten: Int64 = 0
    private var file: AVAudioFile?

    init(url: URL, format: AVAudioFormat, container: RecorderContainer) throws {
        self.url = url

        var settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: format.sampleRate,
            AVNumberOfChannelsKey: format.channelCount,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
        ]
        if container == .wav {
            settings[AVLinearPCMIsNonInterleaved] = false
        }

        do {
            file = try AVAudioFile(forWriting: url.appendingPathExtension("part"), settings: settings)
        } catch {
            throw RecorderError.io(error.localizedDescription)
        }
    }

    func write(_ buffer: AVAudioPCMBuffer) throws {
        guard let file else { return }
        do {
            try file.write(from: buffer)
            bytesWritten = Int64(file.length) * Int64(2 * buffer.format.channelCount)
        } catch {
            throw RecorderError.io(error.localizedDescription)
        }
    }

    func finish() throws -> WriterResult {
        file = nil // closes the file descriptor

        let part = partURL
        try? FileManager.default.removeItem(at: url)
        try FileManager.default.moveItem(at: part, to: url)

        let attributes = try? FileManager.default.attributesOfItem(atPath: url.path)
        let size = (attributes?[.size] as? NSNumber)?.int64Value ?? bytesWritten
        return try WriterResult(url: url, byteSize: size, contentHash: hexDigest(ofFileAt: url))
    }

    func discard() {
        file = nil
        try? FileManager.default.removeItem(at: partURL)
    }
}
