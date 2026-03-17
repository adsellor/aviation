package com.margelo.nitro.aviation

import android.annotation.SuppressLint
import android.content.Context

/**
 * Holds a reference to the application context so that Hybrid factories
 * can access it without requiring an Activity reference.
 *
 * Initialized from [AviationPackage] when the React Native module loads.
 */
@SuppressLint("StaticFieldLeak")
object ContextHolder {
    var appContext: Context? = null
        private set

    fun init(context: Context) {
        appContext = context.applicationContext
    }
}
