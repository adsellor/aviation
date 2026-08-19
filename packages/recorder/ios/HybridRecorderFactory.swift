import AVFoundation
import Foundation
import NitroModules

final class HybridRecorderFactory: HybridRecorderFactorySpec {
    func create() throws -> any HybridRecorderSpec {
        HybridRecorder()
    }

    var documentsDirectory: String {
        NSSearchPathForDirectoriesInDomains(.documentDirectory, .userDomainMask, true).first ?? NSTemporaryDirectory()
    }

    func pendingRecordings(directory: String) throws -> Promise<[Recording]> {
        Promise.async {
            let root = URL(fileURLWithPath: directory)
            let manager = FileManager.default

            let entries = (try? manager.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
            let journals = entries.filter { $0.pathExtension == "journal" }

            return journals.compactMap { Self.recover(journalAt: $0) }
        }
    }

    /// Promotes an interrupted `.part` file to a finished recording. The
    /// container defaults are truncation-tolerant, so the bytes already on
    /// disk are playable as-is.
    private static func recover(journalAt url: URL) -> Recording? {
        guard let journal = RecordingJournal.load(from: url) else {
            try? FileManager.default.removeItem(at: url)
            return nil
        }

        let destination = URL(fileURLWithPath: journal.destination)
        let part = destination.appendingPathExtension("part")
        let manager = FileManager.default

        if manager.fileExists(atPath: part.path) {
            try? manager.removeItem(at: destination)
            try? manager.moveItem(at: part, to: destination)
        }

        guard manager.fileExists(atPath: destination.path) else {
            try? manager.removeItem(at: url)
            return nil
        }

        let attributes = try? manager.attributesOfItem(atPath: destination.path)
        let size = (attributes?[.size] as? NSNumber)?.int64Value ?? 0
        let hash = (try? hexDigest(ofFileAt: destination)) ?? ""
        try? manager.removeItem(at: url)

        return Recording(
            id: journal.id,
            uri: destination.absoluteString,
            durationSeconds: journal.sampleRate > 0 ? journal.frameCount / journal.sampleRate : 0,
            sampleRate: journal.sampleRate,
            channels: journal.channels,
            byteSize: Double(size),
            createdAtEpochMs: journal.createdAtEpochMs,
            contentHash: hash,
            peaks: ArrayBuffer.allocate(size: 0),
            gaps: [],
            overruns: 0,
            endedReason: .recovered
        )
    }
}
