package com.margelo.nitro.aviation.cast

import android.content.Context
import android.graphics.Color
import android.graphics.PorterDuff
import android.graphics.PorterDuffColorFilter
import android.util.Log
import android.view.View
import androidx.annotation.Keep
import androidx.mediarouter.app.MediaRouteButton
import com.facebook.proguard.annotations.DoNotStrip
import com.google.android.gms.cast.framework.CastButtonFactory
import com.margelo.nitro.aviation.ContextHolder
import com.margelo.nitro.views.RecyclableView

/**
 * HybridCastButton — Nitro HybridView wrapping MediaRouteButton for Google Cast device picker.
 *
 * Renders an Android MediaRouteButton wired to CastContext via CastButtonFactory.
 * Supports optional tintColor via PorterDuffColorFilter on the button's drawable.
 */
@DoNotStrip
@Keep
class HybridCastButton(context: Context? = null) : HybridCastButtonSpec(), RecyclableView {

    private val viewContext: Context = context
        ?: ContextHolder.appContext
        ?: throw IllegalStateException("ContextHolder not initialized")

    private val mediaRouteButton = MediaRouteButton(viewContext).also {
        CastButtonFactory.setUpMediaRouteButton(viewContext, it)
    }

    override val view: View get() = mediaRouteButton
    override val memorySize: Long get() = 64L

    override var tintColor: String = ""
        set(value) {
            field = value
            if (value.isNotEmpty()) {
                try {
                    val color = Color.parseColor(if (value.startsWith("#")) value else "#$value")
                    mediaRouteButton.post {
                        mediaRouteButton.drawable?.colorFilter = PorterDuffColorFilter(color, PorterDuff.Mode.SRC_IN)
                    }
                } catch (e: IllegalArgumentException) {
                    Log.w("AV.Cast", "Invalid tint color: $value")
                }
            }
        }

    override var alwaysVisible: Boolean = true
        set(value) {
            field = value
            mediaRouteButton.post {
                if (value) {
                    // Override MediaRouteButton's default hide-when-no-routes behavior.
                    // Visibility is forced to VISIBLE so developers and users always see
                    // the Cast icon. Tapping while no devices are available shows the
                    // system "no devices found" dialog.
                    mediaRouteButton.visibility = android.view.View.VISIBLE
                }
                // When alwaysVisible = false, MediaRouteButton manages its own visibility.
            }
        }

    override fun prepareForRecycle() {
        tintColor = ""
        alwaysVisible = true
        mediaRouteButton.post {
            // Drop any tint filter the previous instance applied and restore
            // default visibility so the recycled button is a clean slate.
            mediaRouteButton.drawable?.colorFilter = null
            mediaRouteButton.visibility = View.VISIBLE
        }
    }
}
