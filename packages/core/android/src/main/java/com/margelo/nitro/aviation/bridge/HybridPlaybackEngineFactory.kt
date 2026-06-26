package com.margelo.nitro.aviation.bridge

import android.util.Log
import androidx.annotation.Keep
import com.margelo.nitro.aviation.BuildConfig
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.aviation.HybridPlaybackEngineFactorySpec
import com.margelo.nitro.aviation.HybridPlaybackEngineSpec

private const val TAG = "Aviation.EngineFactory"

/**
 * Factory for creating HybridPlaybackEngine instances.
 * Autolinked — default-constructible (required by Nitrogen).
 */
@DoNotStrip
@Keep
class HybridPlaybackEngineFactory : HybridPlaybackEngineFactorySpec() {
    override val memorySize: Long get() = 64L

    override fun create(): HybridPlaybackEngineSpec {
        val engine = HybridPlaybackEngine()
        if (BuildConfig.DEBUG) Log.d(TAG, "create() — created new engine")
        return engine
    }
}
