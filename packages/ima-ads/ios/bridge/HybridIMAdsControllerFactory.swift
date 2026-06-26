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

        // Register the VideoView plugin so ads auto-attach when a VideoView mounts
        let plugin = IMAVideoViewPlugin(controller: controller)
        controller.videoViewPlugin = plugin
        AviationEngineRegistry.register(plugin)

        return controller
    }
}
