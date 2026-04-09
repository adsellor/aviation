import Foundation
import NitroModules

/**
 * Factory for creating HybridPlaybackEngine instances.
 * Autolinked — default-constructible (required by Nitrogen).
 *
 * Enforces a single-engine-at-a-time architecture. Only one
 * HybridPlaybackEngine may exist at any time. Subsequent calls to
 * `create()` return the existing instance. If the existing engine
 * has been released/deallocated, a new one is created.
 */
class HybridPlaybackEngineFactory: HybridPlaybackEngineFactorySpec {
    var memorySize: Int {
        MemoryLayout<HybridPlaybackEngineFactory>.size
    }

    /// Weak reference to the singleton engine.
    private weak var instance: HybridPlaybackEngine?

    func create() throws -> any HybridPlaybackEngineSpec {
        if let existing = instance {
            #if DEBUG
                NSLog("[Aviation] PlaybackEngineFactory.create() — returning existing singleton engine")
            #endif
            return existing
        }
        let engine = HybridPlaybackEngine()
        instance = engine
        HybridPlaybackEngine.current = engine

        // Define CallbackBox at method level so both subscribe and unsubscribe blocks can reference it.
        // Box wraps the Swift closure so it can be passed through C's void* user_data.
        class CallbackBox {
            let callback: (Int32, Int32) -> Void
            init(_ callback: @escaping (Int32, Int32) -> Void) { self.callback = callback }
        }

        // Populate the ObjC registry for cross-package access (e.g., IMA ads plugin).
        // The registry uses pure ObjC types so plugin packages can import it
        // without needing to import the Aviation C++ module.
        // Note: AviationEngineRegistry.avPlayer is set when a decoder is
        // registered via activateDefaultDecoder() / registerDecoder(), not here.
        AviationEngineRegistry.contentPauseBlock = { [weak engine] in
            engine?.contentPauseRequested()
        }
        AviationEngineRegistry.contentResumeBlock = { [weak engine] in
            engine?.contentResumeRequested()
        }
        AviationEngineRegistry.setAdModeBlock = { [weak engine] title, durationSeconds in
            engine?.setNowPlayingAdMode(title: title, durationSeconds: durationSeconds)
        }
        AviationEngineRegistry.clearAdModeBlock = { [weak engine] in
            engine?.clearNowPlayingAdMode()
        }

        // Domain event subscription for cross-module access (IMA package)
        AviationEngineRegistry.domainEventSubscribeBlock = { [weak engine] callback in
            guard let engine, let bus = engine.eventBus else { return 0 }

            // Create a retained reference to the callback block so it survives
            // the C function pointer boundary. Store in a Box to pass through void*.
            let box = CallbackBox(callback)
            let boxPtr = Unmanaged.passRetained(box).toOpaque()

            let subscriptionId = aviation_event_bus_subscribe_domain(bus, { event, userData in
                guard let event, let userData else { return }
                let type = event.pointee.type
                let queueIndex = event.pointee.queueIndex
                let box = Unmanaged<CallbackBox>.fromOpaque(userData).takeUnretainedValue()
                DispatchQueue.main.async {
                    box.callback(type, queueIndex)
                }
            }, boxPtr)

            return subscriptionId
        }

        AviationEngineRegistry.domainEventUnsubscribeBlock = { [weak engine] subscriptionId in
            guard let engine, let bus = engine.eventBus else { return }
            let userData = aviation_event_bus_unsubscribe_domain(bus, subscriptionId)
            if let userData {
                Unmanaged<CallbackBox>.fromOpaque(userData).release()
            }
        }

        AviationEngineRegistry.emitAdDomainEventBlock = { [weak engine] type, breakIndex, breakTimeMs, totalAdsInBreak, adId, title, durationMs, currentMs, adIndexInBreak, adTotalAdsInBreak, isSkippable, skipOffsetMs, errorMessage in
            engine?.emitAdDomainEvent(
                type: type, breakIndex: breakIndex, breakTimeMs: breakTimeMs, totalAdsInBreak: totalAdsInBreak,
                adId: adId, title: title, durationMs: durationMs, currentMs: currentMs,
                adIndexInBreak: adIndexInBreak, adTotalAdsInBreak: adTotalAdsInBreak,
                isSkippable: isSkippable, skipOffsetMs: skipOffsetMs, errorMessage: errorMessage
            )
        }

        // State change subscription for cross-module access.
        // IMA uses this to hook into 'ready' state without needing to import
        // HybridPlaybackEngine (which is internal to the Aviation Swift module).
        // The state integer maps to PlaybackState: 0=idle, 2=ready, 3=playing, etc.
        AviationEngineRegistry.stateChangeSubscribeBlock = { [weak engine] callback in
            guard let engine else { return nil }
            let unsub = try? engine.onStateChange { state in
                callback(state.rawValue)
            }
            return unsub
        }

        #if DEBUG
            NSLog("[Aviation] PlaybackEngineFactory.create() — created new singleton engine")
        #endif
        return engine
    }
}
