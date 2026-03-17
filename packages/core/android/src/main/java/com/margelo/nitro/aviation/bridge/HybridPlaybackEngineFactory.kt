package com.margelo.nitro.aviation.bridge

import android.util.Log
import androidx.annotation.Keep
import com.margelo.nitro.aviation.BuildConfig
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.aviation.HybridPlaybackEngineFactorySpec
import com.margelo.nitro.aviation.HybridPlaybackEngineSpec
import java.lang.ref.WeakReference

private const val TAG = "Aviation.EngineFactory"

/**
 * Factory for creating HybridPlaybackEngine instances.
 * Autolinked — default-constructible (required by Nitrogen).
 *
 * Enforces a single-engine-at-a-time architecture. Only one
 * HybridPlaybackEngine may exist at any time. Subsequent calls to
 * `create()` return the existing instance. If the existing engine
 * has been released/GC'd, a new one is created.
 */
@DoNotStrip
@Keep
class HybridPlaybackEngineFactory : HybridPlaybackEngineFactorySpec() {
    override val memorySize: Long get() = 64L

    /** Weak reference to the singleton engine. */
    private var instance: WeakReference<HybridPlaybackEngine>? = null

    override fun create(): HybridPlaybackEngineSpec {
        instance?.get()?.let { existing ->
            if (BuildConfig.DEBUG) Log.d(TAG, "create() — returning existing singleton engine")
            return existing
        }

        val engine = HybridPlaybackEngine()
        instance = WeakReference(engine)
        HybridPlaybackEngine.current = engine
        if (BuildConfig.DEBUG) Log.d(TAG, "create() — created new singleton engine")
        return engine
    }
}
