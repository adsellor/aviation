package com.margelo.nitro.aviation.adapters

import android.content.Context
import android.util.Log
import androidx.annotation.OptIn
import com.margelo.nitro.aviation.BuildConfig
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.database.StandaloneDatabaseProvider
import com.margelo.nitro.aviation.pipeline.CommandInterceptor
import com.margelo.nitro.aviation.pipeline.LoadContext
import okhttp3.OkHttpClient
import java.io.File

private const val TAG = "Aviation.Cache"

/**
 * CacheAdapter — Transparent disk caching for media using Media3 SimpleCache.
 *
 * The SimpleCache instance is a companion-object singleton that survives
 * individual engine lifecycle and React Native hot reloads. Two SimpleCache
 * instances pointing at the same directory will crash, so the singleton
 * pattern is critical.
 *
 * This adapter creates a CacheDataSource.Factory that wraps an upstream
 * DataSource.Factory (typically OkHttpDataSource.Factory). The cache
 * intercepts reads: on cache hit it serves from disk, on miss it fetches
 * from upstream and writes to disk for next time.
 *
 * Architecture:
 *   CacheAdapter is a CommandInterceptor in the pipeline chain.
 *   During intercept(), it checks the disk cache, emits CACHE_HIT/MISS
 *   events through the C event bus, and sets ctx.dataSourceFactory for
 *   the terminal closure to pass to the decoder.
 */
@OptIn(UnstableApi::class)
class CacheAdapter(private val appContext: Context, private val okHttpClient: OkHttpClient) : CommandInterceptor {

    @Volatile
    var cacheEnabled: Boolean = false

    /** Callback for emitting cache events through C event bus. Set by bridge. */
    var cacheEventEmitter: ((type: Int, uri: String, bytes: Long) -> Unit)? = null

    companion object {
        private const val CACHE_DIR_NAME = "aviation_media_cache"
        private const val DEFAULT_MAX_SIZE_BYTES = 256L * 1024 * 1024 // 256MB
        private const val EVT_CACHE_HIT = 22  // AVIATION_EVT_CACHE_HIT
        private const val EVT_CACHE_MISS = 23 // AVIATION_EVT_CACHE_MISS

        @Volatile
        private var simpleCache: SimpleCache? = null
        private val lock = Any()

        /**
         * Get or create the SimpleCache singleton.
         * Thread-safe via double-checked locking.
         */
        fun getCache(context: Context, maxSizeBytes: Long = DEFAULT_MAX_SIZE_BYTES): SimpleCache {
            return simpleCache ?: synchronized(lock) {
                simpleCache ?: try {
                    val cacheDir = File(context.cacheDir, CACHE_DIR_NAME)
                    val evictor = LeastRecentlyUsedCacheEvictor(maxSizeBytes)
                    val dbProvider = StandaloneDatabaseProvider(context)
                    SimpleCache(cacheDir, evictor, dbProvider).also {
                        simpleCache = it
                        if (BuildConfig.DEBUG) Log.d(TAG, "SimpleCache created: dir=${cacheDir.absolutePath}, maxSize=${maxSizeBytes / 1024 / 1024}MB")
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "Failed to create SimpleCache, falling back to no-cache: ${e.message}")
                    throw e
                }
            }
        }
    }

    // Instance cache reference — initialized from singleton
    val cache: SimpleCache = getCache(appContext)

    // MARK: - CommandInterceptor

    override fun intercept(uri: String, mediaType: Int, context: LoadContext, next: () -> Unit) {
        // Skip entirely if caching disabled — no events
        if (!cacheEnabled) { next(); return }

        // Skip DRM and live content — by-design exclusions, not misses
        if (context.hasDrm || context.isLive) { next(); return }

        // Local files are already on disk, and the OkHttp upstream below cannot
        // open a file:// URI. Recordings played back from disk hit this path.
        val contentUri = context.uri
        val scheme = android.net.Uri.parse(contentUri).scheme
        if (scheme == null || scheme == "file") {
            // Skipping the cache is right — the bytes are already on disk — but
            // the engine still needs a factory that can open them. The OkHttp
            // upstream below cannot. Recordings played back from disk land here.
            context.dataSourceFactory =
                androidx.media3.datasource.DefaultDataSource.Factory(appContext)
            next()
            return
        }

        // Check if content is cached
        val isCached = try {
            cache.isCached(contentUri, 0, 1)
        } catch (_: Exception) { false }

        if (isCached) {
            context.cacheHit = true
            val cachedBytes = try {
                cache.getCachedBytes(contentUri, 0, Long.MAX_VALUE - 1)
            } catch (_: Exception) { 0L }
            cacheEventEmitter?.invoke(EVT_CACHE_HIT, contentUri, cachedBytes)
        } else {
            cacheEventEmitter?.invoke(EVT_CACHE_MISS, contentUri, 0)
        }

        // Create cache-aware upstream with per-request headers, wrap with cache factory
        val upstream = OkHttpDataSource.Factory(okHttpClient)
        context.nativeItem?.headers?.takeIf { it.isNotEmpty() }?.let {
            upstream.setDefaultRequestProperties(it)
        }
        context.dataSourceFactory = createCacheDataSourceFactory(upstream)

        next()
    }

    // MARK: - Cache queries

    /** Check if a URI has any cached content. */
    fun isCached(uri: String): Boolean = try {
        cache.isCached(uri, 0, 1)
    } catch (_: Exception) {
        false
    }

    /**
     * Create a CacheDataSource.Factory that wraps the given upstream factory.
     *
     * Flags:
     * - FLAG_IGNORE_CACHE_ON_ERROR: falls back to network if cache read fails
     *
     * Note: FLAG_IGNORE_CACHE_FOR_UNSET_LENGTH_REQUESTS was removed because it
     * prevents caching for progressive downloads — ExoPlayer opens data sources
     * with length=LENGTH_UNSET ("read to end"), which the flag treats as "unknown
     * length" and bypasses the cache entirely. Live streams (the intended target)
     * are already excluded by the interceptor's isLive guard.
     */
    fun createCacheDataSourceFactory(upstream: DataSource.Factory): CacheDataSource.Factory {
        return CacheDataSource.Factory()
            .setCache(cache)
            .setUpstreamDataSourceFactory(upstream)
            .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
    }

    /**
     * Update max cache size. Evicts oldest entries if over limit.
     * Note: SimpleCache evictor size is set at creation. This
     * performs manual eviction for the new limit. Full resize
     * takes effect on next app launch when SimpleCache is recreated.
     */
    fun setCacheMaxSize(sizeBytes: Long) {
        val currentSize = cache.cacheSpace
        if (currentSize > sizeBytes) {
            val keys = cache.keys.toList()
            var remaining = currentSize
            for (key in keys) {
                if (remaining <= sizeBytes) break
                val spans = cache.getCachedSpans(key)
                for (span in spans) {
                    remaining -= span.length
                    cache.removeSpan(span)
                    if (remaining <= sizeBytes) break
                }
            }
        }
    }

    /** Current cache size in bytes. */
    fun getCacheSizeBytes(): Long = cache.cacheSpace

    /** Clear all cached content. */
    fun clearCache() {
        try {
            for (key in cache.keys) {
                cache.removeResource(key)
            }
            if (BuildConfig.DEBUG) Log.d(TAG, "Cache cleared")
        } catch (e: Exception) {
            Log.e(TAG, "Failed to clear cache: ${e.message}")
        }
    }
}
