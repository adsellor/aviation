package com.margelo.nitro.aviation.pipeline

import com.margelo.nitro.aviation.adapters.PreloadAdapter

class AdapterPipeline {
    private val interceptors = mutableListOf<CommandInterceptor>()

    fun addInterceptor(interceptor: CommandInterceptor) {
        interceptors.add(interceptor)
    }

    fun dispatchLoad(
        uri: String,
        mediaType: Int,
        context: LoadContext,
        terminal: (LoadContext) -> Unit
    ) {
        var index = 0

        fun next() {
            if (index < interceptors.size) {
                val interceptor = interceptors[index]
                index++
                interceptor.intercept(uri = uri, mediaType = mediaType, context = context, next = ::next)
            } else {
                terminal(context)
            }
        }

        next()
    }

    /**
     * Dispatch a synthetic load for preload purposes.
     * Runs DRM + Cache interceptors, then calls completion with prepared context.
     * Skips PreloadAdapter to prevent re-entrant dispatch.
     */
    fun dispatchPreload(
        uri: String,
        mediaType: Int,
        context: LoadContext,
        completion: (LoadContext) -> Unit
    ) {
        var index = 0

        fun next() {
            if (index < interceptors.size) {
                val interceptor = interceptors[index]
                index++
                if (interceptor is PreloadAdapter) {
                    next() // skip to prevent re-entry
                    return
                }
                interceptor.intercept(uri = uri, mediaType = mediaType, context = context, next = ::next)
            } else {
                completion(context)
            }
        }

        next()
    }
}
