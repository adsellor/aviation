package com.margelo.nitro.aviation

import android.app.Activity
import android.app.PendingIntent
import android.app.PictureInPictureParams
import android.app.RemoteAction
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.content.res.Configuration
import android.graphics.Rect
import android.graphics.SurfaceTexture
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.util.Rational
import android.view.LayoutInflater
import android.view.TextureView
import android.view.View
import android.view.View.MeasureSpec
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.annotation.Keep
import androidx.annotation.OptIn
import androidx.annotation.RequiresApi
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity
import androidx.media3.common.C
import com.margelo.nitro.views.RecyclableView
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.aviation.bridge.AviationVideoViewAttachment
import com.margelo.nitro.aviation.bridge.HybridPlaybackEngine
import java.lang.ref.WeakReference
import java.util.UUID

private const val TAG = "AV.VideoView"

/**
 * Runtime debug check — uses the host app's ApplicationInfo.FLAG_DEBUGGABLE
 * instead of the library's BuildConfig.DEBUG (which is always false in AARs).
 */
private fun isDebuggable(context: Context): Boolean =
    (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0

/**
 * HybridVideoView — A Nitro HybridView that renders video via Media3's PlayerView.
 *
 * Surface type switching follows the same destroy-and-recreate pattern used by
 * react-native-video v7: remove old PlayerView, null out its player reference,
 * inflate a fresh PlayerView for the new surface type, assign the ExoPlayer to
 * it, and add it to the container. The ExoPlayer instance is preserved across
 * the swap — only the view layer is recreated.
 *
 * PiP layout strategy (following expo-video's approach):
 * When entering PiP, the playerView is reparented to the Activity's root
 * content view (android.R.id.content) as MATCH_PARENT, and all other root
 * children are hidden. This ensures only the video is visible in the PiP
 * window. On PiP exit, the playerView is restored to its original parent
 * (this container) and all hidden views are made visible again.
 */
@DoNotStrip
@Keep
@OptIn(UnstableApi::class)
class HybridVideoView(context: Context? = null) : HybridVideoViewSpec(), RecyclableView {

    override val view: View get() = container

    // Use the context passed from the ViewManager (ThemedReactContext) for
    // inflation, so PlayerView resolves theme attributes correctly and
    // TextureView attaches to the proper window.
    private val viewContext: Context = context
        ?: ContextHolder.appContext
        ?: throw IllegalStateException("ContextHolder not initialized")

    private val container = FabricAwareFrameLayout(viewContext)
    private val mainHandler = Handler(Looper.getMainLooper())
    private var attachedEngine: HybridPlaybackEngine? = null
    private var attachedVideoAttachment: AviationVideoViewAttachment? = null
    @Volatile private var attachmentGeneration = 0

    private var playerView: PlayerView

    private var _pipEnabled = false
    private var _playInBackground = false
    private var isInPip = false
    private var pipFragmentTag: String? = null
    private var pipFragmentGeneration = 0
    private var pipReceiverRegistered = false

    /** Saved visibility of root view children before PiP reparenting. */
    private val rootViewChildrenVisibility = mutableMapOf<Int, Int>()

    /**
     * Player.Listener that refreshes PiP actions when playback state changes,
     * so the play/pause icon stays in sync.
     */
    private val pipPlaybackListener = object : Player.Listener {
        override fun onIsPlayingChanged(isPlaying: Boolean) {
            if (isInPip) {
                mainHandler.post { updatePipParams() }
            }
        }
    }

    /**
     * Player.Listener that re-applies subtitle and audio track selections
     * when ExoPlayer reports new tracks (e.g., after a new source loads).
     */
    private val trackSelectionListener = object : Player.Listener {
        override fun onTracksChanged(tracks: androidx.media3.common.Tracks) {
            mainHandler.post {
                applySubtitleTrackSelection()
                applyAudioTrackSelection()
            }
        }
    }

    /**
     * BroadcastReceiver for PiP remote actions (play/pause, skip forward/back).
     * PiP RemoteActions fire PendingIntents which are received here.
     */
    private val pipActionReceiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context?, intent: Intent?) {
            val action = intent?.action ?: return
            val exo = attachedEngine?.underlyingPlayer ?: return
            if (isDebuggable(viewContext)) Log.d(TAG, "PiP action received: $action")
            when (action) {
                ACTION_PIP_PLAY -> { exo.play() }
                ACTION_PIP_PAUSE -> { exo.pause() }
                ACTION_PIP_SKIP_FORWARD -> {
                    val pos = exo.currentPosition + PIP_SKIP_INTERVAL_MS
                    exo.seekTo(pos.coerceAtMost(exo.duration))
                }
                ACTION_PIP_SKIP_BACKWARD -> {
                    val pos = exo.currentPosition - PIP_SKIP_INTERVAL_MS
                    exo.seekTo(pos.coerceAtLeast(0))
                }
            }
        }
    }

    private var _resizeMode: ResizeMode = ResizeMode.CONTAIN
    override var resizeMode: ResizeMode
        get() = _resizeMode
        set(value) {
            if (_resizeMode == value) return
            _resizeMode = value
            mainHandler.post { applyResizeMode(playerView) }
        }

    override var pipEnabled: Boolean
        get() = _pipEnabled
        set(value) {
            if (_pipEnabled == value) return
            _pipEnabled = value
            // Proactively tell the Activity about PiP so autoEnterEnabled works
            // and the system knows this activity supports PiP.
            mainHandler.post { updatePipParams() }
        }

    // Background audio continuation. On Android, ExoPlayer keeps decoding while
    // the app is backgrounded as long as the player is not released, so there is
    // no AVPlayerLayer-style detach to perform here; reliable background/lock-
    // screen playback is governed by the Media3 session (see Media3SessionAdapter).
    // We store the flag for parity with the shared spec and future use.
    override var playInBackground: Boolean
        get() = _playInBackground
        set(value) {
            _playInBackground = value
        }

    // PiP overlay actions are hardcoded: [skip back] [play/pause] [skip forward].
    // No need for a configurable prop — AVKit manages iOS PiP controls
    // automatically, and Android PiP only supports 3 actions max.

    override var onPipStart: () -> Unit = {}
    override var onPipStop: () -> Unit = {}

    override var onFullscreenEnter: () -> Unit = {}
    override var onFullscreenExit: () -> Unit = {}

    // -- Fullscreen state --
    private var _isFullscreen = false
    private var savedOrientation: Int = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    private val fullscreenChildrenVisibility = mutableMapOf<Int, Int>()
    private var fullscreenBackCallback: androidx.activity.OnBackPressedCallback? = null

    private var _selectedVideoTrack: VideoTrackSelection = VideoTrackSelection(VideoTrackSelectionType.AUTO, null)
    override var selectedVideoTrack: VideoTrackSelection
        get() = _selectedVideoTrack
        set(value) {
            if (isDebuggable(viewContext)) Log.d(TAG, "selectedVideoTrack SET: type=${value.type}, value=${value.value}")
            _selectedVideoTrack = value
            mainHandler.post { applyVideoTrackSelection() }
        }

    private var _selectedSubtitleTrack: SubtitleTrackSelection = SubtitleTrackSelection(SubtitleTrackSelectionType.AUTO, null)
    override var selectedSubtitleTrack: SubtitleTrackSelection
        get() = _selectedSubtitleTrack
        set(value) {
            if (isDebuggable(viewContext)) Log.d(TAG, "selectedSubtitleTrack SET: type=${value.type}, value=${value.value}")
            _selectedSubtitleTrack = value
            mainHandler.post { applySubtitleTrackSelection() }
        }

    private var _selectedAudioTrack: AudioTrackSelection = AudioTrackSelection(AudioTrackSelectionType.AUTO, null)
    override var selectedAudioTrack: AudioTrackSelection
        get() = _selectedAudioTrack
        set(value) {
            if (isDebuggable(viewContext)) Log.d(TAG, "selectedAudioTrack SET: type=${value.type}, value=${value.value}")
            _selectedAudioTrack = value
            mainHandler.post { applyAudioTrackSelection() }
        }

    private var _surfaceType: SurfaceType = SurfaceType.SURFACEVIEW
    private var surfaceSwitchGeneration = 0
    override var surfaceType: SurfaceType
        get() = _surfaceType
        set(value) {
            if (isDebuggable(viewContext)) Log.d(TAG, "surfaceType setter: old=$_surfaceType new=$value")
            if (_surfaceType != value) {
                _surfaceType = value
                mainHandler.post { switchSurfaceType() }
            }
        }

    private var _adTagUrl: String = ""
    override var adTagUrl: String
        get() = _adTagUrl
        set(value) {
            _adTagUrl = value
            val attachment = attachedVideoAttachment ?: return
            mainHandler.post {
                if (attachedVideoAttachment === attachment) {
                    attachment.adTagUrl = value
                    AviationVideoViewPluginRegistry.notifyAdTagUrlChanged(attachment)
                }
            }
        }

    // -- Source & AutoPlay --

    private var _autoPlay: Boolean = true
    override var autoPlay: Boolean
        get() = _autoPlay
        set(value) { _autoPlay = value }

    private var _source: VideoSource? = null
    override var source: VideoSource
        get() = _source ?: VideoSource("", VideoMediaType.VIDEOONDEMAND, null, null, null, null, null, null, null, null)
        set(value) {
            if (value.uri.isEmpty()) {
                _source = null
                return
            }
            // Dedupe by URI: consumers passing a fresh VideoSource object every
            // render must not retrigger a load. If the URI is unchanged, swap
            // in the new struct but skip loadSourceIfReady().
            val sameUri = _source?.uri == value.uri
            _source = value
            if (sameUri) return
            loadSourceIfReady()
        }

    /**
     * Called when either source or engine becomes available.
     * Creates a MediaItem from the VideoSource and calls load or loadAndPlay.
     */
    private fun loadSourceIfReady() {
        val src = _source ?: return
        if (src.uri.isEmpty()) return
        val engine = attachedEngine ?: return

        val mediaType = when (src.mediaType) {
            VideoMediaType.VIDEOLIVE -> MediaType.VIDEOLIVE
            VideoMediaType.VIDEOONDEMAND -> MediaType.VIDEOONDEMAND
        }
        val config = MediaItemConfig(
            uri = src.uri,
            mediaType = mediaType,
            mimeType = null,
            title = src.title,
            artist = src.artist,
            album = null,
            artworkUri = src.artworkUri,
            duration = null,
            headers = src.headers,
            drmType = src.drmType,
            drmLicenseUri = src.drmLicenseUri,
            drmHeaders = src.drmHeaders,
            startPositionMs = src.startPositionMs,
            endPositionMs = null
        )
        val item = com.margelo.nitro.aviation.player.HybridMediaItem(config)

        if (_autoPlay) {
            engine.loadAndPlay(item)
        } else {
            engine.load(item)
        }
    }

    init {
        container.setBackgroundColor(android.graphics.Color.BLACK)
        playerView = inflatePlayerView(_surfaceType)
        container.addView(playerView, matchParentLP())

        // Attach PiP helper fragment and register the BroadcastReceiver
        // when the view is added to a window; clean up on detach.
        container.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(v: View) {
                addPipHelperFragment()
                registerPipReceiver()
                if (_pipEnabled) updatePipParams()
            }
            override fun onViewDetachedFromWindow(v: View) {
                removePipHelperFragment()
                unregisterPipReceiver()
                // Notify plugins (IMA, analytics, etc.) that this VideoView is gone.
                AviationVideoViewPluginRegistry.notifyDetached()
                // Disable auto-enter when the view is removed.
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    findActivity(container.context)?.let { activity ->
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                            try {
                                activity.setPictureInPictureParams(
                                    PictureInPictureParams.Builder()
                                        .setAutoEnterEnabled(false)
                                        .build()
                                )
                            } catch (_: Exception) {}
                        }
                    }
                }
            }
        })
    }

    override val memorySize: Long get() = 256L

    override fun attachEngine(engine: HybridPlaybackEngineSpec) {
        Log.d(TAG, "attachEngine CALLED engine=$engine")
        val hybridEngine = engine as? HybridPlaybackEngine ?: run {
            Log.w(TAG, "attachEngine: not a HybridPlaybackEngine")
            return
        }
        if (isDebuggable(viewContext)) Log.d(TAG, "attachEngine called, hybridEngine=$hybridEngine")
        val oldEngine = attachedEngine
        attachedEngine = hybridEngine
        val generation = ++attachmentGeneration
        mainHandler.post {
            if (attachmentGeneration != generation || attachedEngine !== hybridEngine) return@post

            // Remove listeners from old engine's player on the main thread.
            oldEngine?.underlyingPlayer?.removeListener(pipPlaybackListener)
            oldEngine?.underlyingPlayer?.removeListener(trackSelectionListener)

            // Notify plugins immediately so they can set up hooks on the
            // decoder adapter (ad overlay, IMA integration, etc.) BEFORE
            // the first loadAndPlay() triggers ExoPlayer creation. Plugins
            // bind through the attachment and never see the engine.
            val attachment = hybridEngine.createVideoViewAttachment(
                container = container,
                adTagUrl = _adTagUrl
            )
            attachedVideoAttachment = attachment
            AviationVideoViewPluginRegistry.notifyAttached(
                attachment,
                container
            )

            // Attach ExoPlayer to the PlayerView if already built,
            // otherwise poll until it's created (deferred creation).
            tryAttachExoPlayer(hybridEngine, 0, generation)

            // If source was set before engine was attached, load it now.
            loadSourceIfReady()
        }
    }

    private fun tryAttachExoPlayer(hybridEngine: HybridPlaybackEngine, attempt: Int, generation: Int) {
        if (attachmentGeneration != generation) return
        if (attachedEngine !== hybridEngine) return
        val exo = hybridEngine.underlyingPlayer
        if (exo != null) {
            playerView.player?.removeListener(pipPlaybackListener)
            playerView.player?.removeListener(trackSelectionListener)
            playerView.player = exo
            exo.removeListener(pipPlaybackListener)
            exo.removeListener(trackSelectionListener)
            exo.addListener(pipPlaybackListener)
            exo.addListener(trackSelectionListener)
            if (isDebuggable(viewContext)) Log.d(TAG, "attached exo attempt=$attempt surface=$_surfaceType")
            if (_pipEnabled) updatePipParams()
            applyVideoTrackSelection()
            applySubtitleTrackSelection()
            applyAudioTrackSelection()
        } else if (attempt < 50) {
            // Poll with longer window (50 × 100ms = 5s) since ExoPlayer
            // creation is deferred until the first handleLoad() call.
            mainHandler.postDelayed({ tryAttachExoPlayer(hybridEngine, attempt + 1, generation) }, 100)
        } else {
            Log.w(TAG, "attachEngine: ExoPlayer not built after $attempt polls — will attach when player is ready")
        }
    }

    override fun detachEngine() {
        val oldEngine = attachedEngine
        attachedEngine = null
        attachedVideoAttachment = null
        attachmentGeneration++
        mainHandler.post {
            oldEngine?.underlyingPlayer?.removeListener(pipPlaybackListener)
            oldEngine?.underlyingPlayer?.removeListener(trackSelectionListener)
            if (playerView.player === oldEngine?.underlyingPlayer || attachedEngine == null) {
                playerView.player = null
            }
            // Notify plugins
            AviationVideoViewPluginRegistry.notifyDetached()
        }
    }

    // MARK: - RecyclableView

    /**
     * Called by Fabric before this view is handed to a different logical
     * instance. Restore the view to a pristine state: no player, no
     * listeners, no PiP, no fullscreen, default prop values.
     *
     * Safety model: we always do the full reset regardless of any
     * JS-level `recycle` opt-in — Nitro's `RecyclableView` is a
     * class-level capability, so Fabric can recycle any instance. Leaving
     * stale state here would leak the previous engine/item into the next
     * cell.
     */
    override fun prepareForRecycle() {
        // Detach engine: removes player listeners, nulls the player on the
        // PlayerView, and notifies the engine registry.
        detachEngine()

        // Reset all public props to their declared defaults so Fabric
        // cannot observe stale values on the recycled instance.
        _resizeMode = ResizeMode.CONTAIN
        _pipEnabled = false
        _selectedVideoTrack = VideoTrackSelection(VideoTrackSelectionType.AUTO, null)
        _selectedSubtitleTrack = SubtitleTrackSelection(SubtitleTrackSelectionType.AUTO, null)
        _selectedAudioTrack = AudioTrackSelection(AudioTrackSelectionType.AUTO, null)
        _surfaceType = SurfaceType.SURFACEVIEW
        _adTagUrl = ""
        _autoPlay = true
        _source = null

        // Reset JS callbacks so a previous cell's handlers don't fire on
        // the next logical instance before the new props are installed.
        onPipStart = {}
        onPipStop = {}
        onFullscreenEnter = {}
        onFullscreenExit = {}

        mainHandler.post {
            // If we ended up recycled while fullscreen, exit first so the
            // activity's window state is restored before reuse.
            if (_isFullscreen) {
                try { exitFullscreen() } catch (_: Throwable) { /* best-effort */ }
            }
            // Drop any in-flight PiP state.
            isInPip = false
            pipFragmentTag = null
        }
    }

    // MARK: - Imperative Track Selection (bypasses Fabric props)

    override fun applyVideoTrack(selection: VideoTrackSelection) {
        if (isDebuggable(viewContext)) Log.d(TAG, "applyVideoTrack: type=${selection.type}, value=${selection.value}")
        _selectedVideoTrack = selection
        mainHandler.post { applyVideoTrackSelection() }
    }

    override fun applySubtitleTrack(selection: SubtitleTrackSelection) {
        if (isDebuggable(viewContext)) Log.d(TAG, "applySubtitleTrack: type=${selection.type}, value=${selection.value}")
        _selectedSubtitleTrack = selection
        mainHandler.post { applySubtitleTrackSelection() }
    }

    override fun applyAudioTrack(selection: AudioTrackSelection) {
        if (isDebuggable(viewContext)) Log.d(TAG, "applyAudioTrack: type=${selection.type}, value=${selection.value}")
        _selectedAudioTrack = selection
        mainHandler.post { applyAudioTrackSelection() }
    }

    fun isPipSupported(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
        return viewContext.packageManager.hasSystemFeature(
            android.content.pm.PackageManager.FEATURE_PICTURE_IN_PICTURE
        )
    }

    override fun startPictureInPicture() {
        Log.w(TAG, "startPictureInPicture CALLED — SDK=${Build.VERSION.SDK_INT} pipEnabled=$_pipEnabled engine=$attachedEngine")
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            Log.w(TAG, "startPiP: requires API 26+, current=${Build.VERSION.SDK_INT}")
            return
        }
        mainHandler.post {
            val activity = findActivity(container.context)
            if (activity == null) {
                Log.e(TAG, "startPiP: could not find Activity from context=${container.context}")
                return@post
            }
            Log.w(TAG, "startPiP: activity=$activity, isInPiP=${activity.isInPictureInPictureMode}")
            try {
                val params = buildPipParams()
                Log.w(TAG, "startPiP: calling enterPictureInPictureMode with params=$params")
                val entered = activity.enterPictureInPictureMode(params)
                Log.w(TAG, "startPiP: enterPictureInPictureMode returned $entered")
                if (!entered) {
                    Log.e(TAG, "startPiP: enterPictureInPictureMode returned false — check AndroidManifest supportsPictureInPicture")
                }
            } catch (e: Exception) {
                Log.e(TAG, "startPiP failed: ${e.message}", e)
            }
        }
    }

    override fun stopPictureInPicture() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        mainHandler.post {
            val activity = findActivity(container.context) ?: return@post
            if (activity.isInPictureInPictureMode) activity.moveTaskToBack(false)
        }
    }

    // -- Fullscreen --

    override fun isFullscreen(): Boolean = _isFullscreen

    override fun enterFullscreen(config: FullscreenConfig?) {
        mainHandler.post {
            if (_isFullscreen) return@post

            val activity = findActivity(container.context) ?: return@post

            // Exit PiP if active (mutually exclusive)
            if (isInPip) {
                onPictureInPictureModeExited()
            }

            if (isDebuggable(viewContext)) Log.d(TAG, "enterFullscreen")

            // Save current orientation
            savedOrientation = activity.requestedOrientation

            // Reparent playerView to Activity root (same pattern as PiP)
            val rootView = activity.window.decorView.findViewById<ViewGroup>(android.R.id.content)
            (playerView.parent as? ViewGroup)?.removeView(playerView)

            // Hide all existing root children
            fullscreenChildrenVisibility.clear()
            for (i in 0 until rootView.childCount) {
                val child = rootView.getChildAt(i)
                fullscreenChildrenVisibility[child.hashCode()] = child.visibility
                child.visibility = View.GONE
            }

            rootView.addView(playerView, FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            ))

            // Hide system bars (immersive mode)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                activity.window.insetsController?.let { controller ->
                    controller.hide(android.view.WindowInsets.Type.systemBars())
                    controller.systemBarsBehavior =
                        android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                }
            } else {
                @Suppress("DEPRECATION")
                activity.window.decorView.systemUiVisibility = (
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    or View.SYSTEM_UI_FLAG_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                )
            }

            // Auto-rotate to landscape if video is landscape
            val autoRotate = config?.autoRotate ?: true
            if (autoRotate) {
                attachedEngine?.underlyingPlayer?.videoFormat?.let { fmt ->
                    if (fmt.width > fmt.height) {
                        activity.requestedOrientation =
                            android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    }
                }
            }

            // Handle back button to exit fullscreen
            val backCb = object : androidx.activity.OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    exitFullscreen()
                }
            }
            fullscreenBackCallback = backCb
            (activity as? androidx.activity.ComponentActivity)
                ?.onBackPressedDispatcher?.addCallback(backCb)

            // Show native Media3 controls in fullscreen
            playerView.useController = true
            playerView.showController()

            _isFullscreen = true
            onFullscreenEnter()
        }
    }

    override fun exitFullscreen() {
        mainHandler.post {
            if (!_isFullscreen) return@post

            if (isDebuggable(viewContext)) Log.d(TAG, "exitFullscreen")

            val activity = findActivity(container.context) ?: return@post
            val rootView = activity.window.decorView.findViewById<ViewGroup>(android.R.id.content)

            // Remove playerView from root
            rootView.removeView(playerView)

            // Restore all root children visibility
            for (i in 0 until rootView.childCount) {
                val child = rootView.getChildAt(i)
                fullscreenChildrenVisibility[child.hashCode()]?.let {
                    child.visibility = it
                }
            }
            fullscreenChildrenVisibility.clear()

            // Restore playerView to container
            container.addView(playerView, matchParentLP())

            // Hide native controls back to inline (JS controls take over)
            playerView.useController = false
            playerView.hideController()

            // Show system bars
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                activity.window.insetsController?.show(
                    android.view.WindowInsets.Type.systemBars()
                )
            } else {
                @Suppress("DEPRECATION")
                activity.window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_VISIBLE
            }

            // Restore orientation
            activity.requestedOrientation = savedOrientation

            // Remove back button callback
            fullscreenBackCallback?.remove()
            fullscreenBackCallback = null

            _isFullscreen = false
            onFullscreenExit()
        }
    }

    /**
     * enterNativeFullscreen is iOS-only (AVPlayerViewController).
     * On Android, fall through to enterFullscreen() which uses Activity
     * window expansion with system controls via Media3's PlayerView.
     */
    override fun enterNativeFullscreen() {
        enterFullscreen(null)
    }

    // -- PiP layout reparenting --

    /**
     * Called by the PiP helper fragment when the Activity enters PiP mode.
     *
     * Reparents the playerView to the Activity's root content view so only
     * the video is visible in the PiP window. All other root children are
     * hidden with View.GONE.
     */
    internal fun onPictureInPictureModeEntered() {
        if (isInPip) return
        isInPip = true
        if (isDebuggable(viewContext)) Log.d(TAG, "PiP ENTER — reparenting playerView to root")

        val activity = findActivity(container.context) ?: return
        val rootView = activity.window.decorView.findViewById<ViewGroup>(android.R.id.content)

        // Remove playerView from its current parent (our container).
        (playerView.parent as? ViewGroup)?.removeView(playerView)

        // Hide all existing root children.
        for (i in 0 until rootView.childCount) {
            val child = rootView.getChildAt(i)
            rootViewChildrenVisibility[child.hashCode()] = child.visibility
            child.visibility = View.GONE
        }

        // Add playerView directly to root as MATCH_PARENT.
        rootView.addView(playerView, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ))

        // Refresh PiP params to ensure actions (play/pause icon) are correct.
        updatePipParams()

        onPipStart()
    }

    /**
     * Called by the PiP helper fragment when the Activity exits PiP mode.
     *
     * Restores the playerView to its original parent (our container) and
     * makes all previously-hidden root children visible again.
     */
    internal fun onPictureInPictureModeExited() {
        if (!isInPip) return
        isInPip = false
        if (isDebuggable(viewContext)) Log.d(TAG, "PiP EXIT — restoring playerView to container")

        val activity = findActivity(container.context) ?: return
        val rootView = activity.window.decorView.findViewById<ViewGroup>(android.R.id.content)

        // Remove playerView from root.
        rootView.removeView(playerView)

        // Restore all root children visibility.
        for (i in 0 until rootView.childCount) {
            val child = rootView.getChildAt(i)
            rootViewChildrenVisibility[child.hashCode()]?.let {
                child.visibility = it
            }
        }
        rootViewChildrenVisibility.clear()

        // Put playerView back into our container.
        container.addView(playerView, matchParentLP())

        onPipStop()
    }

    // -- PiP helper fragment management --

    private fun addPipHelperFragment() {
        val activity = findActivity(container.context) as? FragmentActivity
        if (activity == null) {
            Log.w(TAG, "addPipHelperFragment: Activity is not a FragmentActivity — PiP callbacks will not work")
            return
        }
        val fragment = PipHelperFragment(this)
        val generation = ++pipFragmentGeneration
        pipFragmentTag = fragment.fragmentTag
        // Post to avoid "FragmentManager is already executing transactions" when
        // onViewAttachedToWindow fires inside a react-native-screens transaction.
        mainHandler.post {
            if (pipFragmentGeneration == generation &&
                pipFragmentTag == fragment.fragmentTag &&
                container.isAttachedToWindow &&
                !activity.isFinishing &&
                !activity.isDestroyed
            ) {
                activity.supportFragmentManager.beginTransaction()
                    .add(fragment, fragment.fragmentTag)
                    .commitAllowingStateLoss()
            }
        }
    }

    private fun removePipHelperFragment() {
        pipFragmentGeneration++
        val tag = pipFragmentTag ?: return
        pipFragmentTag = null
        val activity = findActivity(container.context) as? FragmentActivity ?: return
        val fragment = activity.supportFragmentManager.findFragmentByTag(tag) ?: return
        activity.supportFragmentManager.beginTransaction()
            .remove(fragment)
            .commitAllowingStateLoss()
    }

    // -- Private --

    private fun inflatePlayerView(type: SurfaceType): PlayerView {
        val layoutRes = when (type) {
            SurfaceType.SURFACEVIEW -> R.layout.aviation_player_view_surface
            SurfaceType.TEXTUREVIEW -> R.layout.aviation_player_view_texture
        }
        val pv = LayoutInflater.from(viewContext).inflate(layoutRes, container, false) as PlayerView
        pv.useController = false
        applyResizeMode(pv)
        return pv
    }

    /**
     * Switch the rendering surface type.
     *
     * For SurfaceView targets: straightforward remove->null->create->assign->add.
     *
     * For TextureView targets: the TextureView must be attached to the window
     * and its SurfaceTexture must exist before ExoPlayer can render to it.
     * So we add the new view first, then wait for the SurfaceTexture via
     * [TextureView.SurfaceTextureListener], and only then assign the player
     * and remove the old view.
     */
    private fun switchSurfaceType() {
        val oldView = playerView
        val exo = oldView.player
        val generation = ++surfaceSwitchGeneration
        if (isDebuggable(viewContext)) Log.d(TAG, "switchSurfaceType START: target=$_surfaceType exo=$exo")

        // Inflate the new PlayerView.
        val newView = inflatePlayerView(_surfaceType)
        val textureView = newView.videoSurfaceView as? TextureView

        if (textureView != null) {
            // TextureView path: add to container first so it attaches to the
            // window, then wait for its SurfaceTexture before assigning the player.
            container.addView(newView, matchParentLP())

            if (textureView.isAvailable) {
                // Already available (unlikely on fresh inflate, but handle it).
                if (generation == surfaceSwitchGeneration && playerView === oldView) {
                    finishSwitch(oldView, newView, exo)
                } else {
                    removeDetachedSurfaceView(newView)
                }
            } else {
                textureView.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                    override fun onSurfaceTextureAvailable(st: SurfaceTexture, w: Int, h: Int) {
                        if (isDebuggable(viewContext)) Log.d(TAG, "TextureView surface available ${w}x${h}")
                        textureView.surfaceTextureListener = null
                        if (generation == surfaceSwitchGeneration && playerView === oldView) {
                            finishSwitch(oldView, newView, exo)
                        } else {
                            removeDetachedSurfaceView(newView)
                        }
                    }
                    override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) {}
                    override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean = true
                    override fun onSurfaceTextureUpdated(st: SurfaceTexture) {}
                }
            }
        } else {
            // SurfaceView path: simple swap -- SurfaceView creates its surface
            // on addView, no waiting needed.
            oldView.player = null
            container.removeView(oldView)
            newView.player = exo
            container.addView(newView, matchParentLP())
            playerView = newView
            if (isDebuggable(viewContext)) Log.d(TAG, "switchSurfaceType DONE (SurfaceView)")
        }
    }

    /**
     * Complete the surface switch after the new view's surface is ready.
     * Transfers ExoPlayer from old -> new, then removes the old view.
     */
    private fun finishSwitch(oldView: PlayerView, newView: PlayerView, exo: androidx.media3.common.Player?) {
        // Detach from old, attach to new.
        oldView.player = null
        newView.player = exo
        // Remove old view.
        container.removeView(oldView)
        playerView = newView
        if (isDebuggable(viewContext)) Log.d(TAG, "switchSurfaceType DONE (TextureView)")
    }

    private fun removeDetachedSurfaceView(view: PlayerView) {
        view.player = null
        (view.parent as? ViewGroup)?.removeView(view)
    }

    private fun applyVideoTrackSelection() {
        val exo = attachedEngine?.underlyingPlayer
        if (exo == null) {
            if (isDebuggable(viewContext)) Log.d(TAG, "applyVideoTrackSelection: no ExoPlayer")
            return
        }
        val selection = _selectedVideoTrack
        if (isDebuggable(viewContext)) Log.d(TAG, "applyVideoTrackSelection: type=${selection.type}, value=${selection.value}, tracks=${exo.currentTracks.groups.size}")

        when (selection.type) {
            VideoTrackSelectionType.AUTO -> {
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .setMaxVideoSize(Int.MAX_VALUE, Int.MAX_VALUE)
                    .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, false)
                    .clearOverridesOfType(C.TRACK_TYPE_VIDEO)
                    .build()
            }
            VideoTrackSelectionType.DISABLED -> {
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, true)
                    .build()
            }
            VideoTrackSelectionType.RESOLUTION -> {
                val height = selection.value?.toInt() ?: 0
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, false)
                    .clearOverridesOfType(C.TRACK_TYPE_VIDEO)
                    .setMaxVideoSize(Int.MAX_VALUE, height)
                    .build()
            }
            VideoTrackSelectionType.INDEX -> {
                val flatIndex = selection.value?.toInt() ?: 0
                val resolved = findTrackByFlatIndex(exo, C.TRACK_TYPE_VIDEO, flatIndex)
                if (resolved != null) {
                    val (group, trackIndex) = resolved
                    exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, false)
                        .setOverrideForType(
                            TrackSelectionOverride(group.mediaTrackGroup, trackIndex)
                        )
                        .build()
                } else {
                    Log.w(TAG, "selectedVideoTrack index=$flatIndex: no video track at that flat index")
                }
            }
        }
    }

    private fun applySubtitleTrackSelection() {
        val exo = attachedEngine?.underlyingPlayer
        if (exo == null) {
            if (isDebuggable(viewContext)) Log.d(TAG, "applySubtitleTrackSelection: no ExoPlayer")
            return
        }
        val selection = _selectedSubtitleTrack
        if (isDebuggable(viewContext)) Log.d(TAG, "applySubtitleTrackSelection: type=${selection.type}, value=${selection.value}")

        when (selection.type) {
            SubtitleTrackSelectionType.AUTO -> {
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                    .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                    .build()
            }
            SubtitleTrackSelectionType.DISABLED -> {
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                    .build()
            }
            SubtitleTrackSelectionType.LANGUAGE -> {
                val lang = selection.value
                if (lang.isNullOrEmpty()) {
                    Log.w(TAG, "selectedSubtitleTrack 'language' requires a value (BCP-47 code)")
                    return
                }
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                    .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                    .setPreferredTextLanguage(lang)
                    .build()
            }
            SubtitleTrackSelectionType.INDEX -> {
                val flatIndex = selection.value?.toIntOrNull() ?: 0
                val resolved = findTrackByFlatIndex(exo, C.TRACK_TYPE_TEXT, flatIndex)
                if (resolved != null) {
                    val (group, trackIndex) = resolved
                    exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                        .setOverrideForType(
                            TrackSelectionOverride(group.mediaTrackGroup, trackIndex)
                        )
                        .build()
                } else {
                    Log.w(TAG, "selectedSubtitleTrack index=$flatIndex: no text track at that flat index")
                }
            }
        }
    }

    private fun applyAudioTrackSelection() {
        val exo = attachedEngine?.underlyingPlayer
        if (exo == null) {
            if (isDebuggable(viewContext)) Log.d(TAG, "applyAudioTrackSelection: no ExoPlayer")
            return
        }
        val selection = _selectedAudioTrack
        if (isDebuggable(viewContext)) Log.d(TAG, "applyAudioTrackSelection: type=${selection.type}, value=${selection.value}")

        when (selection.type) {
            AudioTrackSelectionType.AUTO -> {
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
                    .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
                    .setPreferredAudioLanguage(null)
                    .build()
            }
            AudioTrackSelectionType.LANGUAGE -> {
                val lang = selection.value
                if (lang.isNullOrEmpty()) {
                    Log.w(TAG, "selectedAudioTrack 'language' requires a value (BCP-47 code)")
                    return
                }
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
                    .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
                    .setPreferredAudioLanguage(lang)
                    .build()
            }
            AudioTrackSelectionType.INDEX -> {
                val flatIndex = selection.value?.toIntOrNull() ?: 0
                val resolved = findTrackByFlatIndex(exo, C.TRACK_TYPE_AUDIO, flatIndex)
                if (resolved != null) {
                    val (group, trackIndex) = resolved
                    exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
                        .setOverrideForType(
                            TrackSelectionOverride(group.mediaTrackGroup, trackIndex)
                        )
                        .build()
                } else {
                    Log.w(TAG, "selectedAudioTrack index=$flatIndex: no audio track at that flat index")
                }
            }
        }
    }

    private fun applyResizeMode(pv: PlayerView) {
        pv.resizeMode = when (_resizeMode) {
            ResizeMode.CONTAIN -> AspectRatioFrameLayout.RESIZE_MODE_FIT
            ResizeMode.COVER -> AspectRatioFrameLayout.RESIZE_MODE_ZOOM
            ResizeMode.STRETCH -> AspectRatioFrameLayout.RESIZE_MODE_FILL
        }
    }

    /**
     * Map a flat track index (as reported by track discovery) to the correct
     * ExoPlayer (TrackGroup, trackWithinGroup) pair.
     *
     * Track discovery flattens all groups of a given type into a single
     * indexed list (e.g., 3 groups with 1 track each → flat indices 0, 1, 2).
     * ExoPlayer's TrackSelectionOverride requires the specific group + the
     * index within that group.
     */
    @OptIn(UnstableApi::class)
    private fun findTrackByFlatIndex(
        exo: ExoPlayer,
        trackType: @C.TrackType Int,
        flatIndex: Int
    ): Pair<Tracks.Group, Int>? {
        var remaining = flatIndex
        for (group in exo.currentTracks.groups) {
            if (group.type != trackType) continue
            if (remaining < group.length) {
                return Pair(group, remaining)
            }
            remaining -= group.length
        }
        return null
    }

    /**
     * Update the Activity's PiP params. Called when pipEnabled changes or
     * when the player/view state changes. This enables autoEnterEnabled
     * (PiP on home button press) and provides sourceRectHint for smooth
     * animation.
     */
    private fun updatePipParams() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val activity = findActivity(container.context)
        if (activity == null) {
            Log.w(TAG, "updatePipParams: could not find Activity from context")
            return
        }
        val params = buildPipParams()
        try {
            activity.setPictureInPictureParams(params)
        } catch (error: IllegalStateException) {
            // The host activity has not declared android:supportsPictureInPicture.
            // That is the app's choice to make — a media library must not take
            // the process down over it.
            Log.w(TAG, "updatePipParams: activity does not support picture-in-picture", error)
        }
    }

    private fun buildPipParams(): PictureInPictureParams {
        val builder = PictureInPictureParams.Builder()

        // Aspect ratio from video format
        attachedEngine?.underlyingPlayer?.videoFormat?.let { fmt ->
            if (fmt.width > 0 && fmt.height > 0) {
                builder.setAspectRatio(Rational(fmt.width, fmt.height))
            }
        }

        // sourceRectHint -- tells Android where the video is on screen
        // so the PiP animation starts from the correct position.
        val loc = IntArray(2)
        container.getLocationInWindow(loc)
        val sourceRect = Rect(
            loc[0], loc[1],
            loc[0] + container.width, loc[1] + container.height
        )
        builder.setSourceRectHint(sourceRect)

        // Auto-enter PiP when user presses home (Android 12+)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            builder.setAutoEnterEnabled(_pipEnabled)
        }

        // PiP overlay actions: skip back, play/pause, skip forward.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            builder.setActions(buildPipActions())
        }

        return builder.build()
    }

    /**
     * Builds the hardcoded PiP overlay actions:
     *   [skip backward] [play/pause] [skip forward]
     *
     * Android PiP supports a maximum of 3 actions.
     */
    @RequiresApi(Build.VERSION_CODES.O)
    private fun buildPipActions(): List<RemoteAction> {
        val isPlaying = attachedEngine?.underlyingPlayer?.isPlaying == true

        val skipBack = RemoteAction(
            Icon.createWithResource(viewContext, R.drawable.ic_pip_skip_back),
            "Skip back",
            "Skip backward",
            PendingIntent.getBroadcast(
                viewContext,
                PIP_REQUEST_SKIP_BACKWARD,
                Intent(ACTION_PIP_SKIP_BACKWARD).setPackage(viewContext.packageName),
                PendingIntent.FLAG_IMMUTABLE
            )
        )

        val icon = if (isPlaying) R.drawable.ic_pip_pause else R.drawable.ic_pip_play
        val title = if (isPlaying) "Pause" else "Play"
        val action = if (isPlaying) ACTION_PIP_PAUSE else ACTION_PIP_PLAY
        val playPause = RemoteAction(
            Icon.createWithResource(viewContext, icon),
            title,
            title,
            PendingIntent.getBroadcast(
                viewContext,
                PIP_REQUEST_PLAY_PAUSE,
                Intent(action).setPackage(viewContext.packageName),
                PendingIntent.FLAG_IMMUTABLE
            )
        )

        val skipForward = RemoteAction(
            Icon.createWithResource(viewContext, R.drawable.ic_pip_skip_forward),
            "Skip forward",
            "Skip forward",
            PendingIntent.getBroadcast(
                viewContext,
                PIP_REQUEST_SKIP_FORWARD,
                Intent(ACTION_PIP_SKIP_FORWARD).setPackage(viewContext.packageName),
                PendingIntent.FLAG_IMMUTABLE
            )
        )

        return listOf(skipBack, playPause, skipForward)
    }

    // -- PiP receiver registration --

    private fun registerPipReceiver() {
        if (pipReceiverRegistered) return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val filter = IntentFilter().apply {
            addAction(ACTION_PIP_PLAY)
            addAction(ACTION_PIP_PAUSE)
            addAction(ACTION_PIP_SKIP_FORWARD)
            addAction(ACTION_PIP_SKIP_BACKWARD)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            viewContext.registerReceiver(pipActionReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            viewContext.registerReceiver(pipActionReceiver, filter)
        }
        pipReceiverRegistered = true
    }

    private fun unregisterPipReceiver() {
        if (!pipReceiverRegistered) return
        try {
            viewContext.unregisterReceiver(pipActionReceiver)
        } catch (_: Exception) {}
        pipReceiverRegistered = false
    }

    private fun findActivity(ctx: Context): Activity? {
        var c = ctx
        while (c is android.content.ContextWrapper) {
            if (c is Activity) return c
            c = c.baseContext
        }
        return null
    }

    companion object {
        private const val ACTION_PIP_PLAY = "com.margelo.nitro.aviation.PIP_PLAY"
        private const val ACTION_PIP_PAUSE = "com.margelo.nitro.aviation.PIP_PAUSE"
        private const val ACTION_PIP_SKIP_FORWARD = "com.margelo.nitro.aviation.PIP_SKIP_FORWARD"
        private const val ACTION_PIP_SKIP_BACKWARD = "com.margelo.nitro.aviation.PIP_SKIP_BACKWARD"
        private const val PIP_SKIP_INTERVAL_MS = 15_000L
        private const val PIP_REQUEST_PLAY_PAUSE = 1
        private const val PIP_REQUEST_SKIP_FORWARD = 2
        private const val PIP_REQUEST_SKIP_BACKWARD = 3

        private fun matchParentLP() = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        )
    }
}

