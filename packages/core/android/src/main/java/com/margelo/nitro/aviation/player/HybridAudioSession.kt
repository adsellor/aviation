package com.margelo.nitro.aviation.player

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.util.Log
import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.aviation.AudioSessionCategory
import com.margelo.nitro.aviation.AudioSessionConfig
import com.margelo.nitro.aviation.AudioSessionMode
import com.margelo.nitro.aviation.HybridAudioSessionSpec
import com.margelo.nitro.aviation.RouteChangeReason
import com.margelo.nitro.core.Promise

private const val TAG = "Aviation.AudioSession"

/**
 * HybridAudioSession — Android audio environment manager.
 *
 * Wraps AudioManager + AudioFocusRequest for audio focus management.
 * Maps iOS AudioSession concepts to Android equivalents:
 *   - AudioSessionCategory -> AudioAttributes (usage + content type)
 *   - activate/deactivate -> requestAudioFocus / abandonAudioFocus
 *   - onInterruption -> OnAudioFocusChangeListener
 *   - onRouteChange -> AudioDeviceCallback
 */
@DoNotStrip
@Keep
class HybridAudioSession(private val context: Context) : HybridAudioSessionSpec() {

    private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private var focusRequest: AudioFocusRequest? = null

    private var interruptionCallback: ((Boolean, Boolean) -> Unit)? = null
    private var routeChangeCallback: ((RouteChangeReason, String) -> Unit)? = null
    private var audioDeviceCallback: android.media.AudioDeviceCallback? = null

    override var isActive: Boolean = false
        private set
    override var currentCategory: AudioSessionCategory = AudioSessionCategory.SOLOAMBIENT
        private set
    override var currentMode: AudioSessionMode = AudioSessionMode.DEFAULT
        private set

    // The AudioAttributes built from configure(), used by HybridPlayer.
    var audioAttributes: androidx.media3.common.AudioAttributes? = null
        private set

    override val memorySize: Long get() = 128L

    private val focusChangeListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        when (focusChange) {
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                interruptionCallback?.invoke(true, true)
            }
            AudioManager.AUDIOFOCUS_LOSS -> {
                isActive = false
                interruptionCallback?.invoke(true, false)
            }
            AudioManager.AUDIOFOCUS_GAIN -> {
                interruptionCallback?.invoke(false, true)
            }
        }
    }

    override fun configure(config: AudioSessionConfig): Promise<Unit> {
        val promise = Promise<Unit>()
        try {
            currentCategory = config.category
            currentMode = config.mode ?: AudioSessionMode.DEFAULT

            val usage = mapCategoryToUsage(config.category)
            val contentType = mapModeToContentType(config.mode ?: AudioSessionMode.DEFAULT)

            val attrs = AudioAttributes.Builder()
                .setUsage(usage)
                .setContentType(contentType)
                .build()

            // Also build Media3 AudioAttributes for ExoPlayer.
            audioAttributes = androidx.media3.common.AudioAttributes.Builder()
                .setUsage(usage)
                .setContentType(contentType)
                .build()

            val focusGain = if (config.duckOthers == true) {
                AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
            } else if (config.mixWithOthers == true) {
                AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
            } else {
                AudioManager.AUDIOFOCUS_GAIN
            }

            focusRequest = AudioFocusRequest.Builder(focusGain)
                .setAudioAttributes(attrs)
                .setOnAudioFocusChangeListener(focusChangeListener)
                .build()

            promise.resolve(Unit)
        } catch (e: Exception) {
            promise.reject(e)
        }
        return promise
    }

    override fun activate(): Promise<Unit> {
        val promise = Promise<Unit>()
        try {
            val request = focusRequest
            if (request == null) {
                // Create a default focus request if configure() wasn't called.
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build()
                focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(attrs)
                    .setOnAudioFocusChangeListener(focusChangeListener)
                    .build()
            }

            val result = audioManager.requestAudioFocus(focusRequest!!)
            isActive = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
            if (isActive) {
                promise.resolve(Unit)
            } else {
                promise.reject(RuntimeException("Audio focus request denied"))
            }
        } catch (e: Exception) {
            promise.reject(e)
        }
        return promise
    }

    override fun deactivate(): Promise<Unit> {
        val promise = Promise<Unit>()
        try {
            // Unregister the AudioDeviceCallback before abandoning focus so the
            // framework doesn't dispatch a final route-change event against a
            // session we're actively tearing down.
            unregisterAudioDeviceCallback()
            focusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
            isActive = false
            promise.resolve(Unit)
        } catch (e: Exception) {
            promise.reject(e)
        }
        return promise
    }

    override fun onInterruption(callback: (began: Boolean, shouldResume: Boolean) -> Unit) {
        interruptionCallback = callback
    }

    override fun onRouteChange(callback: (reason: RouteChangeReason, previousRoute: String) -> Unit) {
        // Unregister previous callback to prevent leaks from repeated calls.
        unregisterAudioDeviceCallback()

        routeChangeCallback = callback
        // Android doesn't have a direct equivalent to iOS route change notifications.
        // AudioDeviceCallback (API 23+) provides device add/remove events.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val deviceCallback = object : android.media.AudioDeviceCallback() {
                override fun onAudioDevicesAdded(addedDevices: Array<out android.media.AudioDeviceInfo>?) {
                    callback(RouteChangeReason.NEWDEVICEAVAILABLE, "unknown")
                }
                override fun onAudioDevicesRemoved(removedDevices: Array<out android.media.AudioDeviceInfo>?) {
                    val name = removedDevices?.firstOrNull()?.productName?.toString() ?: "unknown"
                    callback(RouteChangeReason.OLDDEVICEUNAVAILABLE, name)
                }
            }
            audioDeviceCallback = deviceCallback
            audioManager.registerAudioDeviceCallback(deviceCallback, null)
        }
    }

    private fun unregisterAudioDeviceCallback() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            audioDeviceCallback?.let {
                try {
                    audioManager.unregisterAudioDeviceCallback(it)
                } catch (e: Exception) {
                    Log.w(TAG, "Failed to unregister AudioDeviceCallback: ${e.message}")
                }
            }
            audioDeviceCallback = null
        }
    }

    // --- Enum mapping ---

    private fun mapCategoryToUsage(category: AudioSessionCategory): Int = when (category) {
        AudioSessionCategory.AMBIENT -> AudioAttributes.USAGE_MEDIA
        AudioSessionCategory.SOLOAMBIENT -> AudioAttributes.USAGE_MEDIA
        AudioSessionCategory.PLAYBACK -> AudioAttributes.USAGE_MEDIA
        AudioSessionCategory.PLAYANDRECORD -> AudioAttributes.USAGE_VOICE_COMMUNICATION
    }

    private fun mapModeToContentType(mode: AudioSessionMode): Int = when (mode) {
        AudioSessionMode.DEFAULT -> AudioAttributes.CONTENT_TYPE_MUSIC
        AudioSessionMode.MOVIEPLAYBACK -> AudioAttributes.CONTENT_TYPE_MOVIE
        AudioSessionMode.SPOKENAUDIO -> AudioAttributes.CONTENT_TYPE_SPEECH
        AudioSessionMode.VOICECHAT -> AudioAttributes.CONTENT_TYPE_SPEECH
        AudioSessionMode.VIDEOCHAT -> AudioAttributes.CONTENT_TYPE_SPEECH
    }
}
