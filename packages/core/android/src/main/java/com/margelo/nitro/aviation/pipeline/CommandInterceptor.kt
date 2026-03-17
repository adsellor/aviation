package com.margelo.nitro.aviation.pipeline

interface CommandInterceptor {
    /**
     * Process a CMD_DECODER_LOAD command.
     * Call next() to pass to the next interceptor, or don't call it to halt the chain.
     */
    fun intercept(
        uri: String,
        mediaType: Int,
        context: LoadContext,
        next: () -> Unit
    )
}