// ---------------------------------------------------------------------------
// PiP helper fragment — headless Fragment that detects PiP mode changes
// via the official onPictureInPictureModeChanged callback.
// ---------------------------------------------------------------------------

/**
 * A headless (no UI) Fragment attached to the Activity's FragmentManager.
 * It receives [onPictureInPictureModeChanged] callbacks and forwards them
 * to the owning [HybridVideoView] for layout reparenting.
 *
 * This is the same pattern used by expo-video. It is more reliable than
 * onConfigurationChanged, which doesn't always fire for PiP transitions.
 *
 * Note: The Fragment system requires a no-arg constructor for recreation
 * after configuration changes. The [videoViewRef] is set via [attach]
 * rather than the constructor. If the system recreates the fragment (e.g.,
 * process death), the videoViewRef will be null and callbacks are no-ops.
 * A new fragment is created when the view re-attaches to the window.
 */
internal class PipHelperFragment : Fragment {
    val fragmentTag: String
    private var videoViewRef: WeakReference<HybridVideoView>? = null

    constructor() : super() {
        fragmentTag = "PipHelper_${UUID.randomUUID()}"
    }

    constructor(videoView: HybridVideoView) : super() {
        fragmentTag = "PipHelper_${UUID.randomUUID()}"
        videoViewRef = WeakReference(videoView)
    }

