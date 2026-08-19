import Foundation

/// Serializes access to a single stored property.
///
/// Swift has no `@Volatile`, and the recorder has a handful of fields that the
/// AVAudioEngine tap thread and the lifecycle queue both touch — the state, the
/// finalize flag, and the frame counters. Android marks the same set `@Volatile`
/// (see HybridRecorder.kt); this is the iOS half of that discipline, so the
/// documented "the capture thread may request a finalize but never performs one"
/// invariant holds by construction rather than by ARM64 load/store ordering.
///
/// An unfair lock rather than atomics, matching `FrameRing`: the critical
/// section is a single load or store and the tap is a dispatched callback
/// rather than a realtime render callback.
@propertyWrapper
final class Guarded<Value> {
    private var value: Value
    private var lock = os_unfair_lock()

    init(wrappedValue: Value) {
        value = wrappedValue
    }

    var wrappedValue: Value {
        get {
            os_unfair_lock_lock(&lock)
            defer { os_unfair_lock_unlock(&lock) }
            return value
        }
        set {
            os_unfair_lock_lock(&lock)
            defer { os_unfair_lock_unlock(&lock) }
            value = newValue
        }
    }
}
