package com.margelo.nitro.aviation.recorder

import com.margelo.nitro.aviation.ContextHolder
import com.margelo.nitro.core.ArrayBuffer
import com.margelo.nitro.core.Promise
import java.io.File

class HybridRecorderFactory : HybridRecorderFactorySpec() {

    override fun create(): HybridRecorderSpec = HybridRecorder()

    override val documentsDirectory: String
        get() = ContextHolder.appContext?.filesDir?.absolutePath ?: ""

    override fun pendingRecordings(directory: String): Promise<Array<Recording>> = Promise.async {
        val root = File(directory)
        val journals = root.listFiles { file -> file.name.endsWith(".journal") } ?: emptyArray()
        journals.mapNotNull { recover(it) }.toTypedArray()
    }

    /**
     * Promotes an interrupted `.part` file to a finished recording. The default
     * containers are truncation-tolerant, so the bytes already on disk play
     * as-is.
     */
    private fun recover(journalFile: File): Recording? {
        val journal = RecordingJournal.load(journalFile) ?: run {
            journalFile.delete()
            return null
        }

        val destination = File(journal.destination)
        val part = File(destination.path + ".part")
        if (part.exists()) {
            destination.delete()
            part.renameTo(destination)
        }

        if (!destination.exists()) {
            journalFile.delete()
            return null
        }

        val hash = runCatching { hexDigestOf(destination) }.getOrDefault("")
        journalFile.delete()

        return Recording(
            id = journal.id,
            uri = destination.toURI().toString(),
            durationSeconds = if (journal.sampleRate > 0) {
                journal.frameCount.toDouble() / journal.sampleRate
            } else {
                0.0
            },
            sampleRate = journal.sampleRate.toDouble(),
            channels = journal.channels.toDouble(),
            byteSize = destination.length().toDouble(),
            createdAtEpochMs = journal.createdAtEpochMs,
            contentHash = hash,
            peaks = ArrayBuffer.allocate(0),
            gaps = emptyArray(),
            overruns = 0.0,
            endedReason = RecordingEndReason.RECOVERED
        )
    }
}
