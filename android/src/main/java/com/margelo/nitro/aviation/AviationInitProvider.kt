package com.margelo.nitro.aviation

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri

/**
 * A no-op ContentProvider whose sole purpose is to auto-initialize
 * [ContextHolder] with the application context on app startup.
 *
 * ContentProviders are instantiated before Application.onCreate(),
 * guaranteeing the context is available before any Nitro Hybrid
 * factories run.
 *
 * This is the same pattern used by AndroidX Startup, Firebase, etc.
 */
class AviationInitProvider : ContentProvider() {
    override fun onCreate(): Boolean {
        val ctx = context ?: return false
        ContextHolder.init(ctx)
        return true
    }

    override fun query(uri: Uri, proj: Array<String>?, sel: String?, args: Array<String>?, sort: String?): Cursor? = null
    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, sel: String?, args: Array<String>?): Int = 0
    override fun update(uri: Uri, values: ContentValues?, sel: String?, args: Array<String>?): Int = 0
}
