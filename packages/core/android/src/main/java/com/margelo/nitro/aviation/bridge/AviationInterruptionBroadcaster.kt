package com.margelo.nitro.aviation.bridge

import android.media.AudioManager
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

object AviationInterruptionBroadcaster {

    private val observers = ConcurrentHashMap<Long, (Boolean, Boolean) -> Unit>()
    private val nextToken = AtomicLong(1)

    private val focusOwners = ConcurrentHashMap.newKeySet<Any>()

    val focusChangeListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        when (focusChange) {
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> publish(began = true, shouldResume = true)
            AudioManager.AUDIOFOCUS_LOSS -> publish(began = true, shouldResume = false)
            AudioManager.AUDIOFOCUS_GAIN -> publish(began = false, shouldResume = true)
        }
    }

    fun setSessionFocusHeld(owner: Any, held: Boolean) {
        if (held) focusOwners.add(owner) else focusOwners.remove(owner)
    }

    fun sessionFocusHeld(): Boolean = focusOwners.isNotEmpty()

    fun addObserver(observer: (began: Boolean, shouldResume: Boolean) -> Unit): Long {
        val token = nextToken.getAndIncrement()
        observers[token] = observer
        return token
    }

    fun removeObserver(token: Long) {
        observers.remove(token)
    }

    fun publish(began: Boolean, shouldResume: Boolean) {
        for (observer in observers.values) observer(began, shouldResume)
    }
}
