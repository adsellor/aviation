import AVFoundation
import NitroModules

// Imperative preload, preload/buffer/cache config, cache management, audio session.
// Split out of HybridPlaybackEngine.swift; shared state and helpers
// remain on the main type.
extension HybridPlaybackEngine {
    // MARK: - Imperative Preload

    func preload(items: [any HybridMediaItemSpec]) throws {
        preloadAdapter?.preloadItems(items)
    }

    // MARK: - Preload Configuration

    func setPreloadConfig(config: PreloadConfig) throws {
        if let count = config.itemCount {
            let clamped = max(1, min(5, Int(count)))
            preloadAdapter?.itemCount = clamped
        }
        if let ttl = config.ttlSeconds {
            preloadAdapter?.ttlSeconds = TimeInterval(max(30, ttl))
        }
    }

    // MARK: - Buffer Configuration

    func setBufferConfig(config: BufferConfig) throws {
        // maxBufferMs applies to iOS (preferredForwardBufferDuration)
        if let maxMs = config.maxBufferMs {
            decoder?.maxBufferDuration = maxMs / 1000.0
        }
        // minBufferMs and playBufferMs are Android-only, no-op on iOS
    }

    // MARK: - Cache Max Size

    func setCacheMaxSize(sizeBytes: Double) throws {
        cacheAdapter.setMaxSizeBytes(Int64(sizeBytes))
    }

    // MARK: - Preload Enable/Disable

    func setPreloadEnabled(enabled: Bool) throws {
        preloadAdapter?.enabled = enabled
    }

    // MARK: - Cache Management

    func clearCache() throws -> Promise<Void> {
        let promise = Promise<Void>()
        DispatchQueue.global(qos: .utility).async { [weak self] in
            self?.cacheAdapter.clearCache()
            // Evict preloaded items — they may hold cache-aware assets
            // referencing files that were just deleted.
            self?.preloadAdapter?.clearWarmPool()
            DispatchQueue.main.async { [weak self] in
                self?.safeResolve(promise)
            }
        }
        return promise
    }

    func getCacheSize() throws -> Double {
        Double(cacheAdapter.getCacheSizeBytes())
    }

    func isCached(uri: String) throws -> Bool {
        cacheAdapter.isCached(uri: uri)
    }

    func setCacheEnabled(enabled: Bool) throws {
        cacheAdapter.setCacheEnabled(enabled)
    }

    // MARK: - Audio Session

    func setAudioSession(session: any HybridAudioSessionSpec) throws {
        guard let audioSession = session as? HybridAudioSession else { return }
        boundAudioSession = audioSession
        // The engine is the interruption sensor's canonical consumer. It
        // forwards into the C coordinator, so the default pause/resume path
        // works headlessly and flows through the same state machine — with
        // command guards and output takeover applying to the resulting
        // transitions like any other transport change.
        try audioSession.onInterruption(callback: { [weak self] began, shouldResume in
            self?.forwardInterruption(began: began, shouldResume: shouldResume)
        })
        // Unplug-to-pause rides the session's structured route events. The
        // session fans out, so JS route wiring listens independently.
        try audioSession.onRouteChange(callback: { [weak self] event in
            guard let self else { return }
            guard becomingNoisyPause,
                  !interruptionPolicyIgnoresTransport,
                  event.reason == .olddeviceunavailable,
                  event.removedOutput?.portType == .headphones,
                  let coord = coordinator
            else { return }
            aviation_coordinator_pause(coord)
        })
    }

    /// Interruption events land on the main queue (NotificationCenter) and the
    /// coordinator is pthread-locked internally, so a direct call is safe.
    func forwardInterruption(began: Bool, shouldResume: Bool) {
        guard let coord = coordinator else { return }
        aviation_coordinator_on_interruption(coord, began, shouldResume)
    }

    func setInterruptionMode(mode: AviationInterruptionMode) throws {
        interruptionPolicyIgnoresTransport = mode == .ignore
        guard let coord = coordinator else { return }
        let policy: AviationInterruptionPolicy = switch mode {
        case .resume: AVIATION_INTERRUPTION_RESUME
        case .pause: AVIATION_INTERRUPTION_PAUSE
        case .ignore: AVIATION_INTERRUPTION_IGNORE
        }
        aviation_coordinator_set_interruption_mode(coord, policy)
    }

    func setBecomingNoisyBehavior(behavior: BecomingNoisyBehavior) throws {
        becomingNoisyPause = behavior == .pause
    }
}
