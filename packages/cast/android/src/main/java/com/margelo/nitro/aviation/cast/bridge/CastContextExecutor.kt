package com.margelo.nitro.aviation.cast.bridge

import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

internal object CastContextExecutor {
    val executor: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "Aviation.CastContext").apply { isDaemon = true }
    }
}
