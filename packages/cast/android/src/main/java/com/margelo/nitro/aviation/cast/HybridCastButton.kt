package com.margelo.nitro.aviation.cast

import android.content.Context
import android.view.View
import android.widget.FrameLayout
import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.aviation.ContextHolder

// TODO: Import Cast SDK when available
// import com.google.android.gms.cast.framework.CastButtonFactory
// import androidx.mediarouter.app.MediaRouteButton

/**
 * HybridCastButton — Nitro HybridView for the Google Cast device picker button.
 *
 * On Android, this will wrap MediaRouteButton from the Cast SDK.
 * Currently a stub using an empty FrameLayout until the SDK is installed.
 *
 * NOTE: Replace the FrameLayout with MediaRouteButton + CastButtonFactory.setUpMediaRouteButton()
 * when play-services-cast-framework is available.
 */
@DoNotStrip
@Keep
class HybridCastButton(context: Context? = null) : HybridCastButtonSpec() {

    private val viewContext: Context = context
        ?: ContextHolder.appContext
        ?: throw IllegalStateException("ContextHolder not initialized")

    // TODO: Replace with MediaRouteButton
    // private val mediaRouteButton = MediaRouteButton(viewContext).apply {
    //     CastButtonFactory.setUpMediaRouteButton(viewContext, this)
    // }
    private val placeholder = FrameLayout(viewContext)

    override val view: View get() = placeholder
    override val memorySize: Long get() = 64L

    override var tintColor: String = ""
        set(value) {
            field = value
            // TODO: Apply tint to MediaRouteButton via drawable color filter
        }
}
