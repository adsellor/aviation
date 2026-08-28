import Foundation

/// Fixed-capacity history of the most recently captured frames, sized once at
/// start. The capture tap writes; `readFrames` on the JS thread reads.
///
/// Guarded by an unfair lock rather than lock-free indices: the AVAudioEngine
/// tap is a dispatched callback rather than a render callback, contention is
/// rare, and the critical section is a bounded memcpy.
final class FrameRing {
    private let capacity: Int
    private let storage: UnsafeMutablePointer<Float>
    private var writeIndex = 0
    private var written = 0
    private var hasReader = false
    private var lock = os_unfair_lock()

    private(set) var overruns = 0

    init(capacity: Int) {
        self.capacity = max(capacity, 1)
        storage = .allocate(capacity: self.capacity)
        storage.initialize(repeating: 0, count: self.capacity)
    }

    deinit {
        storage.deinitialize(count: capacity)
        storage.deallocate()
    }

    func write(_ source: UnsafePointer<Float>, count: Int) {
        guard count > 0 else { return }

        os_unfair_lock_lock(&lock)
        defer { os_unfair_lock_unlock(&lock) }

        // Only the newest `capacity` frames can survive.
        let dropped = max(0, count - capacity)
        let overwritten = max(0, written + min(count, capacity) - capacity)
        if hasReader, dropped > 0 || overwritten > 0 { overruns += 1 }

        let offset = dropped
        var remaining = count - dropped
        var readCursor = offset

        while remaining > 0 {
            let room = capacity - writeIndex
            let chunk = min(room, remaining)
            (storage + writeIndex).update(from: source + readCursor, count: chunk)
            writeIndex = (writeIndex + chunk) % capacity
            readCursor += chunk
            remaining -= chunk
        }

        written = min(written + count - dropped, capacity)
    }

    /// Copies the newest frames into `destination`, newest-last. Returns the
    /// frame count written.
    func read(into destination: UnsafeMutablePointer<Float>, capacity destinationCapacity: Int) -> Int {
        guard destinationCapacity > 0 else { return 0 }

        os_unfair_lock_lock(&lock)
        defer { os_unfair_lock_unlock(&lock) }

        hasReader = true
        let count = min(written, destinationCapacity)
        guard count > 0 else { return 0 }

        var start = writeIndex - count
        if start < 0 { start += capacity }

        let firstChunk = min(count, capacity - start)
        destination.update(from: storage + start, count: firstChunk)
        if firstChunk < count {
            (destination + firstChunk).update(from: storage, count: count - firstChunk)
        }

        written -= count
        return count
    }
}
