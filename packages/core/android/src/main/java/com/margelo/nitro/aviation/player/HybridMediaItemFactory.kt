package com.margelo.nitro.aviation.player

import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.aviation.HybridMediaItemFactorySpec
import com.margelo.nitro.aviation.HybridMediaItemSpec
import com.margelo.nitro.aviation.MediaItemConfig

@DoNotStrip
@Keep
class HybridMediaItemFactory : HybridMediaItemFactorySpec() {
    override val memorySize: Long get() = 64L

    override fun create(config: MediaItemConfig): HybridMediaItemSpec {
        return HybridMediaItem(config)
    }

    override fun fromUri(uri: String): HybridMediaItemSpec {
        return HybridMediaItem(uri)
    }
}
