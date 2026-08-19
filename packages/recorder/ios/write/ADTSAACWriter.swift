import AVFoundation
import CryptoKit
import Foundation

/// AAC encoded at capture time and framed as ADTS.
///
/// ADTS is the default because it is the only container both platforms can
/// write and read, and because a truncated ADTS file is a shorter recording
/// rather than an unplayable one — an MP4 killed before its `moov` atom is
/// written is lost entirely.
final class ADTSAACWriter: RecordingWriter {
    private static let sampleRateTable: [Double] = [
        96000, 88200, 64000, 48000, 44100, 32000,
        24000, 22050, 16000, 12000, 11025, 8000, 7350,
    ]

    let url: URL
    private(set) var bytesWritten: Int64 = 0

    private let handle: FileHandle
    private let converter: AVAudioConverter
    private let outputFormat: AVAudioFormat
    private let rateIndex: Int
    private let channelConfig: Int
    private var hasher = SHA256()
    private var framesSinceSync = 0

    init(url: URL, sourceFormat: AVAudioFormat, bitrate: Int) throws {
        self.url = url

        guard let index = Self.sampleRateTable.firstIndex(of: sourceFormat.sampleRate) else {
            throw RecorderError.unsupportedFormat(sourceFormat.sampleRate, Double(sourceFormat.channelCount))
        }
        rateIndex = index
        channelConfig = Int(sourceFormat.channelCount)

        var description = AudioStreamBasicDescription(
            mSampleRate: sourceFormat.sampleRate,
            mFormatID: kAudioFormatMPEG4AAC,
            mFormatFlags: 0,
            mBytesPerPacket: 0,
            mFramesPerPacket: 1024,
            mBytesPerFrame: 0,
            mChannelsPerFrame: sourceFormat.channelCount,
            mBitsPerChannel: 0,
            mReserved: 0
        )
        guard let format = AVAudioFormat(streamDescription: &description),
              let converter = AVAudioConverter(from: sourceFormat, to: format)
        else {
            throw RecorderError.unsupportedFormat(sourceFormat.sampleRate, Double(sourceFormat.channelCount))
        }
        converter.bitRate = bitrate
        outputFormat = format
        self.converter = converter

        let part = url.appendingPathExtension("part")
        FileManager.default.createFile(atPath: part.path, contents: nil)
        guard let handle = try? FileHandle(forWritingTo: part) else {
            throw RecorderError.io("cannot open \(part.lastPathComponent)")
        }
        self.handle = handle
    }

    func write(_ buffer: AVAudioPCMBuffer) throws {
        // One AAC packet is 1024 frames; leave room for the encoder flushing
        // more than the current buffer's worth.
        let output = AVAudioCompressedBuffer(
            format: outputFormat,
            packetCapacity: AVAudioPacketCount(buffer.frameLength / 1024 + 2),
            maximumPacketSize: converter.maximumOutputPacketSize
        )

        var consumed = false
        var conversionError: NSError?
        converter.convert(to: output, error: &conversionError) { _, status in
            if consumed {
                status.pointee = .noDataNow
                return nil
            }
            consumed = true
            status.pointee = .haveData
            return buffer
        }

        if let conversionError {
            throw RecorderError.io(conversionError.localizedDescription)
        }
        guard output.packetCount > 0 else { return }

        try appendPackets(from: output)
    }

    func finish() throws -> WriterResult {
        drain()
        try? handle.synchronize()
        try? handle.close()

        let part = partURL
        try? FileManager.default.removeItem(at: url)
        try FileManager.default.moveItem(at: part, to: url)

        let digest = hasher.finalize().map { String(format: "%02x", $0) }.joined()
        return WriterResult(url: url, byteSize: bytesWritten, contentHash: digest)
    }

    func discard() {
        try? handle.close()
        try? FileManager.default.removeItem(at: partURL)
    }

    /// The encoder holds a tail of buffered frames; without this the last
    /// packet or two never reach the file.
    private func drain() {
        let output = AVAudioCompressedBuffer(
            format: outputFormat,
            packetCapacity: 8,
            maximumPacketSize: converter.maximumOutputPacketSize
        )

        var error: NSError?
        converter.convert(to: output, error: &error) { _, status in
            status.pointee = .endOfStream
            return nil
        }

        if error == nil, output.packetCount > 0 {
            try? appendPackets(from: output)
        }
    }

    private func appendPackets(from buffer: AVAudioCompressedBuffer) throws {
        let base = buffer.data.assumingMemoryBound(to: UInt8.self)
        var payload = Data()

        if let descriptions = buffer.packetDescriptions {
            for index in 0 ..< Int(buffer.packetCount) {
                let description = descriptions[index]
                let length = Int(description.mDataByteSize)
                payload.append(contentsOf: adtsHeader(payloadLength: length))
                payload.append(base + Int(description.mStartOffset), count: length)
            }
        } else {
            let length = Int(buffer.byteLength)
            payload.append(contentsOf: adtsHeader(payloadLength: length))
            payload.append(base, count: length)
        }

        do {
            try handle.write(contentsOf: payload)
        } catch {
            throw RecorderError.io(error.localizedDescription)
        }

        hasher.update(data: payload)
        bytesWritten += Int64(payload.count)

        // Flush to disk about once a second so a kill costs at most that.
        framesSinceSync += Int(buffer.packetCount)
        if framesSinceSync >= 43 {
            try? handle.synchronize()
            framesSinceSync = 0
        }
    }

    private func adtsHeader(payloadLength: Int) -> [UInt8] {
        let frameLength = payloadLength + 7
        return [
            0xFF,
            0xF1, // MPEG-4, no CRC
            UInt8((1 << 6) | (rateIndex << 2) | ((channelConfig >> 2) & 0x1)), // AAC-LC
            UInt8(((channelConfig & 0x3) << 6) | ((frameLength >> 11) & 0x3)),
            UInt8((frameLength >> 3) & 0xFF),
            UInt8(((frameLength & 0x7) << 5) | 0x1F),
            0xFC,
        ]
    }
}
