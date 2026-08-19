package com.margelo.nitro.aviation.cast

import android.content.Context
import com.google.android.gms.cast.framework.CastOptions
import com.google.android.gms.cast.framework.OptionsProvider
import com.google.android.gms.cast.framework.SessionProvider

/**
 * The Cast SDK requires the host app to name an OptionsProvider in its
 * manifest, and constructs it before JS runs — so the receiver id cannot come
 * from CastPlugin's config. Defaulting to the Styled Media Receiver keeps the
 * package working out of the box.
 *
 * Apps with their own receiver override the manifest entry:
 *
 * ```xml
 * <meta-data
 *   android:name="com.google.android.gms.cast.framework.OPTIONS_PROVIDER_CLASS_NAME"
 *   android:value="com.example.MyOptionsProvider"
 *   tools:replace="android:value" />
 * ```
 */
class AviationCastOptionsProvider : OptionsProvider {
    override fun getCastOptions(context: Context): CastOptions =
        CastOptions.Builder()
            .setReceiverApplicationId(DEFAULT_RECEIVER_APP_ID)
            .build()

    override fun getAdditionalSessionProviders(context: Context): MutableList<SessionProvider>? =
        null

    private companion object {
        /** Google's Default Media Receiver. */
        const val DEFAULT_RECEIVER_APP_ID = "CC1AD845"
    }
}
