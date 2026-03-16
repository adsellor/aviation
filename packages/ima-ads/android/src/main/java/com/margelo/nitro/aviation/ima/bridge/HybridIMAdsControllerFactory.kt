package com.margelo.nitro.aviation.ima.bridge

import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.aviation.AviationVideoViewPluginRegistry
import com.margelo.nitro.aviation.ContextHolder
import com.margelo.nitro.aviation.ima.HybridIMAdsControllerFactorySpec
import com.margelo.nitro.aviation.ima.HybridIMAdsControllerSpec
import com.margelo.nitro.aviation.ima.adapters.IMAVideoViewPlugin

/**
 * HybridIMAdsControllerFactory — Factory for creating HybridIMAdsController instances.
 *
 * This factory is registered in nitro.json autolinking so that Nitro can
 * instantiate IMAdsController HybridObjects from JavaScript.
 */
@DoNotStrip
@Keep
class HybridIMAdsControllerFactory : HybridIMAdsControllerFactorySpec() {

    override val memorySize: Long get() = 64L

    override fun createIMAdsController(): HybridIMAdsControllerSpec {
        val context = ContextHolder.appContext
            ?: throw IllegalStateException("ContextHolder.appContext is null")
        val controller = HybridIMAdsController(context)
        HybridIMAdsController.current = controller

        // Register the VideoView plugin so ads auto-attach when a VideoView mounts
        val plugin = IMAVideoViewPlugin(controller)
        controller.videoViewPlugin = plugin
        AviationVideoViewPluginRegistry.register(plugin)

        return controller
    }
}
