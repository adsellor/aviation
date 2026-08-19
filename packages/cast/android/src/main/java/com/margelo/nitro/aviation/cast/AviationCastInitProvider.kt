package com.margelo.nitro.aviation.cast

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri

/**
 * Loads libAviationCast.so at app start.
 *
 * Nitro registers this package's HybridObjects from JNI_OnLoad, so the library
 * has to be loaded before JS calls createHybridObject — there is no lazy path,
 * because the lookup that would trigger it is the thing needing registration.
 */
class AviationCastInitProvider : ContentProvider() {
    override fun onCreate(): Boolean {
        AviationCastOnLoad.initializeNative()
        return true
    }

    override fun query(
        uri: Uri, proj: Array<String>?, sel: String?, args: Array<String>?, sort: String?
    ): Cursor? = null

    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, sel: String?, args: Array<String>?): Int = 0
    override fun update(
        uri: Uri, values: ContentValues?, sel: String?, args: Array<String>?
    ): Int = 0
}
