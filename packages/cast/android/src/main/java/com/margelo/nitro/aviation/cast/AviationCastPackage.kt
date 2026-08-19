package com.margelo.nitro.aviation.cast

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.facebook.react.uimanager.ViewManager
import com.margelo.nitro.aviation.cast.views.HybridCastButtonManager

/**
 * Registers this package's native views with React Native.
 *
 * Nitro generates the view manager, but nothing registers it — a HybridObject
 * autolink entry only covers the object, not the ViewManagerRegistry. Without
 * this, CastButton fails at render with "Can't find ViewManager 'CastButton'".
 * Mirrors AviationPackage in core, which registers VideoView the same way.
 */
class AviationCastPackage : BaseReactPackage() {
    override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? = null

    override fun getReactModuleInfoProvider(): ReactModuleInfoProvider =
        ReactModuleInfoProvider { HashMap() }

    override fun createViewManagers(
        reactContext: ReactApplicationContext
    ): List<ViewManager<*, *>> = listOf(HybridCastButtonManager())
}
