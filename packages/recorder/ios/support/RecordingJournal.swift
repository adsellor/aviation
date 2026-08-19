import Foundation

/// Sidecar written alongside the audio so a killed process leaves something
/// recoverable. Removed on clean finalize; anything left behind is an
/// interrupted session.
struct RecordingJournal: Codable {
    let id: String
    let destination: String
    let container: String
    let sampleRate: Double
    let channels: Double
    let createdAtEpochMs: Double
    var frameCount: Double

    static func url(forDestination destination: URL) -> URL {
        destination.appendingPathExtension("journal")
    }

    var url: URL { Self.url(forDestination: URL(fileURLWithPath: destination)) }

    func save() {
        guard let data = try? JSONEncoder().encode(self) else { return }
        try? data.write(to: url, options: .atomic)
    }

    func remove() {
        try? FileManager.default.removeItem(at: url)
    }

    static func load(from url: URL) -> RecordingJournal? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(RecordingJournal.self, from: data)
    }
}
