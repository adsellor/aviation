package com.margelo.nitro.aviation.player

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.util.Log
import androidx.annotation.Keep
import androidx.annotation.RequiresApi
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.aviation.AudioCoexistence
import com.margelo.nitro.aviation.AudioSessionCategory
import com.margelo.nitro.aviation.AudioSessionConfig
import com.margelo.nitro.aviation.AudioSessionMode
import com.margelo.nitro.aviation.bridge.AviationInterruptionBroadcaster
import com.margelo.nitro.aviation.HybridAudioSessionSpec
import com.margelo.nitro.aviation.AudioRouteChangeEvent
import com.margelo.nitro.aviation.AudioRouteDescriptor
import com.margelo.nitro.aviation.RouteChangeReason
import com.margelo.nitro.aviation.RoutePortType
import com.margelo.nitro.core.Promise

private const val TAG = "Aviation.AudioSession"

/**
 * HybridAudioSession — Android audio environment manager.
 *
 * Wraps AudioManager audio-focus APIs.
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
    private var focusRequest: Any? = null
    private var focusGain: Int = AudioManager.AUDIOFOCUS_GAIN
    private var platformAudioAttributes: AudioAttributes = defaultPlatformAudioAttributes()

    private var interruptionCallback: ((Boolean, Boolean) -> Unit)? = null

    /** Route consumers fan out (engine unplug pause + JS wiring). */
    private val routeChangeCallbacks = mutableListOf<(AudioRouteChangeEvent) -> Unit>()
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
        Log.d("Aviation.Focus", "focusChange=$focusChange hasCallback=${interruptionCallback != null}")
        when (focusChange) {
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                publishInterruption(began = true, shouldResume = true)
            }
            AudioManager.AUDIOFOCUS_LOSS -> {
                isActive = false
                AviationInterruptionBroadcaster.setSessionFocusHeld(this, false)
                publishInterruption(began = true, shouldResume = false)
            }
            AudioManager.AUDIOFOCUS_GAIN -> {
                publishInterruption(began = false, shouldResume = true)
            }
        }
    }

    private fun publishInterruption(began: Boolean, shouldResume: Boolean) {
        interruptionCallback?.invoke(began, shouldResume)
        AviationInterruptionBroadcaster.publish(began, shouldResume)
    }

    override fun configure(config: AudioSessionConfig): Promise<Unit> {
        val promise = Promise<Unit>()
        try {
            currentCategory = config.category ?: AudioSessionCategory.PLAYBACK
            currentMode = config.mode ?: AudioSessionMode.DEFAULT

            val usage = mapCategoryToUsage(config.category ?: AudioSessionCategory.PLAYBACK)
            val contentType = mapModeToContentType(config.mode ?: AudioSessionMode.DEFAULT)

            val attrs = AudioAttributes.Builder()
                .setUsage(usage)
                .setContentType(contentType)
                .build()
            platformAudioAttributes = attrs

            // Also build Media3 AudioAttributes for ExoPlayer.
            audioAttributes = androidx.media3.common.AudioAttributes.Builder()
                .setUsage(usage)
                .setContentType(contentType)
                .build()

            focusGain = when (config.coexistence) {
                AudioCoexistence.DUCK -> AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
                AudioCoexistence.MIX -> AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
                AudioCoexistence.EXCLUSIVE, null -> AudioManager.AUDIOFOCUS_GAIN
            }

            focusRequest = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                buildFocusRequest(focusGain, attrs)
            } else {
                null
            }

            promise.resolve(Unit)
        } catch (e: Exception) {
            promise.reject(e)
        }
        return promise
    }

    override fun activate(): Promise<Unit> {
        val promise = Promise<Unit>()
        try {
            val result = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val request = (focusRequest as? AudioFocusRequest)
                    ?: buildFocusRequest(focusGain, platformAudioAttributes).also {
                        focusRequest = it
                    }
                audioManager.requestAudioFocus(request)
            } else {
                @Suppress("DEPRECATION")
                audioManager.requestAudioFocus(
                    focusChangeListener,
                    AudioManager.STREAM_MUSIC,
                    focusGain
                )
            }
            isActive = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
            AviationInterruptionBroadcaster.setSessionFocusHeld(this, isActive)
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
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                (focusRequest as? AudioFocusRequest)?.let { audioManager.abandonAudioFocusRequest(it) }
            } else {
                @Suppress("DEPRECATION")
                audioManager.abandonAudioFocus(focusChangeListener)
            }
            isActive = false
            AviationInterruptionBroadcaster.setSessionFocusHeld(this, false)
            promise.resolve(Unit)
        } catch (e: Exception) {
            promise.reject(e)
        }
        return promise
    }

    override fun onInterruption(callback: (began: Boolean, shouldResume: Boolean) -> Unit) {
        interruptionCallback = callback
    }

    override fun onRouteChange(callback: (event: AudioRouteChangeEvent) -> Unit) {
        synchronized(routeChangeCallbacks) { routeChangeCallbacks.add(callback) }

        // Register once: AudioDeviceCallback (API 23+) is Android's route-change
        // signal; every listener receives the same structured event.
        if (audioDeviceCallback == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val deviceCallback = object : android.media.AudioDeviceCallback() {
                override fun onAudioDevicesAdded(addedDevices: Array<out android.media.AudioDeviceInfo>?) {
                    emitRouteChange(RouteChangeReason.NEWDEVICEAVAILABLE, output = addedDevices?.firstOrNull())
                }
                override fun onAudioDevicesRemoved(removedDevices: Array<out android.media.AudioDeviceInfo>?) {
                    emitRouteChange(
                        RouteChangeReason.OLDDEVICEUNAVAILABLE,
                        removedOutput = removedDevices?.firstOrNull()
                    )
                }
            }
            audioDeviceCallback = deviceCallback
            audioManager.registerAudioDeviceCallback(deviceCallback, null)
        }
    }

    private fun emitRouteChange(
        reason: RouteChangeReason,
        output: android.media.AudioDeviceInfo? = null,
        removedOutput: android.media.AudioDeviceInfo? = null
    ) {
        val snapshot: List<(AudioRouteChangeEvent) -> Unit>
        synchronized(routeChangeCallbacks) { snapshot = ArrayList(routeChangeCallbacks) }
        val event = AudioRouteChangeEvent(
            reason = reason,
            removedOutput = removedOutput?.let(::routeDescriptor),
            output = output?.let(::routeDescriptor)
        )
        for (callback in snapshot) callback(event)
    }

    private fun routeDescriptor(device: android.media.AudioDeviceInfo): AudioRouteDescriptor =
        AudioRouteDescriptor(
            name = device.productName?.toString()?.takeIf { it.isNotEmpty() },
            portType = when (device.type) {
                android.media.AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
                android.media.AudioDeviceInfo.TYPE_WIRED_HEADSET -> RoutePortType.HEADPHONES
                android.media.AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
                android.media.AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> RoutePortType.BLUETOOTH
                android.media.AudioDeviceInfo.TYPE_TELEPHONY -> RoutePortType.CAR
                android.media.AudioDeviceInfo.TYPE_HDMI,
                android.media.AudioDeviceInfo.TYPE_HDMI_ARC -> RoutePortType.HDMI
                android.media.AudioDeviceInfo.TYPE_USB_DEVICE,
                android.media.AudioDeviceInfo.TYPE_USB_HEADSET,
                android.media.AudioDeviceInfo.TYPE_USB_ACCESSORY -> RoutePortType.USB
                android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> RoutePortType.SPEAKER
                android.media.AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> RoutePortType.RECEIVER
                else -> RoutePortType.UNKNOWN
            }
        )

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

    @RequiresApi(Build.VERSION_CODES.O)
    private fun buildFocusRequest(
        focusGain: Int,
        attrs: AudioAttributes
    ): AudioFocusRequest = AudioFocusRequest.Builder(focusGain)
        .setAudioAttributes(attrs)
        .setOnAudioFocusChangeListener(focusChangeListener)
        .build()

    private fun defaultPlatformAudioAttributes(): AudioAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
        .build()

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
