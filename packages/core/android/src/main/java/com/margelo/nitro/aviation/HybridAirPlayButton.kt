package com.margelo.nitro.aviation

import android.content.Context
import android.view.View
import android.widget.FrameLayout
import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.views.RecyclableView

/**
 * HybridAirPlayButton — Android stub for AirPlay route picker.
 *
 * AirPlay is iOS-only. This renders an empty FrameLayout so the
 * component can be used cross-platform without platform checks.
 */
@DoNotStrip
@Keep
class HybridAirPlayButton(context: Context? = null) : HybridAirPlayButtonSpec(), RecyclableView {
    private val container = FrameLayout(
        context ?: ContextHolder.appContext
            ?: throw IllegalStateException("ContextHolder not initialized")
    )

    override val view: View get() = container
    override val memorySize: Long get() = 64L

    // AirPlay is iOS-only. These are no-op stubs.
    override var tintColor: String = ""
    override var activeTintColor: String = ""

    override fun prepareForRecycle() {
        tintColor = ""
        activeTintColor = ""
    }
}
