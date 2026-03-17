package com.margelo.nitro.aviation.cast.bridge

import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip

// TODO: Import Cast SDK when available
// import com.google.android.gms.cast.framework.CastContext
// import com.google.android.gms.cast.framework.CastOptions

/**
 * HybridCastControllerFactory — Factory for creating HybridCastController instances.
 *
 * NOTE: This is a stub implementation. Once play-services-cast-framework
 * is available, replace with actual CastContext initialization.
 */
@DoNotStrip
@Keep
class HybridCastControllerFactory : HybridCastControllerFactorySpec() {
    override val memorySize: Long = 64L

    override fun createCastController(config: CastConfig): HybridCastControllerSpec {
        // TODO: Initialize Cast SDK with the app ID
        // val castOptions = CastOptions.Builder()
        //     .setReceiverApplicationId(config.appId)
        //     .build()
        // CastContext.getSharedInstance(ContextHolder.appContext!!, castOptions)

        return HybridCastController()
    }
}