    @Suppress("DEPRECATION")
    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode)
        val view = videoViewRef?.get() ?: return
        if (isInPictureInPictureMode) {
            view.onPictureInPictureModeEntered()
        } else {
            view.onPictureInPictureModeExited()
        }
    }
}

// ---------------------------------------------------------------------------
// Fabric-aware FrameLayout — forces measure+layout for dynamically added
// child views that Fabric's layout system doesn't know about.
// ---------------------------------------------------------------------------

@Suppress("UnsafeOptInUsageError")
internal class FabricAwareFrameLayout(context: Context) : FrameLayout(context) {

    /**
     * React Native Fabric intercepts requestLayout() on views it manages,
     * which prevents dynamically added child views (like PlayerView) from
     * ever being measured and laid out. This override forces a manual
     * measure + layout pass via post(), matching the workaround used by
     * react-native-video and expo-video.
     *
     * Without this, the PlayerView stays at 0x0 and its SurfaceView or
     * TextureView never creates a rendering surface.
     *
     * We use removeCallbacks before post to coalesce multiple requestLayout
     * calls into a single layout pass, preventing redundant work when
     * multiple children request layout in the same frame.
     */
    private val layoutRunnable = Runnable {
        measure(
            MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY)
        )
        layout(left, top, right, bottom)
    }

    override fun requestLayout() {
        super.requestLayout()
        removeCallbacks(layoutRunnable)
        post(layoutRunnable)
    }
}
