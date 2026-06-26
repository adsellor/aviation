import GoogleCast
import NitroModules

/**
 * HybridCastControllerFactory — Factory for creating HybridCastController instances.
 *
 * This factory is registered in nitro.json autolinking so that Nitro can
 * instantiate CastController HybridObjects from JavaScript.
 *
 * IMPORTANT: The factory holds a strong reference to the active controller via
 * `_activeController`. This prevents silent GC deallocation of the
 * GCKSessionManagerListener — a critical architectural requirement.
 *
 * GCKCastContext.setSharedInstanceWith() must be called in the host app's
 * AppDelegate before calling createCastController. See documentation.
 */
class HybridCastControllerFactory: HybridCastControllerFactorySpec {
    var memorySize: Int { MemoryLayout<HybridCastControllerFactory>.size }

    /// Strong reference to the active controller prevents GC deallocation of the
    /// GCKSessionManagerListener registered on the controller.
    private var _activeController: HybridCastController?

    func createCastController(config: CastConfig) throws -> (any HybridCastControllerSpec) {
        try? _activeController?.release()

        guard GCKCastContext.isSharedInstanceInitialized() else {
            NSLog("[Aviation.Cast] ERROR: GCKCastContext not initialized. Call GCKCastContext.setSharedInstanceWith() in AppDelegate before using Cast.")
            let controller = HybridCastController()
            _activeController = controller
            return controller
        }

        #if DEBUG
            NSLog("[Aviation.Cast] Creating CastController with appId: \(config.appId)")
        #endif

        let controller = HybridCastController()
        _activeController = controller
        return controller
    }
}
