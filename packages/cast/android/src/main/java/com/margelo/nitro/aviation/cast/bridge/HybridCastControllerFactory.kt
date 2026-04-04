package com.margelo.nitro.aviation.cast.bridge

import android.util.Log
import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.google.android.gms.cast.framework.CastContext
import com.margelo.nitro.aviation.cast.CastConfig
import com.margelo.nitro.aviation.cast.HybridCastControllerFactorySpec
import com.margelo.nitro.aviation.cast.HybridCastControllerSpec
import com.margelo.nitro.aviation.ContextHolder
import java.util.concurrent.Executors

/**
 * HybridCastControllerFactory — Factory for creating HybridCastController instances.
 *
 * Holds a strong reference to the active controller (_activeController) to prevent
 * GC deallocation of the SessionManagerListener — mirrors the iOS pattern where
 * HybridCastControllerFactory holds a strong reference via _activeController.
 *
 * CastContext is initialized via the Task-based API with applicationContext.
 * Never use the deprecated single-argument getSharedInstance(activity).
 */
@DoNotStrip
@Keep
class HybridCastControllerFactory : HybridCastControllerFactorySpec() {
    override val memorySize: Long = 64L

    // Strong reference prevents GC deallocation of SessionManagerListener
    private var _activeController: HybridCastController? = null

    private var _castContext: CastContext? = null

    private fun ensureCastContext() {
        if (_castContext != null) return
        val context = ContextHolder.appContext ?: run {
            Log.e(TAG, "[Aviation.Cast] ERROR: ContextHolder not initialized")
            return
        }
        CastContext.getSharedInstance(context, Executors.newSingleThreadExecutor())
            .addOnSuccessListener { castContext ->
                _castContext = castContext
                Log.d(TAG, "[Aviation.Cast] CastContext initialized successfully")
            }
            .addOnFailureListener { e ->
                Log.e(TAG, "[Aviation.Cast] CastContext initialization failed: ${e.message}")
            }
    }

    override fun createCastController(config: CastConfig): HybridCastControllerSpec {
        ensureCastContext()
        val controller = HybridCastController()
        _activeController = controller
        return controller
    }

    companion object {
        private const val TAG = "AV.Cast"
    }
}
