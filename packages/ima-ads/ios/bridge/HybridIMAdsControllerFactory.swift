import NitroModules

/**
 * HybridIMAdsControllerFactory — Factory for creating HybridIMAdsController instances.
 *
 * This factory is registered in nitro.json autolinking so that Nitro can
 * instantiate IMAdsController HybridObjects from JavaScript.
 */
class HybridIMAdsControllerFactory: HybridIMAdsControllerFactorySpec {
    var memorySize: Int { MemoryLayout<HybridIMAdsControllerFactory>.size }

    func createIMAdsController() throws -> (any HybridIMAdsControllerSpec) {
        let controller = HybridIMAdsController()
        HybridIMAdsController.current = controller

        // Subscribe to domain events early so the adapter receives
        // EVT_CURRENT_ITEM_CHANGED even before the VideoView mounts.
        // This eliminates the need for an explicit requestAd() call
        // from JS as a workaround for late VideoView attachment.
        controller.adapter.subscribeToDomainEvents()

        // Register the VideoView plugin so ads auto-attach when a VideoView mounts
        let plugin = IMAVideoViewPlugin(controller: controller)
        controller.videoViewPlugin = plugin
        AviationEngineRegistry.register(plugin)

        return controller
    }
}
