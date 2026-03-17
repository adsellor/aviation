package com.margelo.nitro.aviation.player

import android.util.Log
import androidx.annotation.Keep
import com.margelo.nitro.aviation.BuildConfig
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.aviation.AudioSessionConfig
import com.margelo.nitro.aviation.ContextHolder
import com.margelo.nitro.aviation.HybridAudioSessionFactorySpec
import com.margelo.nitro.aviation.HybridAudioSessionSpec
import java.lang.ref.WeakReference

private const val TAG = "Aviation.AudioSessionFactory"

/**
 * Factory for creating HybridAudioSession instances.
 * Autolinked — default-constructible (required by Nitrogen).
 *
 * Enforces a single audio session. Only one HybridAudioSession instance may
 * exist at any time. `create()` and `createDefault()` return the existing
 * instance (re-configuring it if a new config is provided). If the existing
 * session has been GC'd, a new one is created.
 */
@DoNotStrip
@Keep
class HybridAudioSessionFactory : HybridAudioSessionFactorySpec() {
    override val memorySize: Long get() = 64L

    /** Weak reference to the singleton session. */
    private var instance: WeakReference<HybridAudioSession>? = null

    private fun getContext() = ContextHolder.appContext
        ?: throw IllegalStateException("Aviation: Application context not available.")

    override fun create(config: AudioSessionConfig): HybridAudioSessionSpec {
        instance?.get()?.let { existing ->
            if (BuildConfig.DEBUG) Log.d(TAG, "create() — re-configuring existing singleton session")
            existing.configure(config)
            return existing
        }

        val session = HybridAudioSession(getContext())
        session.configure(config)
        instance = WeakReference(session)
        if (BuildConfig.DEBUG) Log.d(TAG, "create() — created new singleton session")
        return session
    }

    override fun createDefault(): HybridAudioSessionSpec {
        instance?.get()?.let { existing ->
            if (BuildConfig.DEBUG) Log.d(TAG, "createDefault() — returning existing singleton session")
            return existing
        }

        val session = HybridAudioSession(getContext())
        instance = WeakReference(session)
        if (BuildConfig.DEBUG) Log.d(TAG, "createDefault() — created new singleton session")
        return session
    }
}
