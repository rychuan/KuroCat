package com.kurocat.pet

import android.annotation.SuppressLint
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.PixelFormat
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.roundToInt

class KuroOverlayService : Service(), KuroPetListener {

    companion object {
        private const val CHANNEL_ID = "kurocat_overlay_channel"
        private const val NOTIF_ID = 4701

        const val ACTION_START = "com.kurocat.pet.ACTION_START"
        const val ACTION_STOP = "com.kurocat.pet.ACTION_STOP"
        const val ACTION_TOGGLE_LOCK = "com.kurocat.pet.ACTION_TOGGLE_LOCK"
        const val ACTION_NEXT_SKIN = "com.kurocat.pet.ACTION_NEXT_SKIN"
        const val ACTION_TOGGLE_VISIBLE = "com.kurocat.pet.ACTION_TOGGLE_VISIBLE"
        const val ACTION_RESET_POS = "com.kurocat.pet.ACTION_RESET_POS"

        private val mainHandler = Handler(Looper.getMainLooper())
        @Volatile
        private var lastStopAtMs = 0L
        private var pendingStartRunnable: Runnable? = null

        fun start(ctx: Context) {
            val appCtx = ctx.applicationContext
            pendingStartRunnable?.let { mainHandler.removeCallbacks(it) }
            pendingStartRunnable = null
            val launch = Runnable {
                pendingStartRunnable = null
                val intent = Intent(appCtx, KuroOverlayService::class.java).setAction(ACTION_START)
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        appCtx.startForegroundService(intent)
                    } else {
                        appCtx.startService(intent)
                    }
                } catch (t: Throwable) {
                    android.util.Log.w("KuroCat", "startForegroundService failed: ${t.message}")
                    KuroEventBus.postOverlayStateChanged(false)
                }
            }
            val elapsed = SystemClock.uptimeMillis() - lastStopAtMs
            if (lastStopAtMs > 0L && elapsed in 0L until 240L) {
                pendingStartRunnable = launch
                mainHandler.postDelayed(launch, 240L - elapsed)
            } else {
                launch.run()
            }
        }

        fun stop(ctx: Context) {
            pendingStartRunnable?.let { mainHandler.removeCallbacks(it) }
            pendingStartRunnable = null
            lastStopAtMs = SystemClock.uptimeMillis()
            KuroEventBus.postOverlayStateChanged(false)
            ctx.applicationContext.stopService(Intent(ctx.applicationContext, KuroOverlayService::class.java))
        }
    }

    private lateinit var windowManager: WindowManager
    private var rootView: FrameLayout? = null
    private var webView: WebView? = null
    private var layoutParams: WindowManager.LayoutParams? = null
    private var pageReady = false
    private var petHidden = false
    private var displaySleeping = false
    private var overlayFishingActive = false
    private var overlayCafeActive = false
    private var overlayPianoActive = false
    private var overlayTeaserWandActive = false
    private var overlayVisitActive = false
    private val overlayInteractiveActive: Boolean
        get() = overlayFishingActive || overlayCafeActive || overlayPianoActive || overlayTeaserWandActive
    @Volatile
    private var interactiveDragRequested = false
    @Volatile
    private var santaBubbleVisible = false
    private var lastEdgePeekSide = "none"
    private var lastNotifKey: String? = null
    private var screenReceiverRegistered = false

    private val reminderTickRunnable = object : Runnable {
        override fun run() {
            try {
                val dueList = KuroSkillsStore.pollDueReminders(this@KuroOverlayService)
                for (due in dueList) {
                    val skillId = due.optString("skillId", "")
                    val title = due.optString("title", "KuroCat 提醒")
                    val body = due.optString("body", "")
                    val cmd = JSONObject().apply {
                        put("type", "bubble-show")
                        put("skillId", skillId)
                        put("payload", JSONObject().apply {
                            put("skillId", skillId)
                            put("icon", due.optString("icon", "⏰"))
                            put("title", title)
                            put("sub", body)
                            put("actionLabel", "打开")
                            put("ttlMs", 10000)
                        })
                    }.toString()
                    KuroEventBus.postSkillStageCommand(cmd)
                }
            } catch (_: Throwable) {
            }
            mainHandler.postDelayed(this, 15_000L)
        }
    }

    private val screenStateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                Intent.ACTION_SCREEN_OFF -> updateDisplaySleeping(true)
                Intent.ACTION_SCREEN_ON -> {
                    if (isDeviceAwakeForOverlay()) {
                        updateDisplaySleeping(false)
                    }
                }
                Intent.ACTION_USER_PRESENT -> {
                    val pm = getSystemService(POWER_SERVICE) as? PowerManager
                    if (pm == null || pm.isInteractive) {
                        updateDisplaySleeping(false)
                    }
                }
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        KuroSkillsStore.init(this)
        KuroVisitManager.init(this)
        overlayVisitActive = KuroVisitManager.isInRoom()
        KuroEventBus.overlayVisitActive.set(overlayVisitActive)
        ensureNotificationChannel()
        startForegroundWithNotification()
        registerScreenStateReceiver()
        displaySleeping = !isDeviceAwakeForOverlay()
        KuroEventBus.register(this)
        mainHandler.postDelayed(reminderTickRunnable, 15_000L)
    }

    private fun registerScreenStateReceiver() {
        if (screenReceiverRegistered) return
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_USER_PRESENT)
        }
        try {
            ContextCompat.registerReceiver(
                this,
                screenStateReceiver,
                filter,
                ContextCompat.RECEIVER_NOT_EXPORTED
            )
            screenReceiverRegistered = true
        } catch (_: Throwable) {
            screenReceiverRegistered = false
        }
    }

    private fun unregisterScreenStateReceiver() {
        if (!screenReceiverRegistered) return
        screenReceiverRegistered = false
        try {
            unregisterReceiver(screenStateReceiver)
        } catch (_: Throwable) {
        }
    }

    private fun isDeviceAwakeForOverlay(): Boolean {
        val pm = getSystemService(POWER_SERVICE) as? PowerManager
        val km = getSystemService(KEYGUARD_SERVICE) as? KeyguardManager
        val interactive = pm?.isInteractive ?: true
        val locked = km?.isKeyguardLocked ?: false
        return interactive && !locked
    }

    private fun updateDisplaySleeping(sleeping: Boolean) {
        val next = sleeping || petHidden
        if (displaySleeping == next) return
        displaySleeping = next
        if (next) {
            evalJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(true);")
            webView?.onPause()
        } else {
            webView?.setBackgroundColor(Color.TRANSPARENT)
            webView?.onResume()
            webView?.resumeTimers()
            evalJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(false);")
            rootView?.post {
                if (!petHidden && !displaySleeping) {
                    applyOverlaySize()
                    syncSettingsToJs()
                    evalJs("window.KuroAndroid && window.KuroAndroid.resize();")
                }
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_TOGGLE_LOCK -> {
                val next = !KuroPrefs.isTouchThroughLocked(this)
                KuroPrefs.setTouchThroughLocked(this, next)
                applyOverlayWindowFlags()
                updateNotification()
                KuroEventBus.postSettingsChanged()
                return START_STICKY
            }
            ACTION_NEXT_SKIN -> {
                KuroPrefs.nextBreed(this)
                if (KuroPrefs.isVisitEnabled(this)) {
                    KuroVisitManager.updateProfile(this)
                }
                syncSettingsToJs()
                updateNotification()
                KuroEventBus.postSettingsChanged()
                return START_STICKY
            }
            ACTION_TOGGLE_VISIBLE -> {
                petHidden = !petHidden
                rootView?.visibility = if (petHidden) View.GONE else View.VISIBLE
                if (petHidden) {
                    if (overlayFishingActive) {
                        evalJs("window.KuroAndroid && window.KuroAndroid.stopFishing();")
                        overlayFishingActive = false
                        KuroEventBus.overlayFishingActive.set(false)
                    }
                    if (overlayCafeActive) {
                        evalJs("window.KuroAndroid && window.KuroAndroid.stopCafe();")
                        overlayCafeActive = false
                        KuroEventBus.overlayCafeActive.set(false)
                        KuroEventBus.postCafeStateChanged(false, "overlay")
                    }
                    interactiveDragRequested = false
                    displaySleeping = true
                    evalJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(true);")
                    evalJs("window.KuroAndroid && window.KuroAndroid.onTrimMemory(true);")
                    webView?.onPause()
                } else {
                    val awake = isDeviceAwakeForOverlay()
                    displaySleeping = !awake
                    if (awake) {
                        webView?.setBackgroundColor(Color.TRANSPARENT)
                        webView?.onResume()
                        webView?.resumeTimers()
                        evalJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(false);")
                    }
                    rootView?.post {
                        if (petHidden) return@post
                        applyOverlaySize()
                        syncSettingsToJs()
                        evalJs("window.KuroAndroid && window.KuroAndroid.resize();")
                        val roomJson = KuroVisitManager.getActiveRoomJson()
                        if (roomJson != null) {
                            overlayVisitActive = true
                            KuroEventBus.overlayVisitActive.set(true)
                            applyOverlaySize()
                            evalJs("window.KuroAndroid && window.KuroAndroid.setVisitRoom(true, ${JSONObject.quote(roomJson)});")
                        }
                    }
                }
                KuroEventBus.postOverlayHiddenChanged(petHidden)
                updateNotification()
                return START_STICKY
            }
            ACTION_RESET_POS -> {
                val (wPx, hPx) = computeOverlaySizePx()
                val (defaultX, defaultY) = computeDefaultOverlayPos(wPx, hPx)
                KuroPrefs.setOverlayPos(this, defaultX, defaultY)
                val root = rootView
                val lp = layoutParams
                if (root != null && lp != null) {
                    lp.x = defaultX
                    lp.y = defaultY
                    try {
                        windowManager.updateViewLayout(root, lp)
                    } catch (_: Throwable) {
                    }
                }
                return START_STICKY
            }
        }

        if (!Settings.canDrawOverlays(this)) {
            stopSelf()
            return START_NOT_STICKY
        }

        if (rootView == null) {
            attachOverlayWindow()
        } else {
            petHidden = false
            KuroEventBus.postOverlayHiddenChanged(false)
            rootView?.visibility = View.VISIBLE
            val awake = isDeviceAwakeForOverlay()
            displaySleeping = !awake
            if (awake) {
                webView?.setBackgroundColor(Color.TRANSPARENT)
                webView?.onResume()
                webView?.resumeTimers()
                evalJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(false);")
            }
            applyOverlayWindowFlags()
            applyOverlaySize()
            syncSettingsToJs()
            rootView?.post {
                if (!petHidden) {
                    applyOverlaySize()
                    evalJs("window.KuroAndroid && window.KuroAndroid.resize();")
                }
            }
            updateNotification()
        }
        KuroEventBus.postOverlayStateChanged(true)
        return START_STICKY
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val root = rootView ?: return
        val lp = layoutParams ?: return
        val dm = resources.displayMetrics
        val maxX = (dm.widthPixels - lp.width).coerceAtLeast(0)
        val maxY = (dm.heightPixels - lp.height).coerceAtLeast(0)
        val clampedX = lp.x.coerceIn(0, maxX)
        val clampedY = lp.y.coerceIn(0, maxY)
        if (clampedX != lp.x || clampedY != lp.y) {
            lp.x = clampedX
            lp.y = clampedY
            try {
                windowManager.updateViewLayout(root, lp)
            } catch (_: Throwable) {
            }
        }
    }

    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (!pageReady) return
        val severe = petHidden || level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND
        if (severe || level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE) {
            evalJs("window.KuroAndroid && window.KuroAndroid.onTrimMemory($severe);")
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacks(reminderTickRunnable)
        unregisterScreenStateReceiver()
        KuroEventBus.unregister(this)
        overlayFishingActive = false
        overlayCafeActive = false
        overlayPianoActive = false
        overlayTeaserWandActive = false
        overlayVisitActive = false
        interactiveDragRequested = false
        santaBubbleVisible = false
        KuroEventBus.overlayFishingActive.set(false)
        KuroEventBus.overlayCafeActive.set(false)
        KuroEventBus.overlayPianoActive.set(false)
        KuroEventBus.overlayTeaserWandActive.set(false)
        KuroEventBus.overlayVisitActive.set(false)
        KuroEventBus.postCafeStateChanged(false, "overlay")
        KuroEventBus.postPianoStateChanged("{\"active\":false}", "overlay")
        KuroEventBus.postTeaserWandStateChanged("{\"active\":false}", "overlay")
        KuroEventBus.postOverlayStateChanged(false)
        detachOverlayWindow()
        super.onDestroy()
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            val ch = NotificationChannel(
                CHANNEL_ID,
                KuroI18n.t(this, "notif_ch_name"),
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = KuroI18n.t(this@KuroOverlayService, "notif_ch_desc")
                setShowBadge(false)
            }
            nm.createNotificationChannel(ch)
        }
    }

    private fun buildNotification(): Notification {
        val openAppIntent = PendingIntent.getActivity(
            this,
            10,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val locked = KuroPrefs.isTouchThroughLocked(this)
        val lockPi = PendingIntent.getService(
            this,
            11,
            Intent(this, KuroOverlayService::class.java).setAction(ACTION_TOGGLE_LOCK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val skinPi = PendingIntent.getService(
            this,
            12,
            Intent(this, KuroOverlayService::class.java).setAction(ACTION_NEXT_SKIN),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val visPi = PendingIntent.getService(
            this,
            13,
            Intent(this, KuroOverlayService::class.java).setAction(ACTION_TOGGLE_VISIBLE),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val curBreed = KuroPrefs.getBreed(this)
        val builtInSkin = KuroPrefs.SKINS.find { it.id == curBreed }
        val skinLabel = if (builtInSkin != null) {
            "${builtInSkin.emoji} ${KuroI18n.skinName(this, builtInSkin.id)}"
        } else {
            val custom = KuroWardrobeStore.getSkinSummary(this, curBreed)
            if (custom != null) {
                "🎨 ${custom.name}"
            } else {
                "${KuroPrefs.SKINS[0].emoji} ${KuroI18n.skinName(this, KuroPrefs.SKINS[0].id)}"
            }
        }
        val statusText = when {
            petHidden -> KuroI18n.t(this, "notif_hidden")
            overlayFishingActive -> KuroI18n.t(this, "notif_fishing")
            overlayCafeActive -> KuroI18n.t(this, "notif_cafe")
            overlayVisitActive -> String.format(
                KuroI18n.t(this, "notif_visiting_fmt"),
                KuroVisitManager.getActivePeerNick().ifBlank { "KuroCat" }
            )
            locked -> KuroI18n.t(this, "notif_locked")
            else -> String.format(KuroI18n.t(this, "notif_active_fmt"), skinLabel)
        }

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_kurocat)
            .setContentTitle(KuroI18n.t(this, "notif_title"))
            .setContentText(statusText)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(openAppIntent)
            .addAction(0, KuroI18n.t(this, if (locked) "notif_unlock" else "notif_lock"), lockPi)
            .addAction(0, KuroI18n.t(this, "notif_skin"), skinPi)
            .addAction(0, KuroI18n.t(this, if (petHidden) "notif_show" else "notif_hide"), visPi)
            .build()
    }

    private fun currentNotifKey(): String {
        val locked = KuroPrefs.isTouchThroughLocked(this)
        val breed = KuroPrefs.getBreed(this)
        val lang = KuroI18n.resolveLocale(this)
        val peer = if (overlayVisitActive) KuroVisitManager.getActivePeerNick() else ""
        return "$petHidden|$overlayFishingActive|$overlayCafeActive|$overlayVisitActive|$peer|$locked|$breed|$lang"
    }

    private fun startForegroundWithNotification() {
        lastNotifKey = currentNotifKey()
        val notif = buildNotification()
        val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        } else {
            0
        }
        ServiceCompat.startForeground(this, NOTIF_ID, notif, fgsType)
    }

    private fun updateNotification() {
        val key = currentNotifKey()
        if (key == lastNotifKey) return
        lastNotifKey = key
        val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIF_ID, buildNotification())
    }

    private fun computeOverlaySizePx(): Pair<Int, Int> {
        val density = resources.displayMetrics.density
        val scale = KuroPrefs.getScale(this)
        val layout = KuroPrefs.getLayout(this)
        val baseWdp = when (layout) {
            "108" -> 270f
            "98" -> 240f
            else -> 210f
        }
        val baseHdp = when (layout) {
            "108" -> 228f
            "98" -> 225f
            else -> 220f
        }
        var w = (baseWdp * scale * density).roundToInt().coerceAtLeast((90 * density).roundToInt())
        var h = (baseHdp * scale * density).roundToInt().coerceAtLeast((95 * density).roundToInt())
        if (overlayFishingActive) {
            w = w.coerceAtLeast((220 * density).roundToInt())
            h = h.coerceAtLeast((235 * density).roundToInt())
        }
        if (overlayCafeActive) {
            w = w.coerceAtLeast((260 * density).roundToInt())
            h = h.coerceAtLeast((275 * density).roundToInt())
        }
        if (overlayPianoActive) {
            w = w.coerceAtLeast((265 * density).roundToInt())
            h = h.coerceAtLeast((265 * density).roundToInt())
        }
        if (overlayTeaserWandActive) {
            w = w.coerceAtLeast((255 * density).roundToInt())
            h = h.coerceAtLeast((255 * density).roundToInt())
        }
        if (overlayVisitActive && !overlayInteractiveActive) {
            val dm = resources.displayMetrics
            val maxW = (dm.widthPixels - (12 * density).roundToInt()).coerceAtLeast(w)
            w = (w * 1.72f).roundToInt().coerceAtMost(maxW)
        }
        return w to h
    }

    private fun computeDefaultOverlayPos(wPx: Int, hPx: Int): Pair<Int, Int> {
        val dm = resources.displayMetrics
        val defaultX = (dm.widthPixels - wPx - (12 * dm.density).roundToInt()).coerceAtLeast(0)
        val defaultY = (dm.heightPixels - hPx - (160 * dm.density).roundToInt()).coerceAtLeast(0)
        return defaultX to defaultY
    }

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    private fun attachOverlayWindow() {
        val dm = resources.displayMetrics
        val (wPx, hPx) = computeOverlaySizePx()
        val (defaultX, defaultY) = computeDefaultOverlayPos(wPx, hPx)
        val initX = KuroPrefs.getOverlayX(this, defaultX).coerceIn(0, (dm.widthPixels - wPx).coerceAtLeast(0))
        val initY = KuroPrefs.getOverlayY(this, defaultY).coerceIn(0, (dm.heightPixels - hPx).coerceAtLeast(0))

        val locked = KuroPrefs.isTouchThroughLocked(this)
        var wmFlags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        if (locked) {
            wmFlags = wmFlags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        }

        val lp = WindowManager.LayoutParams(
            wPx,
            hPx,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            wmFlags,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = initX
            y = initY
        }
        layoutParams = lp

        val dragSlop = 10f * dm.density
        var downRawX = 0f
        var downRawY = 0f
        var prevRawX = 0f
        var startX = 0
        var startY = 0
        var dragging = false
        var lastTapAt = 0L
        var lastDragVelMs = 0L

        val container = object : FrameLayout(this) {
            override fun onInterceptTouchEvent(ev: MotionEvent?): Boolean {
                if (!overlayInteractiveActive) return true
                if (ev == null) return false
                val curLp = this@KuroOverlayService.layoutParams ?: return false
                when (ev.actionMasked) {
                    MotionEvent.ACTION_DOWN -> {
                        KuroEventBus.markPetTouchDown()
                        downRawX = ev.rawX
                        downRawY = ev.rawY
                        prevRawX = ev.rawX
                        startX = curLp.x
                        startY = curLp.y
                        dragging = false
                        interactiveDragRequested = false
                        return false
                    }
                    MotionEvent.ACTION_MOVE -> {
                        if (interactiveDragRequested) {
                            interactiveDragRequested = false
                            dragging = true
                            downRawX = ev.rawX
                            downRawY = ev.rawY
                            prevRawX = ev.rawX
                            startX = curLp.x
                            startY = curLp.y
                            return true
                        }
                        return false
                    }
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                        interactiveDragRequested = false
                        return false
                    }
                }
                return false
            }
        }.apply {
            setBackgroundColor(Color.TRANSPARENT)
        }

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .addPathHandler("/plaza/", KuroWardrobeStore.createPathHandler(this))
            .build()

        val wv = WebView(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            overScrollMode = View.OVER_SCROLL_NEVER
            isHorizontalScrollBarEnabled = false
            isVerticalScrollBarEnabled = false
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            addJavascriptInterface(object {
                @JavascriptInterface
                fun onMemoryTrimHint() {
                    post { clearCache(false) }
                }

                @JavascriptInterface
                fun getFishingStateJson(): String =
                    KuroPrefs.fishingStateToJson(
                        KuroPrefs.getFishingState(this@KuroOverlayService),
                        forceInactive = !overlayFishingActive
                    ).toString()

                @JavascriptInterface
                fun getKnittingStateJson(): String =
                    KuroPrefs.knittingStateToJson(
                        KuroPrefs.getKnittingState(this@KuroOverlayService)
                    ).toString()

                @JavascriptInterface
                fun onFishingStateChanged(json: String) {
                    post {
                        val st = KuroPrefs.mergeFishingStateFromJson(this@KuroOverlayService, json)
                        val prevActive = overlayFishingActive
                        overlayFishingActive = st.active
                        KuroEventBus.overlayFishingActive.set(st.active)
                        if (!st.active) {
                            interactiveDragRequested = false
                        }
                        if (prevActive != st.active) {
                            applyOverlaySize()
                            updateNotification()
                        }
                        KuroEventBus.postFishingStateChanged(st, "overlay")
                    }
                }

                @JavascriptInterface
                fun onFishingDragRequested() {
                    if (overlayInteractiveActive) {
                        interactiveDragRequested = true
                    }
                }

                @JavascriptInterface
                fun onInteractiveDragRequested() {
                    if (overlayInteractiveActive) {
                        interactiveDragRequested = true
                    }
                }

                @JavascriptInterface
                fun onCafeStateChanged(active: Boolean) {
                    post {
                        val prev = overlayCafeActive
                        overlayCafeActive = active
                        KuroEventBus.overlayCafeActive.set(active)
                        if (!active) {
                            interactiveDragRequested = false
                        }
                        if (prev != active) {
                            applyOverlaySize()
                            updateNotification()
                        }
                        KuroEventBus.postCafeStateChanged(active, "overlay")
                    }
                }

                @JavascriptInterface
                fun onVisitHostAppearance(json: String) {
                    KuroVisitManager.updateHostAppearance(json)
                }

                @JavascriptInterface
                fun onVisitGuestTap(zone: String) {
                    when (zone) {
                        "boop" -> KuroVisitManager.sendBoop()
                        "tail" -> KuroVisitManager.sendTail()
                        else -> KuroVisitManager.sendPet("head")
                    }
                }

                @JavascriptInterface
                fun onKnittingStateChanged(json: String) {
                    post {
                        val next = KuroPrefs.mergeKnittingStateFromJson(this@KuroOverlayService, json)
                        KuroEventBus.postKnittingStateChanged(next, "overlay")
                    }
                }

                @JavascriptInterface
                fun onSantaBubbleVisible(visible: Boolean) {
                    santaBubbleVisible = visible
                }

                @JavascriptInterface
                fun onSkillSnapshotResult(reqId: String, dataUrl: String) {
                    val ok = dataUrl.startsWith("data:image/")
                    KuroEventBus.postSkillSnapshotResult(reqId, ok, if (ok) dataUrl else "capture_failed")
                }

                @JavascriptInterface
                fun onOpenSkillRequested(skillId: String) {
                    val clean = skillId.trim()
                    if (clean.isEmpty()) return
                    post {
                        try {
                            startActivity(
                                Intent(this@KuroOverlayService, KuroSkillActivity::class.java)
                                    .putExtra(KuroSkillActivity.EXTRA_SKILL_ID, clean)
                                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            )
                        } catch (_: Throwable) {
                        }
                    }
                }

                @JavascriptInterface
                fun onSkillDockAction(skillId: String, actionId: String) {
                    val clean = skillId.trim()
                    if (clean.isEmpty()) return
                    post {
                        try {
                            startActivity(
                                Intent(this@KuroOverlayService, KuroSkillActivity::class.java)
                                    .putExtra(KuroSkillActivity.EXTRA_SKILL_ID, clean)
                                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            )
                        } catch (_: Throwable) {
                        }
                    }
                }

                @JavascriptInterface
                fun onFishCaught(json: String) {
                    KuroAquariumStore.recordFishCatch(this@KuroOverlayService, json)
                }

                @JavascriptInterface
                fun onPianoStateChanged(json: String) {
                    post {
                        val obj = runCatching { JSONObject(json) }.getOrNull()
                        val active = obj?.optBoolean("active", false) ?: false
                        if (obj != null && active) {
                            obj.optString("mode", "").takeIf { it.isNotBlank() }?.let { KuroPrefs.setPianoMode(this@KuroOverlayService, it) }
                            obj.optString("attire", "").takeIf { it.isNotBlank() }?.let { KuroPrefs.setPianoAttire(this@KuroOverlayService, it) }
                            obj.optString("finish", "").takeIf { it.isNotBlank() }?.let { KuroPrefs.setPianoFinish(this@KuroOverlayService, it) }
                        }
                        val prev = overlayPianoActive
                        overlayPianoActive = active
                        KuroEventBus.overlayPianoActive.set(active)
                        if (!active) interactiveDragRequested = false
                        if (prev != active) {
                            applyOverlaySize()
                            updateNotification()
                        }
                        KuroEventBus.postPianoStateChanged(json, "overlay")
                    }
                }

                @JavascriptInterface
                fun onTeaserWandStateChanged(json: String) {
                    post {
                        val active = runCatching { JSONObject(json).optBoolean("active", false) }.getOrDefault(false)
                        val prev = overlayTeaserWandActive
                        overlayTeaserWandActive = active
                        KuroEventBus.overlayTeaserWandActive.set(active)
                        if (!active) interactiveDragRequested = false
                        if (prev != active) {
                            applyOverlaySize()
                            updateNotification()
                        }
                        KuroEventBus.postTeaserWandStateChanged(json, "overlay")
                    }
                }
            }, "KuroAndroidHost")
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? = assetLoader.shouldInterceptRequest(request.url)

                override fun onPageFinished(view: WebView?, url: String?) {
                    if (view !== webView) return
                    pageReady = true
                    android.util.Log.i("KuroCat", "overlayWebViewReady url=$url")
                    view?.setBackgroundColor(Color.TRANSPARENT)
                    view?.onResume()
                    view?.resumeTimers()
                    syncSettingsToJs()
                    val roomJson = KuroVisitManager.getActiveRoomJson()
                    if (roomJson != null) {
                        overlayVisitActive = true
                        KuroEventBus.overlayVisitActive.set(true)
                        applyOverlaySize()
                        updateNotification()
                        evalJs("window.KuroAndroid && window.KuroAndroid.setVisitRoom(true, ${JSONObject.quote(roomJson)});")
                    }
                    KuroEventBus.activeSkillDockCmdJson?.let { dockCmd ->
                        evalJs("window.KuroAndroid && window.KuroAndroid.handleSkillCommand(${JSONObject.quote(dockCmd)});")
                    }
                    updateOverlayEdgePeekState(applyFinal = true)
                    val shouldSleep = petHidden || !isDeviceAwakeForOverlay()
                    displaySleeping = shouldSleep
                    if (shouldSleep) {
                        evalJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(true);")
                        webView?.onPause()
                    } else {
                        evalJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(false);")
                        rootView?.post {
                            if (!petHidden && !displaySleeping) {
                                evalJs("window.KuroAndroid && window.KuroAndroid.resize();")
                            }
                        }
                    }
                }

                override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                    android.util.Log.w(
                        "KuroCat",
                        "overlayWebView render process gone (didCrash=${detail?.didCrash()}), recreating cleanly"
                    )
                    detachOverlayWindow()
                    if (Settings.canDrawOverlays(this@KuroOverlayService)) {
                        mainHandler.postDelayed({
                            if (rootView == null && KuroEventBus.overlayRunning.get() && Settings.canDrawOverlays(this@KuroOverlayService)) {
                                attachOverlayWindow()
                            }
                        }, 180L)
                    }
                    return true
                }
            }
            loadUrl("https://appassets.androidplatform.net/assets/web/android-web.html")
        }

        container.addView(
            wv,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )

        container.setOnTouchListener { _, ev ->
            val curLp = layoutParams ?: return@setOnTouchListener false
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    KuroEventBus.markPetTouchDown()
                    downRawX = ev.rawX
                    downRawY = ev.rawY
                    prevRawX = ev.rawX
                    startX = curLp.x
                    startY = curLp.y
                    dragging = false
                    lastDragVelMs = 0L
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = ev.rawX - downRawX
                    val dy = ev.rawY - downRawY
                    if (!dragging && (abs(dx) > dragSlop || abs(dy) > dragSlop)) {
                        dragging = true
                        prevRawX = ev.rawX
                        lastDragVelMs = 0L
                        if (!overlayInteractiveActive) {
                            evalJs("window.KuroAndroid && window.KuroAndroid.setDragging(true, 0);")
                        }
                    }
                    if (dragging) {
                        val metrics = resources.displayMetrics
                        val maxX = (metrics.widthPixels - curLp.width).coerceAtLeast(0)
                        val maxY = (metrics.heightPixels - curLp.height).coerceAtLeast(0)
                        curLp.x = (startX + dx).roundToInt().coerceIn(0, maxX)
                        curLp.y = (startY + dy).roundToInt().coerceIn(0, maxY)
                        try {
                            windowManager.updateViewLayout(container, curLp)
                        } catch (_: Throwable) {
                        }
                        KuroEventBus.overlayBounds = intArrayOf(curLp.x, curLp.y, curLp.width, curLp.height)
                        if (!overlayInteractiveActive) {
                            updateOverlayEdgePeekState(applyFinal = false)
                            val nowMs = SystemClock.uptimeMillis()
                            if (nowMs - lastDragVelMs >= 20L) {
                                val vx = ((ev.rawX - prevRawX) / metrics.widthPixels.coerceAtLeast(1)) * 68f
                                prevRawX = ev.rawX
                                lastDragVelMs = nowMs
                                if (vx.isFinite()) {
                                    evalJs("window.KuroAndroid && window.KuroAndroid.updateDragVelocity($vx);")
                                }
                            }
                        }
                    }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (dragging) {
                        dragging = false
                        interactiveDragRequested = false
                        if (!overlayInteractiveActive) {
                            evalJs("window.KuroAndroid && window.KuroAndroid.setDragging(false, 0);")
                            updateOverlayEdgePeekState(applyFinal = true)
                        }
                        KuroPrefs.setOverlayPos(this@KuroOverlayService, curLp.x, curLp.y)
                        KuroEventBus.overlayBounds = intArrayOf(curLp.x, curLp.y, curLp.width, curLp.height)
                    } else if (!overlayInteractiveActive) {
                        val now = System.currentTimeMillis()
                        if (now - lastTapAt < 340L) {
                            lastTapAt = 0L
                            // Double-tap opens settings panel
                            startActivity(
                                Intent(this@KuroOverlayService, MainActivity::class.java)
                                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            )
                        } else {
                            lastTapAt = now
                            // Single tap dispatches zone-aware tapAt(nx, ny)
                            val nx = (ev.x / container.width.coerceAtLeast(1)).coerceIn(0f, 1f)
                            val ny = (ev.y / container.height.coerceAtLeast(1)).coerceIn(0f, 1f)
                            evalJs("window.KuroAndroid && window.KuroAndroid.tapAt($nx, $ny);")
                        }
                    }
                    true
                }
                MotionEvent.ACTION_CANCEL -> {
                    if (dragging) {
                        dragging = false
                        interactiveDragRequested = false
                        if (!overlayInteractiveActive) {
                            evalJs("window.KuroAndroid && window.KuroAndroid.setDragging(false, 0);")
                            updateOverlayEdgePeekState(applyFinal = true)
                        }
                        KuroPrefs.setOverlayPos(this@KuroOverlayService, curLp.x, curLp.y)
                        KuroEventBus.overlayBounds = intArrayOf(curLp.x, curLp.y, curLp.width, curLp.height)
                    }
                    true
                }
                else -> false
            }
        }

        rootView = container
        webView = wv
        windowManager.addView(container, lp)
        KuroEventBus.overlayBounds = intArrayOf(lp.x, lp.y, lp.width, lp.height)
    }

    private fun updateOverlayEdgePeekState(applyFinal: Boolean) {
        val lp = layoutParams ?: return
        val enabled = KuroPrefs.isEdgePeekEnabled(this) && !overlayInteractiveActive && !overlayVisitActive
        val metrics = resources.displayMetrics
        val threshold = (10 * metrics.density).roundToInt()
        val maxX = (metrics.widthPixels - lp.width).coerceAtLeast(0)
        val side = when {
            !enabled -> "none"
            lp.x <= threshold -> "left"
            lp.x >= (maxX - threshold).coerceAtLeast(0) -> "right"
            else -> "none"
        }
        if (applyFinal) {
            if (side != lastEdgePeekSide) {
                lastEdgePeekSide = side
            }
            evalJs("window.KuroAndroid && window.KuroAndroid.setEdgePeek(${JSONObject.quote(side)});")
        } else if (side != lastEdgePeekSide) {
            lastEdgePeekSide = side
            evalJs("window.KuroAndroid && window.KuroAndroid.setEdgePeekPreview && window.KuroAndroid.setEdgePeekPreview(${JSONObject.quote(side)});")
        }
    }

    private fun detachOverlayWindow() {
        pageReady = false
        santaBubbleVisible = false
        val root = rootView
        val wv = webView
        rootView = null
        webView = null
        layoutParams = null
        if (wv != null) {
            try {
                // Release WebGL2 & rAF loop cleanly BEFORE detaching/destroying WebView so
                // Chromium's shared GPU thread never stalls on rapid Stop -> Start!
                wv.evaluateJavascript("window.KuroAndroid && window.KuroAndroid.onTrimMemory(true);", null)
            } catch (_: Throwable) {
            }
        }
        if (root != null) {
            try {
                root.removeAllViews()
            } catch (_: Throwable) {
            }
            try {
                windowManager.removeViewImmediate(root)
            } catch (_: Throwable) {
                try {
                    windowManager.removeView(root)
                } catch (_: Throwable) {
                }
            }
        }
        if (wv != null) {
            try {
                wv.removeJavascriptInterface("KuroAndroidHost")
                wv.webViewClient = WebViewClient()
                wv.stopLoading()
                wv.loadUrl("about:blank")
                wv.onPause()
            } catch (_: Throwable) {
            }
            mainHandler.postDelayed({
                try {
                    wv.destroy()
                } catch (_: Throwable) {
                }
            }, 80L)
        }
    }

    private fun applyOverlayWindowFlags() {
        val root = rootView ?: return
        val lp = layoutParams ?: return
        val locked = KuroPrefs.isTouchThroughLocked(this)
        val base = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        lp.flags = if (locked) base or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE else base
        try {
            windowManager.updateViewLayout(root, lp)
        } catch (_: Throwable) {
        }
    }

    private fun applyOverlaySize() {
        val root = rootView ?: return
        val lp = layoutParams ?: return
        val (wPx, hPx) = computeOverlaySizePx()
        if (lp.width != wPx || lp.height != hPx) {
            val dm = resources.displayMetrics
            lp.width = wPx
            lp.height = hPx
            lp.x = lp.x.coerceIn(0, (dm.widthPixels - wPx).coerceAtLeast(0))
            lp.y = lp.y.coerceIn(0, (dm.heightPixels - hPx).coerceAtLeast(0))
            try {
                windowManager.updateViewLayout(root, lp)
            } catch (_: Throwable) {
            }
            evalJs("window.KuroAndroid && window.KuroAndroid.resize();")
        }
    }

    private fun evalJs(script: String) {
        if (!pageReady) return
        webView?.evaluateJavascript(script, null)
    }

    private fun syncSettingsToJs() {
        val json = KuroPrefs.toJsJson(
            ctx = this,
            privacyActive = KuroEventBus.privacyActive.get(),
            audioMuted = false,
            hostRole = "overlay",
            countTypingKeys = true
        )
        val escaped = JSONObject.quote(json)
        evalJs("window.KuroAndroid && window.KuroAndroid.setSettings($escaped);")
    }

    private fun syncFishingStateToJs(state: KuroFishingState) {
        val json = KuroPrefs.fishingStateToJson(state, forceInactive = !overlayFishingActive).toString()
        val escaped = JSONObject.quote(json)
        evalJs("window.KuroAndroid && window.KuroAndroid.syncFishingState($escaped);")
    }

    private fun syncKnittingStateToJs(state: KuroKnittingState) {
        val json = KuroPrefs.knittingStateToJson(state).toString()
        val escaped = JSONObject.quote(json)
        evalJs("window.KuroAndroid && window.KuroAndroid.syncKnittingState($escaped);")
    }

    override fun onTypingBurst(count: Int, kind: String) {
        if (petHidden || displaySleeping) return
        val safeKind = JSONObject.quote(kind)
        evalJs("window.KuroAndroid && window.KuroAndroid.onTypingBurst($count, $safeKind);")
    }

    override fun onHardwareKey(vk: Int, isDown: Boolean, repeat: Boolean) {
        if (petHidden || displaySleeping) return
        if (isDown) {
            evalJs("window.KuroAndroid && window.KuroAndroid.onKeyDown($vk, $repeat);")
        } else {
            evalJs("window.KuroAndroid && window.KuroAndroid.onKeyUp($vk);")
        }
    }

    override fun onGamepadState(json: String) {
        if (petHidden || displaySleeping) return
        val escaped = JSONObject.quote(json)
        evalJs("window.KuroAndroid && window.KuroAndroid.onGamepadState($escaped);")
    }

    override fun onScreenTap(nx: Float, ny: Float) {
        if (petHidden || displaySleeping) return
        evalJs("window.KuroAndroid && window.KuroAndroid.onScreenTap($nx, $ny, false);")
    }

    override fun onPrivacyChanged(active: Boolean) {
        val effective = active && KuroPrefs.isPrivacyGuardEnabled(this)
        evalJs("window.KuroAndroid && window.KuroAndroid.setPrivacyMode($effective);")
    }

    override fun onPrivacyTyping() {
        if (KuroPrefs.isPrivacyGuardEnabled(this)) {
            evalJs("window.KuroAndroid && window.KuroAndroid.onPrivacyTyping();")
        }
    }

    override fun onSettingsChanged() {
        applyOverlayWindowFlags()
        applyOverlaySize()
        syncSettingsToJs()
        updateNotification()
    }

    override fun onFishingStateChanged(state: KuroFishingState, source: String) {
        if (source != "overlay") {
            syncFishingStateToJs(state)
        }
    }

    override fun onKnittingStateChanged(state: KuroKnittingState, source: String) {
        if (source != "overlay") {
            syncKnittingStateToJs(state)
        }
    }

    override fun onOverlayKnittingCommand(action: String, arg: String?) {
        when (action) {
            "toggle-santa-hat" -> {
                val wear = arg == "true"
                evalJs("window.KuroAndroid && window.KuroAndroid.setWearSantaHat($wear);")
            }
            "toggle-christmas-scarf" -> {
                val wear = arg == "true"
                evalJs("window.KuroAndroid && window.KuroAndroid.setWearChristmasScarf($wear);")
            }
            "dismiss-santa-bubble" -> {
                evalJs("window.KuroAndroid && window.KuroAndroid.dismissSantaHatBubble();")
            }
        }
    }

    override fun onOverlayCafeCommand(action: String, arg: String?) {
        when (action) {
            "start" -> {
                if (petHidden) return
                evalJs("window.KuroAndroid && window.KuroAndroid.startCafe();")
            }
            "stop" -> {
                evalJs("window.KuroAndroid && window.KuroAndroid.stopCafe();")
            }
        }
    }

    override fun onWardrobeChanged() {
        syncSettingsToJs()
        updateNotification()
    }

    override fun onVisitRoomChanged(active: Boolean, roomJson: String?) {
        val prev = overlayVisitActive
        overlayVisitActive = active
        KuroEventBus.overlayVisitActive.set(active)
        if (prev != active) {
            applyOverlaySize()
            updateNotification()
        }
        val arg = if (active && roomJson != null) JSONObject.quote(roomJson) else "null"
        evalJs("window.KuroAndroid && window.KuroAndroid.setVisitRoom($active, $arg);")
    }

    override fun onVisitRelayMessage(msgJson: String) {
        if (petHidden || displaySleeping) return
        evalJs("window.KuroAndroid && window.KuroAndroid.onVisitRelay(${JSONObject.quote(msgJson)});")
    }

    override fun onOverlayFishingCommand(action: String, arg: String?) {
        when (action) {
            "start" -> {
                if (petHidden) return
                evalJs("window.KuroAndroid && window.KuroAndroid.startFishing();")
            }
            "stop" -> {
                evalJs("window.KuroAndroid && window.KuroAndroid.stopFishing();")
            }
            "set-rule-mode" -> {
                val safe = JSONObject.quote(if (arg == "focus") "focus" else "casual")
                evalJs("window.KuroAndroid && window.KuroAndroid.setFishingRuleMode($safe);")
            }
            "set-play-mode" -> {
                val safe = JSONObject.quote(if (arg == "manual") "manual" else "companion")
                evalJs("window.KuroAndroid && window.KuroAndroid.setFishingPlayMode($safe);")
            }
            "set-typing-count" -> {
                val enabled = arg == "true"
                evalJs("window.KuroAndroid && window.KuroAndroid.setFishingTypingCount($enabled);")
            }
            "toggle-crown" -> {
                val wear = arg == "true"
                evalJs("window.KuroAndroid && window.KuroAndroid.setWearCrown($wear);")
            }
            "toggle-diamond-crown" -> {
                val wear = arg == "true"
                evalJs("window.KuroAndroid && window.KuroAndroid.setWearDiamondCrown($wear);")
            }
            "toggle-twin-crown" -> {
                val wear = arg == "true"
                evalJs("window.KuroAndroid && window.KuroAndroid.setWearTwinCrown($wear);")
            }
            "toggle-gold-rod" -> {
                val use = arg == "true"
                evalJs("window.KuroAndroid && window.KuroAndroid.setUseGoldRod($use);")
            }
            "toggle-diamond-rod" -> {
                val use = arg == "true"
                evalJs("window.KuroAndroid && window.KuroAndroid.setUseDiamondRod($use);")
            }
        }
    }

    override fun onSkillStageCommand(cmdJson: String) {
        if (petHidden) return
        evalJs("window.KuroAndroid && window.KuroAndroid.handleSkillCommand(${JSONObject.quote(cmdJson)});")
    }

    override fun onSkillSnapshotRequested(reqId: String, optionsJson: String) {
        if (petHidden || !pageReady || displaySleeping) return
        evalJs("window.KuroAndroid && window.KuroAndroid.captureSkillSnapshot(${JSONObject.quote(reqId)}, ${JSONObject.quote(optionsJson)});")
    }

    override fun onOverlayPianoCommand(action: String, arg: String?) {
        when (action) {
            "start" -> {
                if (petHidden) return
                val opts = arg ?: JSONObject().apply {
                    put("mode", KuroPrefs.getPianoMode(this@KuroOverlayService))
                    put("attire", KuroPrefs.getPianoAttire(this@KuroOverlayService))
                    put("finish", KuroPrefs.getPianoFinish(this@KuroOverlayService))
                }.toString()
                evalJs("window.KuroAndroid && window.KuroAndroid.setPianoActive(true, ${JSONObject.quote(opts)});")
            }
            "stop" -> {
                evalJs("window.KuroAndroid && window.KuroAndroid.setPianoActive(false);")
            }
            else -> {
                val safeAct = JSONObject.quote(action)
                val safeArg = if (arg != null) JSONObject.quote(arg) else "undefined"
                evalJs("window.KuroAndroid && window.KuroAndroid.pianoAction($safeAct, $safeArg);")
            }
        }
    }

    override fun onOverlayTeaserWandCommand(action: String, arg: String?) {
        when (action) {
            "start" -> {
                if (petHidden) return
                val hideHud = KuroPrefs.isTeaserWandHideHud(this)
                evalJs("window.KuroAndroid && window.KuroAndroid.setTeaserWandActive(true, $hideHud);")
            }
            "stop" -> {
                evalJs("window.KuroAndroid && window.KuroAndroid.setTeaserWandActive(false);")
            }
            "hide-hud" -> {
                val hideHud = arg == "true"
                if (overlayTeaserWandActive) {
                    evalJs("window.KuroAndroid && window.KuroAndroid.setTeaserWandActive(true, $hideHud);")
                }
            }
        }
    }
}
