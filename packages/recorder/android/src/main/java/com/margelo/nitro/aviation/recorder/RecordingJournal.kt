package com.margelo.nitro.aviation.recorder

import java.io.File
import org.json.JSONObject

/**
 * Sidecar written alongside the audio so a killed process leaves something
 * recoverable. Removed on clean finalize; anything left behind is an
 * interrupted session.
 */
internal data class RecordingJournal(
    val id: String,
    val destination: String,
    val container: String,
    val sampleRate: Int,
    val channels: Int,
    val createdAtEpochMs: Double,
    var frameCount: Long
) {
    val file: File get() = journalFile(File(destination))

    fun save() {
        val json = JSONObject()
            .put("id", id)
            .put("destination", destination)
            .put("container", container)
            .put("sampleRate", sampleRate)
            .put("channels", channels)
            .put("createdAtEpochMs", createdAtEpochMs)
            .put("frameCount", frameCount)
        runCatching { file.writeText(json.toString()) }
    }

    fun remove() {
        runCatching { file.delete() }
    }

    companion object {
        fun journalFile(destination: File): File = File(destination.path + ".journal")

        fun load(file: File): RecordingJournal? = runCatching {
            val json = JSONObject(file.readText())
            RecordingJournal(
                id = json.getString("id"),
                destination = json.getString("destination"),
                container = json.getString("container"),
                sampleRate = json.getInt("sampleRate"),
                channels = json.getInt("channels"),
                createdAtEpochMs = json.getDouble("createdAtEpochMs"),
                frameCount = json.getLong("frameCount")
            )
        }.getOrNull()
    }
}
