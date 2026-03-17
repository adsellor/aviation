import NitroModules

// TODO: Import GoogleCast when SDK is installed via CocoaPods
// import GoogleCast

/**
 * HybridCastControllerFactory — Factory for creating HybridCastController instances.
 *
 * This factory is registered in nitro.json autolinking so that Nitro can
 * instantiate CastController HybridObjects from JavaScript.
 *
 * NOTE: This is a stub implementation. Once the google-cast-sdk pod is
 * installed, replace the placeholder with actual GCKCastContext initialization.
 */
class HybridCastControllerFactory: HybridCastControllerFactorySpec {
    var memorySize: Int { MemoryLayout<HybridCastControllerFactory>.size }

    func createCastController(config: CastConfig) throws -> (any HybridCastControllerSpec) {
        // TODO: Initialize Google Cast SDK with the app ID
        // let options = GCKCastOptions(discoveryCriteria:
        //     GCKDiscoveryCriteria(applicationID: config.appId))
        // GCKCastContext.setSharedInstanceWith(options)

        #if DEBUG
            NSLog("[Aviation.Cast] Creating CastController with appId: \(config.appId)")
        #endif

        return HybridCastController()
    }
}
