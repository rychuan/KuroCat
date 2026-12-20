package com.kurocat.pet

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentCallbacks2
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
import android.text.Editable
import android.text.InputFilter
import android.text.InputType
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.SwitchCompat
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.roundToInt

class MainActivity : AppCompatActivity(), KuroPetListener {

    private var previewWebView: WebView? = null
    private var previewReady = false
    private var previewTreatActive = false
    private var previewFishingActive = false
    private var previewCafeActive = false
    private var previewPianoActive = false
    private var previewTeaserWandActive = false
    private var previewVisitActive = false
    private var treatSessionId = 0
    private var plazaImporting = false
    private var skillImporting = false
    private var incomingSkillInviteDialog: AlertDialog? = null
    private var lastNameTagBreedId: String? = null
    private var currentIncomingKnockFromUid: String? = null
    private var incomingKnockDialog: AlertDialog? = null
    private var lastDialogKnockFromUid: String? = null
    private var lastOverlayToggleAtMs: Long = 0L
    private var currentInRoomFriendState: String = "none"
    private var currentMyVisitUid: String = ""

    private lateinit var mainScrollView: ScrollView
    private lateinit var previewCardView: FrameLayout
    private lateinit var previewBadge: TextView
    private lateinit var overlayStatusBadge: TextView
    private lateinit var overlayPermBtn: TextView
    private lateinit var a11yStatusBadge: TextView
    private lateinit var a11yPermBtn: TextView
    private lateinit var mainToggleBtn: TextView
    private lateinit var scaleValueText: TextView
    private lateinit var scaleSeekBar: SeekBar
    private lateinit var opacityValueText: TextView
    private lateinit var opacitySeekBar: SeekBar
    private lateinit var swHandover: SwitchCompat
    private lateinit var swTouchThrough: SwitchCompat
    private lateinit var swPrivacy: SwitchCompat
    private lateinit var swBubbles: SwitchCompat
    private lateinit var swShowMouse: SwitchCompat
    private lateinit var swMasterMute: SwitchCompat
    private lateinit var volumeValueText: TextView
    private lateinit var volumeSeekBar: SeekBar
    private lateinit var swSound: SwitchCompat
    private lateinit var swIdlePurr: SwitchCompat
    private lateinit var swTypingSound: SwitchCompat
    private lateinit var swHeadphones: SwitchCompat
    private lateinit var swTablet: SwitchCompat
    private lateinit var swNightLamp: SwitchCompat
    private lateinit var swEdgePeek: SwitchCompat
    private lateinit var swFpsEco: SwitchCompat
    private lateinit var importedSkinsSection: LinearLayout
    private lateinit var importedSkinsRow: LinearLayout
    private lateinit var plazaCodeInput: EditText
    private lateinit var btnPlazaImport: TextView
    private lateinit var importedAccSection: LinearLayout
    private lateinit var importedAccRow: LinearLayout
    private lateinit var collarLabelView: TextView
    private lateinit var collarRowView: LinearLayout
    private lateinit var nameTagContainer: LinearLayout
    private lateinit var swNameTag: SwitchCompat
    private lateinit var nameTagEditorBox: LinearLayout
    private lateinit var nameTagInput: EditText
    private val nameTagMaterialButtons = mutableMapOf<String, TextView>()
    private lateinit var crownContainer: LinearLayout
    private lateinit var swWearCrown: SwitchCompat
    private lateinit var diamondCrownContainer: LinearLayout
    private lateinit var swWearDiamondCrown: SwitchCompat
    private lateinit var twinCrownContainer: LinearLayout
    private lateinit var swWearTwinCrown: SwitchCompat
    private lateinit var santaHatContainer: LinearLayout
    private lateinit var swWearSantaHat: SwitchCompat
    private lateinit var christmasScarfContainer: LinearLayout
    private lateinit var swWearChristmasScarf: SwitchCompat
    private lateinit var fishingCastsBadge: TextView
    private lateinit var fishingLuckyBadge: TextView
    private lateinit var btnFishingToggle: TextView
    private lateinit var btnFishRuleCasual: TextView
    private lateinit var btnFishRuleFocus: TextView
    private lateinit var fishingRuleHintText: TextView
    private lateinit var btnFishModeAuto: TextView
    private lateinit var btnFishModeManual: TextView
    private lateinit var fishingTypingProgText: TextView
    private lateinit var goldRodContainer: LinearLayout
    private lateinit var swUseGoldRod: SwitchCompat
    private lateinit var diamondRodContainer: LinearLayout
    private lateinit var swUseDiamondRod: SwitchCompat
    private lateinit var dexChickenPill: TextView
    private lateinit var dexSalmonPill: TextView
    private lateinit var dexLobsterPill: TextView
    private lateinit var dexCrownPill: TextView
    private lateinit var dexDiamondCrownPill: TextView
    private lateinit var dexTwinCrownPill: TextView
    private lateinit var btnAquariumOpen: TextView
    private lateinit var btnCafeToggle: TextView
    private lateinit var btnPianoToggle: TextView
    private lateinit var btnPianoModeAuto: TextView
    private lateinit var btnPianoModeTyping: TextView
    private lateinit var swPianoPrivacy: SwitchCompat
    private lateinit var btnWandToggle: TextView
    private lateinit var swWandHideHud: SwitchCompat
    private lateinit var skillCodeInput: EditText
    private lateinit var btnSkillInstall: TextView
    private lateinit var btnSkillCheckUpdates: TextView
    private lateinit var btnSkillUpdateAll: TextView
    private lateinit var skillsStatusText: TextView
    private lateinit var skillsListContainer: LinearLayout

    private lateinit var swVisitEnable: SwitchCompat
    private lateinit var visitStatusBadge: TextView
    private lateinit var visitMyUidText: TextView
    private lateinit var visitNickInput: EditText
    private val visitDoorButtons = mutableMapOf<String, TextView>()
    private lateinit var btnMatchAny: TextView
    private lateinit var btnMatchChill: TextView
    private lateinit var btnMatchCancel: TextView
    private lateinit var visitMatchingText: TextView
    private lateinit var visitTargetUidInput: EditText
    private lateinit var btnVisitCancelKnock: TextView
    private lateinit var visitNoticeText: TextView
    private lateinit var visitIncomingKnockBox: LinearLayout
    private lateinit var visitIncomingKnockTitle: TextView
    private lateinit var btnVisitAcceptKnock: TextView
    private lateinit var btnVisitDeclineKnock: TextView
    private lateinit var visitFriendReqsContainer: LinearLayout
    private lateinit var visitFriendsContainer: LinearLayout
    private lateinit var visitActiveRoomBox: LinearLayout
    private lateinit var visitRoomHeaderText: TextView
    private lateinit var visitFreeChatRow: LinearLayout
    private lateinit var visitChatInput: EditText
    private lateinit var btnVisitReqFriend: TextView
    private val visitPropButtons = mutableMapOf<String, TextView>()

    private val skinButtons = mutableMapOf<String, TextView>()
    private val langButtons = mutableMapOf<String, TextView>()
    private val collarButtons = mutableMapOf<String, TextView>()
    private val treatFlavorButtons = mutableMapOf<String, TextView>()
    private lateinit var btnTreatToggle: TextView
    private lateinit var btnRender3d: TextView
    private lateinit var btnRender3dFlat: TextView
    private lateinit var btnRender2d: TextView
    private lateinit var btnLayout65: TextView
    private lateinit var btnLayout98: TextView
    private lateinit var btnLayout108: TextView
    private lateinit var btnLayoutMac: TextView
    private lateinit var btnOrientCat: TextView
    private lateinit var btnOrientViewer: TextView
    private lateinit var btnTailSmart: TextView
    private lateinit var btnTailEdge: TextView
    private lateinit var btnTailOff: TextView
    private lateinit var btnGpAuto: TextView
    private lateinit var btnGpOn: TextView
    private lateinit var btnGpOff: TextView

    private var inAppPrivacyActive = false
    private var updatingUi = false
    private var localGpButtons = 0
    private var localGpLx = 0f
    private var localGpLy = 0f
    private var localGpRx = 0f
    private var localGpRy = 0f
    private var localGpLt = 0f
    private var localGpRt = 0f

    private fun t(key: String): String = KuroI18n.t(this, key)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        KuroSkillsStore.init(this)
        KuroVisitManager.init(this)
        setContentView(buildUi())
        KuroEventBus.register(this)
        requestNotificationPermissionIfNeeded()
        refreshAllUi()
    }

    override fun onResume() {
        super.onResume()
        previewWebView?.setBackgroundColor(Color.TRANSPARENT)
        previewWebView?.onResume()
        previewWebView?.resumeTimers()
        evalPreviewJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(false);")
        previewWebView?.post {
            if (!isFinishing && !isDestroyed && previewReady) {
                syncPreviewJs()
                evalPreviewJs("window.KuroAndroid && window.KuroAndroid.resize();")
            }
        }
        KuroEventBus.postMainActivityResumedChanged(true)
        if (KuroPrefs.isVisitEnabled(this)) {
            KuroVisitManager.refreshFriendsAndStats()
        }
        val activeRoomJson = KuroVisitManager.getActiveRoomJson()
        if (activeRoomJson != null) {
            previewVisitActive = true
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setVisitRoom(true, ${JSONObject.quote(activeRoomJson)});")
        } else if (previewVisitActive) {
            previewVisitActive = false
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setVisitRoom(false, null);")
        }
        refreshAllUi()
    }

    override fun onPause() {
        KuroEventBus.postMainActivityResumedChanged(false)
        stopPreviewTreat()
        evalPreviewJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(true);")
        previewWebView?.onPause()
        super.onPause()
    }

    override fun onStop() {
        if (!isChangingConfigurations) {
            if (previewFishingActive) {
                stopPreviewFishing()
            }
            if (previewCafeActive) {
                stopPreviewCafe()
            }
            if (previewPianoActive) {
                stopPreviewPiano()
            }
            if (previewTeaserWandActive) {
                stopPreviewWand()
            }
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onTrimMemory(true);")
        }
        super.onStop()
    }

    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (!previewReady) return
        val severe = level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN
        if (severe || level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE) {
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onTrimMemory($severe);")
        }
    }

    override fun onDestroy() {
        incomingKnockDialog?.dismiss()
        incomingKnockDialog = null
        incomingSkillInviteDialog?.dismiss()
        incomingSkillInviteDialog = null
        KuroEventBus.previewFishingActive.set(false)
        KuroEventBus.previewCafeActive.set(false)
        KuroEventBus.previewPianoActive.set(false)
        KuroEventBus.previewTeaserWandActive.set(false)
        KuroEventBus.unregister(this)
        previewWebView?.destroy()
        previewWebView = null
        super.onDestroy()
    }

    override fun dispatchGenericMotionEvent(ev: MotionEvent?): Boolean {
        if (ev != null &&
            (ev.source and InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK &&
            ev.action == MotionEvent.ACTION_MOVE
        ) {
            fun dz(v: Float): Float = if (abs(v) < 0.16f) 0f else v.coerceIn(-1f, 1f)
            localGpLx = dz(ev.getAxisValue(MotionEvent.AXIS_X))
            localGpLy = dz(-ev.getAxisValue(MotionEvent.AXIS_Y))
            localGpRx = dz(ev.getAxisValue(MotionEvent.AXIS_Z))
            localGpRy = dz(-ev.getAxisValue(MotionEvent.AXIS_RZ))
            val ltRaw = maxOf(
                ev.getAxisValue(MotionEvent.AXIS_LTRIGGER),
                ev.getAxisValue(MotionEvent.AXIS_BRAKE)
            ).coerceIn(0f, 1f)
            val rtRaw = maxOf(
                ev.getAxisValue(MotionEvent.AXIS_RTRIGGER),
                ev.getAxisValue(MotionEvent.AXIS_GAS)
            ).coerceIn(0f, 1f)
            localGpLt = if (ltRaw < 0.08f) 0f else ltRaw
            localGpRt = if (rtRaw < 0.08f) 0f else rtRaw
            val hatX = ev.getAxisValue(MotionEvent.AXIS_HAT_X)
            val hatY = ev.getAxisValue(MotionEvent.AXIS_HAT_Y)
            localGpButtons = localGpButtons and (0x0F shl 6).inv()
            if (hatY < -0.5f) localGpButtons = localGpButtons or (1 shl 6)
            if (hatY > 0.5f) localGpButtons = localGpButtons or (1 shl 7)
            if (hatX < -0.5f) localGpButtons = localGpButtons or (1 shl 8)
            if (hatX > 0.5f) localGpButtons = localGpButtons or (1 shl 9)
            postLocalGamepadSnapshot()
        }
        return super.dispatchGenericMotionEvent(ev)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if ((event.source and InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD ||
            (event.source and InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK
        ) {
            val isDown = event.action == KeyEvent.ACTION_DOWN
            val isUp = event.action == KeyEvent.ACTION_UP
            if (isDown || isUp) {
                val mask = when (event.keyCode) {
                    KeyEvent.KEYCODE_BUTTON_A -> 1 shl 0
                    KeyEvent.KEYCODE_BUTTON_B -> 1 shl 1
                    KeyEvent.KEYCODE_BUTTON_X -> 1 shl 2
                    KeyEvent.KEYCODE_BUTTON_Y -> 1 shl 3
                    KeyEvent.KEYCODE_BUTTON_L1 -> 1 shl 4
                    KeyEvent.KEYCODE_BUTTON_R1 -> 1 shl 5
                    KeyEvent.KEYCODE_DPAD_UP -> 1 shl 6
                    KeyEvent.KEYCODE_DPAD_DOWN -> 1 shl 7
                    KeyEvent.KEYCODE_DPAD_LEFT -> 1 shl 8
                    KeyEvent.KEYCODE_DPAD_RIGHT -> 1 shl 9
                    KeyEvent.KEYCODE_BUTTON_START -> 1 shl 10
                    KeyEvent.KEYCODE_BUTTON_SELECT -> 1 shl 11
                    else -> 0
                }
                if (mask != 0) {
                    localGpButtons = if (isDown) localGpButtons or mask else localGpButtons and mask.inv()
                    postLocalGamepadSnapshot()
                }
            }
        }
        return super.dispatchKeyEvent(event)
    }

    private fun postLocalGamepadSnapshot() {
        val hasInput = localGpButtons != 0 ||
            abs(localGpLx) > 0.01f || abs(localGpLy) > 0.01f ||
            abs(localGpRx) > 0.01f || abs(localGpRy) > 0.01f ||
            localGpLt > 0.01f || localGpRt > 0.01f
        val json = JSONObject().apply {
            put("active", hasInput)
            put("lx", localGpLx.toDouble())
            put("ly", localGpLy.toDouble())
            put("rx", localGpRx.toDouble())
            put("ry", localGpRy.toDouble())
            put("lt", localGpLt.toDouble())
            put("rt", localGpRt.toDouble())
            put("buttons", localGpButtons)
        }.toString()
        KuroEventBus.postGamepadState(json)
    }

    private fun dp(v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics)
            .roundToInt()

    private fun roundedBg(fill: Int, radiusDp: Int, strokeColor: Int = 0, strokeDp: Int = 0): GradientDrawable {
        return GradientDrawable().apply {
            setColor(fill)
            cornerRadius = dp(radiusDp).toFloat()
            if (strokeDp > 0) setStroke(dp(strokeDp), strokeColor)
        }
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1001)
            }
        }
    }

    private fun isAccessibilityEnabled(): Boolean {
        if (KuroEventBus.accessibilityConnected.get()) return true
        val expected = ComponentName(this, KuroAccessibilityService::class.java).flattenToString()
        val enabled = Settings.Secure.getString(
            contentResolver,
            Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
        ) ?: return false
        return enabled.split(':').any { it.equals(expected, ignoreCase = true) }
    }

    private fun isPreviewPrivacyActive(): Boolean =
        (inAppPrivacyActive || KuroEventBus.privacyActive.get()) &&
            KuroPrefs.isPrivacyGuardEnabled(this)

    private fun isAnyFishingActiveNow(): Boolean =
        previewFishingActive || KuroEventBus.overlayFishingActive.get()

    private fun isAnyCafeActiveNow(): Boolean =
        previewCafeActive || KuroEventBus.overlayCafeActive.get()

    private fun isAnyPianoActiveNow(): Boolean =
        previewPianoActive || KuroEventBus.overlayPianoActive.get()

    private fun isAnyWandActiveNow(): Boolean =
        previewTeaserWandActive || KuroEventBus.overlayTeaserWandActive.get()

    private fun updatePreviewCardHeight() {
        if (!::previewCardView.isInitialized) return
        val lp = previewCardView.layoutParams as? LinearLayout.LayoutParams
        val targetH = dp(
            when {
                previewCafeActive -> 310
                previewPianoActive -> 304
                previewTeaserWandActive -> 296
                previewFishingActive -> 292
                else -> 238
            }
        )
        if (lp != null && lp.height != targetH) {
            lp.height = targetH
            previewCardView.layoutParams = lp
            previewCardView.post {
                evalPreviewJs("window.KuroAndroid && window.KuroAndroid.resize();")
            }
        }
        if (::previewBadge.isInitialized) {
            previewBadge.visibility =
                if (previewFishingActive || previewCafeActive || previewPianoActive || previewTeaserWandActive) View.GONE else View.VISIBLE
        }
    }

    private fun startPreviewFishing() {
        if (isPreviewPrivacyActive()) {
            Toast.makeText(this, t("toast_fishing_privacy"), Toast.LENGTH_SHORT).show()
            return
        }
        if (previewTreatActive) {
            stopPreviewTreat()
        }
        if (previewCafeActive) {
            stopPreviewCafe()
        }
        if (previewPianoActive) {
            stopPreviewPiano()
        }
        if (previewTeaserWandActive) {
            stopPreviewWand()
        }
        previewFishingActive = true
        KuroEventBus.previewFishingActive.set(true)
        updatePreviewCardHeight()
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.startFishing();")
        if (::mainScrollView.isInitialized) {
            mainScrollView.smoothScrollTo(0, 0)
        }
        refreshFishingUi(KuroPrefs.getFishingState(this).copy(active = true))
    }

    private fun stopPreviewFishing() {
        val wasActive = previewFishingActive
        previewFishingActive = false
        KuroEventBus.previewFishingActive.set(false)
        if (wasActive) {
            updatePreviewCardHeight()
        }
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.stopFishing();")
        refreshFishingUi(KuroPrefs.getFishingState(this).copy(active = false))
    }

    private fun isCafeUnsupportedBreed(id: String): Boolean {
        if (id == "dafeiyu") return true
        val imported = KuroWardrobeStore.getSkinSummary(this, id) ?: return false
        return imported.characterKind != "parametric_cat"
    }

    private fun startPreviewCafe() {
        if (isPreviewPrivacyActive()) {
            Toast.makeText(this, t("toast_cafe_privacy"), Toast.LENGTH_SHORT).show()
            return
        }
        if (isCafeUnsupportedBreed(KuroPrefs.getBreed(this))) {
            Toast.makeText(this, t("toast_cafe_unsupported"), Toast.LENGTH_SHORT).show()
            return
        }
        if (previewTreatActive) {
            stopPreviewTreat()
        }
        if (previewFishingActive) {
            stopPreviewFishing()
        }
        if (previewPianoActive) {
            stopPreviewPiano()
        }
        if (previewTeaserWandActive) {
            stopPreviewWand()
        }
        previewCafeActive = true
        KuroEventBus.previewCafeActive.set(true)
        updatePreviewCardHeight()
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.startCafe();")
        if (::mainScrollView.isInitialized) {
            mainScrollView.smoothScrollTo(0, 0)
        }
        refreshCafeUi()
    }

    private fun stopPreviewCafe() {
        val wasActive = previewCafeActive
        previewCafeActive = false
        KuroEventBus.previewCafeActive.set(false)
        if (wasActive) {
            updatePreviewCardHeight()
        }
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.stopCafe();")
        refreshCafeUi()
    }

    private fun onClickCafeToggle() {
        if (KuroEventBus.overlayCafeActive.get()) {
            KuroEventBus.postOverlayCafeCommand("stop")
            return
        }
        if (previewCafeActive) {
            stopPreviewCafe()
            return
        }
        if (isPreviewPrivacyActive()) {
            Toast.makeText(this, t("toast_cafe_privacy"), Toast.LENGTH_SHORT).show()
            return
        }
        if (isCafeUnsupportedBreed(KuroPrefs.getBreed(this))) {
            Toast.makeText(this, t("toast_cafe_unsupported"), Toast.LENGTH_SHORT).show()
            return
        }
        if (KuroEventBus.overlayRunning.get() && !KuroEventBus.overlayHidden.get()) {
            KuroEventBus.postOverlayCafeCommand("start")
            Toast.makeText(this, t("toast_cafe_overlay_started"), Toast.LENGTH_SHORT).show()
            return
        }
        startPreviewCafe()
    }

    private fun startPreviewPiano() {
        if (previewTreatActive) stopPreviewTreat()
        if (previewFishingActive) stopPreviewFishing()
        if (previewCafeActive) stopPreviewCafe()
        if (previewTeaserWandActive) stopPreviewWand()
        previewPianoActive = true
        KuroEventBus.previewPianoActive.set(true)
        updatePreviewCardHeight()
        val opts = JSONObject().apply {
            put("mode", KuroPrefs.getPianoMode(this@MainActivity))
            put("attire", KuroPrefs.getPianoAttire(this@MainActivity))
            put("finish", KuroPrefs.getPianoFinish(this@MainActivity))
        }.toString()
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setPianoActive(true, ${JSONObject.quote(opts)});")
        if (KuroPrefs.isPianoPrivacyEnabled(this)) {
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.pianoAction('setPrivacy', 'true');")
        }
        if (::mainScrollView.isInitialized) mainScrollView.smoothScrollTo(0, 0)
        refreshPianoUi()
    }

    private fun stopPreviewPiano() {
        val was = previewPianoActive
        previewPianoActive = false
        KuroEventBus.previewPianoActive.set(false)
        if (was) updatePreviewCardHeight()
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setPianoActive(false);")
        refreshPianoUi()
    }

    private fun onClickPianoToggle() {
        if (KuroEventBus.overlayPianoActive.get()) {
            KuroEventBus.postOverlayPianoCommand("stop")
            return
        }
        if (previewPianoActive) {
            stopPreviewPiano()
            return
        }
        if (KuroEventBus.overlayRunning.get() && !KuroEventBus.overlayHidden.get()) {
            KuroEventBus.postOverlayPianoCommand("start")
            Toast.makeText(this, t("toast_piano_overlay_started"), Toast.LENGTH_SHORT).show()
            return
        }
        startPreviewPiano()
    }

    private fun dispatchPianoAction(action: String, value: String? = null) {
        if (KuroEventBus.overlayPianoActive.get()) {
            KuroEventBus.postOverlayPianoCommand(action, value)
        } else if (previewPianoActive) {
            val safeAct = JSONObject.quote(action)
            val safeVal = if (value != null) JSONObject.quote(value) else "undefined"
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.pianoAction($safeAct, $safeVal);")
        }
    }

    private fun startPreviewWand() {
        if (previewTreatActive) stopPreviewTreat()
        if (previewFishingActive) stopPreviewFishing()
        if (previewCafeActive) stopPreviewCafe()
        if (previewPianoActive) stopPreviewPiano()
        previewTeaserWandActive = true
        KuroEventBus.previewTeaserWandActive.set(true)
        updatePreviewCardHeight()
        val hideHud = KuroPrefs.isTeaserWandHideHud(this)
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setTeaserWandActive(true, $hideHud);")
        if (::mainScrollView.isInitialized) mainScrollView.smoothScrollTo(0, 0)
        refreshWandUi()
    }

    private fun stopPreviewWand() {
        val was = previewTeaserWandActive
        previewTeaserWandActive = false
        KuroEventBus.previewTeaserWandActive.set(false)
        if (was) updatePreviewCardHeight()
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setTeaserWandActive(false);")
        refreshWandUi()
    }

    private fun onClickWandToggle() {
        if (KuroEventBus.overlayTeaserWandActive.get()) {
            KuroEventBus.postOverlayTeaserWandCommand("stop")
            return
        }
        if (previewTeaserWandActive) {
            stopPreviewWand()
            return
        }
        if (KuroEventBus.overlayRunning.get() && !KuroEventBus.overlayHidden.get()) {
            KuroEventBus.postOverlayTeaserWandCommand("start")
            Toast.makeText(this, t("toast_wand_overlay_started"), Toast.LENGTH_SHORT).show()
            return
        }
        startPreviewWand()
    }

    private fun refreshAquariumUi() {
        if (!::btnAquariumOpen.isInitialized) return
        val count = KuroAquariumStore.getFishCount(this)
        btnAquariumOpen.text = String.format(t("btn_aquarium_open_fmt"), count)
    }

    private fun refreshPianoUi() {
        if (!::btnPianoToggle.isInitialized) return
        val active = isAnyPianoActiveNow()
        if (active) {
            btnPianoToggle.text = t("btn_piano_stop")
            btnPianoToggle.setTextColor(0xFFFFFFFF.toInt())
            btnPianoToggle.background = roundedBg(0xFFDC2626.toInt(), 12)
        } else {
            btnPianoToggle.text = t("btn_piano_start")
            btnPianoToggle.setTextColor(0xFF0B0E15.toInt())
            btnPianoToggle.background = roundedBg(0xFFC8F538.toInt(), 12)
        }
        val mode = KuroPrefs.getPianoMode(this)
        if (::btnPianoModeAuto.isInitialized) styleSeg(btnPianoModeAuto, mode == "auto")
        if (::btnPianoModeTyping.isInitialized) styleSeg(btnPianoModeTyping, mode == "typing")
        if (::swPianoPrivacy.isInitialized) {
            val priv = KuroPrefs.isPianoPrivacyEnabled(this)
            if (swPianoPrivacy.isChecked != priv) swPianoPrivacy.isChecked = priv
        }
    }

    private fun refreshWandUi() {
        if (!::btnWandToggle.isInitialized) return
        val active = isAnyWandActiveNow()
        if (active) {
            btnWandToggle.text = t("btn_wand_stop")
            btnWandToggle.setTextColor(0xFFFFFFFF.toInt())
            btnWandToggle.background = roundedBg(0xFFDC2626.toInt(), 12)
        } else {
            btnWandToggle.text = t("btn_wand_start")
            btnWandToggle.setTextColor(0xFF0B0E15.toInt())
            btnWandToggle.background = roundedBg(0xFFC8F538.toInt(), 12)
        }
        if (::swWandHideHud.isInitialized) {
            val hide = KuroPrefs.isTeaserWandHideHud(this)
            if (swWandHideHud.isChecked != hide) swWandHideHud.isChecked = hide
        }
    }

    private fun openSkillById(skillId: String, autoJoined: Boolean = false) {
        if (skillId == "cat-piano") {
            if (!isAnyPianoActiveNow()) onClickPianoToggle()
            return
        }
        startActivity(
            Intent(this, KuroSkillActivity::class.java)
                .putExtra(KuroSkillActivity.EXTRA_SKILL_ID, skillId)
                .putExtra(KuroSkillActivity.EXTRA_AUTO_JOINED, autoJoined)
        )
    }

    private fun onClickSkillInstall() {
        if (skillImporting) return
        val raw = if (::skillCodeInput.isInitialized) skillCodeInput.text.toString().trim() else ""
        if (raw.isEmpty()) {
            Toast.makeText(this, t("skills_code_hint"), Toast.LENGTH_SHORT).show()
            return
        }
        skillImporting = true
        btnSkillInstall.text = t("btn_skill_installing")
        skillsStatusText.visibility = View.VISIBLE
        skillsStatusText.text = "⏳ 正在拉取并校验 SHA-256…"
        Thread {
            val res = runCatching { KuroSkillsStore.installByCode(this@MainActivity, raw) }
            runOnUiThread {
                skillImporting = false
                if (::btnSkillInstall.isInitialized) btnSkillInstall.text = t("btn_skill_install")
                res.onSuccess { installed ->
                    if (installed.ok && installed.skill != null) {
                        skillCodeInput.setText("")
                        skillsStatusText.text = "✅ 已安装 ${installed.skill.code} v${installed.skill.version}"
                        Toast.makeText(this@MainActivity, "✅ 已安装 ${installed.skill.code}", Toast.LENGTH_SHORT).show()
                        refreshSkillsUi()
                    } else {
                        skillsStatusText.text = "⚠️ ${installed.error ?: "安装失败"}"
                        Toast.makeText(this@MainActivity, installed.error ?: "安装失败", Toast.LENGTH_LONG).show()
                    }
                }.onFailure { err ->
                    val msg = err.message ?: "网络异常"
                    skillsStatusText.text = "⚠️ $msg"
                    Toast.makeText(this@MainActivity, msg, Toast.LENGTH_LONG).show()
                }
            }
        }.start()
    }

    private fun refreshSkillsUi() {
        if (!::skillsListContainer.isInitialized) return
        skillsListContainer.removeAllViews()
        val list = KuroSkillsStore.listInstalled(this)
        val inRoom = KuroVisitManager.isInRoom()
        if (list.isEmpty()) {
            skillsListContainer.addView(TextView(this).apply {
                text = t("skills_empty")
                setTextColor(0xFF8C9AB3.toInt())
                textSize = 12f
                setPadding(0, dp(6), 0, dp(4))
            })
            return
        }
        val locale = KuroI18n.resolveLocale(this)
        for (skill in list) {
            val displayName = skill.name[locale]
                ?: skill.name["zh-CN"]
                ?: skill.name["en-US"]
                ?: skill.name.values.firstOrNull()
                ?: skill.code
            val isCoop = skill.permissions.contains("visit.coop")
            val isBuiltin = skill.builtin
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                background = roundedBg(0x10FFFFFF, 12, 0x1AFFFFFF, 1)
                setPadding(dp(10), dp(8), dp(10), dp(8))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(6) }
            }
            val infoCol = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            val titleTxt = if (isCoop) "🎮 $displayName" else "🧩 $displayName"
            infoCol.addView(TextView(this).apply {
                text = titleTxt
                setTextColor(0xFFF3F6FC.toInt())
                textSize = 13f
                typeface = Typeface.DEFAULT_BOLD
            })
            infoCol.addView(TextView(this).apply {
                text = "${skill.code} · v${skill.version}" + (if (isCoop) " · ${t("skills_coop_tag")}" else "")
                setTextColor(0xFF8C9AB3.toInt())
                textSize = 11f
            })
            row.addView(infoCol)

            if (isCoop && inRoom) {
                row.addView(TextView(this).apply {
                    text = t("btn_skill_invite")
                    setTextColor(0xFF0B0E15.toInt())
                    textSize = 11.5f
                    typeface = Typeface.DEFAULT_BOLD
                    background = roundedBg(0xFF38BDF8.toInt(), 8)
                    setPadding(dp(9), dp(6), dp(9), dp(6))
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { marginEnd = dp(6) }
                    setOnClickListener {
                        val sent = KuroVisitManager.inviteCoopSkill(skill.id, skill.code, displayName, skill.version)
                        if (sent) {
                            Toast.makeText(this@MainActivity, "🎮 已向好友发出《$displayName》联机邀请！", Toast.LENGTH_SHORT).show()
                            openSkillById(skill.id, autoJoined = false)
                        } else {
                            Toast.makeText(this@MainActivity, "请先进入好友串门房间", Toast.LENGTH_SHORT).show()
                        }
                    }
                })
            }

            row.addView(TextView(this).apply {
                text = t("btn_skill_open")
                setTextColor(0xFF0B0E15.toInt())
                textSize = 11.5f
                typeface = Typeface.DEFAULT_BOLD
                background = roundedBg(0xFFC8F538.toInt(), 8)
                setPadding(dp(10), dp(6), dp(10), dp(6))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { marginEnd = if (isBuiltin) 0 else dp(6) }
                setOnClickListener { openSkillById(skill.id) }
            })

            if (!isBuiltin) {
                row.addView(TextView(this).apply {
                    text = t("btn_skill_uninstall")
                    setTextColor(0xFFFCA5A5.toInt())
                    textSize = 11.5f
                    background = roundedBg(0x22EF4444, 8)
                    setPadding(dp(8), dp(6), dp(8), dp(6))
                    setOnClickListener {
                        KuroSkillsStore.uninstall(this@MainActivity, skill.id)
                        refreshSkillsUi()
                    }
                })
            }
            skillsListContainer.addView(row)
        }
    }

    private fun showIncomingSkillInviteDialog(inviteJson: String) {
        if (isFinishing || isDestroyed) return
        val obj = runCatching { JSONObject(inviteJson) }.getOrNull() ?: return
        val pluginId = obj.optString("pluginId", "").trim()
        val skillCode = obj.optString("skillCode", "").trim().ifEmpty { pluginId }
        val skillName = obj.optString("skillName", "").trim().ifEmpty { skillCode }
        if (pluginId.isEmpty()) return
        incomingSkillInviteDialog?.dismiss()
        incomingSkillInviteDialog = AlertDialog.Builder(this)
            .setTitle(t("skills_invite_dialog_title"))
            .setMessage(String.format(t("skills_invite_dialog_body_fmt"), skillName, skillCode))
            .setPositiveButton(t("btn_skill_accept_join")) { _, _ ->
                val alreadyInstalled = KuroSkillsStore.getInstalled(this, pluginId) != null
                if (alreadyInstalled) {
                    KuroVisitManager.replyPluginInvite(pluginId, true)
                    openSkillById(pluginId, autoJoined = true)
                } else {
                    Toast.makeText(this, "⏳ 正在自动安装《$skillName》…", Toast.LENGTH_SHORT).show()
                    Thread {
                        val res = runCatching {
                            KuroSkillsStore.installByCode(this@MainActivity, skillCode.ifEmpty { pluginId })
                        }.getOrNull()
                        runOnUiThread {
                            if (res != null && res.ok && res.skill != null) {
                                refreshSkillsUi()
                                KuroVisitManager.replyPluginInvite(res.skill.id, true)
                                openSkillById(res.skill.id, autoJoined = true)
                            } else {
                                Toast.makeText(this@MainActivity, "安装失败：${res?.error ?: "网络异常"}", Toast.LENGTH_LONG).show()
                                KuroVisitManager.replyPluginInvite(pluginId, false)
                            }
                        }
                    }.start()
                }
            }
            .setNegativeButton(t("btn_skill_decline")) { _, _ ->
                KuroVisitManager.replyPluginInvite(pluginId, false)
            }
            .show()
    }

    private fun onClickFishingToggle() {
        if (KuroEventBus.overlayFishingActive.get()) {
            KuroEventBus.postOverlayFishingCommand("stop")
            return
        }
        if (previewFishingActive) {
            stopPreviewFishing()
            return
        }
        if (isPreviewPrivacyActive()) {
            Toast.makeText(this, t("toast_fishing_privacy"), Toast.LENGTH_SHORT).show()
            return
        }
        if (KuroEventBus.overlayRunning.get() && !KuroEventBus.overlayHidden.get()) {
            KuroEventBus.postOverlayFishingCommand("start")
            Toast.makeText(this, t("toast_fishing_overlay_started"), Toast.LENGTH_SHORT).show()
            return
        }
        startPreviewFishing()
    }

    private fun isNonCatBreed(id: String): Boolean {
        if (id == "dafeiyu" || id == "naiwa") return true
        val imported = KuroWardrobeStore.getSkinSummary(this, id) ?: return false
        return imported.characterKind != "parametric_cat"
    }

    private fun startPreviewTreat() {
        if (isNonCatBreed(KuroPrefs.getBreed(this))) {
            if (previewTreatActive) stopPreviewTreat()
            Toast.makeText(this, t("toast_treat_dafeiyu"), Toast.LENGTH_SHORT).show()
            return
        }
        if (isPreviewPrivacyActive()) {
            if (previewTreatActive) stopPreviewTreat()
            return
        }
        val curFlavor = KuroPrefs.getTreatFlavor(this)
        val curFishing = KuroPrefs.getFishingState(this)
        if (curFishing.treatStock(curFlavor) < 1) {
            Toast.makeText(this, t("toast_treat_empty"), Toast.LENGTH_SHORT).show()
            refreshTreatUi(curFishing)
            return
        }
        if (previewFishingActive) {
            stopPreviewFishing()
        }
        if (previewCafeActive) {
            stopPreviewCafe()
        }
        // Do NOT deduct treat stock upfront (#239): stock is consumed in `onAndroidTreatFinished`
        // only once the cat actually finishes eating, then synced back via `onFishingStateChanged`.
        syncPreviewFishingStateJs(curFishing)
        treatSessionId += 1
        previewTreatActive = true
        refreshTreatUi(curFishing)
        val flavor = JSONObject.quote(curFlavor)
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.startTreat($flavor, $treatSessionId);")
        if (::mainScrollView.isInitialized) {
            mainScrollView.smoothScrollTo(0, 0)
        }
    }

    private fun stopPreviewTreat() {
        treatSessionId += 1
        previewTreatActive = false
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.stopTreat($treatSessionId);")
        refreshTreatUi()
    }

    private fun refreshTreatUi(state: KuroFishingState = KuroPrefs.getFishingState(this)) {
        if (!::previewBadge.isInitialized || !::btnTreatToggle.isInitialized) return
        previewBadge.visibility = if (previewFishingActive || previewCafeActive) View.GONE else View.VISIBLE
        previewBadge.text = if (previewTreatActive) t("preview_treat_hint") else t("preview_hint")

        val curFlavor = KuroPrefs.getTreatFlavor(this)
        treatFlavorButtons["chicken"]?.text = "${t("treat_chicken")} ×${state.treatChicken}"
        treatFlavorButtons["salmon"]?.text = "${t("treat_salmon")} ×${state.treatSalmon}"
        treatFlavorButtons["lobster"]?.text = "${t("treat_lobster")} ×${state.treatLobster}"
        treatFlavorButtons.forEach { (flavor, tv) -> styleSeg(tv, flavor == curFlavor) }

        val stock = state.treatStock(curFlavor)
        if (previewTreatActive) {
            btnTreatToggle.text = t("btn_feed_stop")
            btnTreatToggle.setTextColor(0xFFFF9696.toInt())
            btnTreatToggle.background = roundedBg(0x2BFF5C5C, 10, 0x66FF5C5C, 1)
        } else if (stock >= 1) {
            btnTreatToggle.text = t("btn_feed_start")
            btnTreatToggle.setTextColor(0xFF0B0E15.toInt())
            btnTreatToggle.background = roundedBg(0xFFFFAE42.toInt(), 10)
        } else {
            btnTreatToggle.text = t("btn_feed_empty")
            btnTreatToggle.setTextColor(0xFF9FB0CB.toInt())
            btnTreatToggle.background = roundedBg(0x18FFFFFF, 10, 0x26FFFFFF, 1)
        }
    }

    private fun refreshFishingUi(state: KuroFishingState = KuroPrefs.getFishingState(this)) {
        if (!::btnFishingToggle.isInitialized) return
        val prevUpdating = updatingUi
        updatingUi = true
        try {
            val fishingLive = state.active || isAnyFishingActiveNow()
            val isFocusMode = state.ruleMode == "focus"
            if (!isFocusMode) {
                fishingCastsBadge.text = t("fishing_casts_casual")
                fishingCastsBadge.setTextColor(0xFF0B0E15.toInt())
                fishingCastsBadge.background = roundedBg(0xFF7DD3FC.toInt(), 99)
            } else {
                fishingCastsBadge.text = String.format(t("fishing_casts_fmt"), state.fishingCasts)
                if (state.fishingCasts <= 0) {
                    fishingCastsBadge.setTextColor(0xFFFF9696.toInt())
                    fishingCastsBadge.background = roundedBg(0x26FF5C5C, 99)
                } else {
                    fishingCastsBadge.setTextColor(0xFF0B0E15.toInt())
                    fishingCastsBadge.background = roundedBg(0xFFC8F538.toInt(), 99)
                }
            }

            if (state.luckyCastsLeft > 0) {
                fishingLuckyBadge.text = "✨${state.luckyCastsLeft}"
                fishingLuckyBadge.visibility = View.VISIBLE
            } else {
                fishingLuckyBadge.visibility = View.GONE
            }

            if (fishingLive) {
                btnFishingToggle.text = t("btn_fishing_stop")
                btnFishingToggle.setTextColor(0xFFFF9696.toInt())
                btnFishingToggle.background = roundedBg(0x2BFF5C5C, 12, 0x66FF5C5C, 1)
            } else {
                btnFishingToggle.text = t("btn_fishing_start")
                btnFishingToggle.setTextColor(0xFF0B0E15.toInt())
                btnFishingToggle.background = roundedBg(0xFFC8F538.toInt(), 12)
            }

            styleSeg(btnFishRuleCasual, !isFocusMode)
            styleSeg(btnFishRuleFocus, isFocusMode)
            if (isFocusMode) {
                fishingRuleHintText.text = String.format(t("fishing_rule_focus_hint_fmt"), state.keysPerCast)
                fishingRuleHintText.visibility = View.VISIBLE
            } else {
                fishingRuleHintText.text = t("fishing_rule_casual_hint")
                fishingRuleHintText.visibility = View.GONE
            }

            styleSeg(btnFishModeAuto, state.playMode != "manual")
            styleSeg(btnFishModeManual, state.playMode == "manual")

            if (isFocusMode) {
                fishingTypingProgText.text = String.format(
                    t("fishing_typing_prog_fmt"),
                    state.typingProgress,
                    state.keysPerCast
                )
                fishingTypingProgText.visibility = View.VISIBLE
            } else {
                fishingTypingProgText.visibility = View.GONE
            }

            // Secret 1% unlocks: strictly hidden (View.GONE) until actually caught & unlocked (shared across all skins incl. Naiwa)!
            crownContainer.visibility = if (state.crownUnlocked) View.VISIBLE else View.GONE
            val wearCrown = state.crownUnlocked && state.wearCrown
            if (swWearCrown.isChecked != wearCrown) {
                swWearCrown.isChecked = wearCrown
            }

            diamondCrownContainer.visibility = if (state.diamondCrownUnlocked) View.VISIBLE else View.GONE
            val wearDiamondCrown = state.diamondCrownUnlocked && state.wearDiamondCrown
            if (swWearDiamondCrown.isChecked != wearDiamondCrown) {
                swWearDiamondCrown.isChecked = wearDiamondCrown
            }

            twinCrownContainer.visibility = if (state.twinCrownUnlocked) View.VISIBLE else View.GONE
            val wearTwinCrown = state.twinCrownUnlocked && state.wearTwinCrown
            if (swWearTwinCrown.isChecked != wearTwinCrown) {
                swWearTwinCrown.isChecked = wearTwinCrown
            }

            goldRodContainer.visibility = if (state.goldRodUnlocked) View.VISIBLE else View.GONE
            val useGoldRod = state.goldRodUnlocked && state.useGoldRod
            if (swUseGoldRod.isChecked != useGoldRod) {
                swUseGoldRod.isChecked = useGoldRod
            }

            diamondRodContainer.visibility = if (state.diamondRodUnlocked) View.VISIBLE else View.GONE
            val useDiamondRod = state.diamondRodUnlocked && state.useDiamondRod
            if (swUseDiamondRod.isChecked != useDiamondRod) {
                swUseDiamondRod.isChecked = useDiamondRod
            }

            dexChickenPill.text = String.format(t("fishing_dex_chicken_fmt"), state.dexDrumstick)
            dexSalmonPill.text = String.format(t("fishing_dex_salmon_fmt"), state.dexSalmon)
            dexLobsterPill.text = String.format(t("fishing_dex_lobster_fmt"), state.dexLobster)
            dexCrownPill.text = t("fishing_dex_crown")
            dexCrownPill.visibility = if (state.crownUnlocked) View.VISIBLE else View.GONE
            dexDiamondCrownPill.text = t("fishing_dex_diamond_crown")
            dexDiamondCrownPill.visibility = if (state.diamondCrownUnlocked) View.VISIBLE else View.GONE
            dexTwinCrownPill.text = t("fishing_dex_twin_crown")
            dexTwinCrownPill.visibility = if (state.twinCrownUnlocked) View.VISIBLE else View.GONE
        } finally {
            updatingUi = prevUpdating
        }
    }

    private fun refreshKnittingUi(state: KuroKnittingState = KuroPrefs.getKnittingState(this)) {
        if (!::santaHatContainer.isInitialized || !::swWearSantaHat.isInitialized) return
        val prevUpdating = updatingUi
        updatingUi = true
        try {
            // Secret 1.5h rest-time knitted Santa Hat: strictly hidden (View.GONE) until actually unlocked!
            santaHatContainer.visibility = if (state.santaHatUnlocked) View.VISIBLE else View.GONE
            val wearHat = state.santaHatUnlocked && state.wearSantaHat
            if (swWearSantaHat.isChecked != wearHat) {
                swWearSantaHat.isChecked = wearHat
            }
            if (::christmasScarfContainer.isInitialized && ::swWearChristmasScarf.isInitialized) {
                christmasScarfContainer.visibility =
                    if (state.christmasScarfUnlocked) View.VISIBLE else View.GONE
                val wearScarf = state.christmasScarfUnlocked && state.wearChristmasScarf
                if (swWearChristmasScarf.isChecked != wearScarf) {
                    swWearChristmasScarf.isChecked = wearScarf
                }
            }
        } finally {
            updatingUi = prevUpdating
        }
    }

    private fun refreshCafeUi() {
        if (!::btnCafeToggle.isInitialized) return
        if (isAnyCafeActiveNow()) {
            btnCafeToggle.text = t("btn_cafe_stop")
            btnCafeToggle.setTextColor(0xFFFF9696.toInt())
            btnCafeToggle.background = roundedBg(0x2BFF5C5C, 12, 0x66FF5C5C, 1)
        } else {
            btnCafeToggle.text = t("btn_cafe_start")
            btnCafeToggle.setTextColor(0xFF0B0E15.toInt())
            btnCafeToggle.background = roundedBg(0xFFFFC978.toInt(), 12)
        }
    }

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    private fun buildUi(): View {
        val scroll = ScrollView(this).apply {
            setBackgroundColor(0xFF0B0E15.toInt())
            isFillViewport = true
        }
        mainScrollView = scroll

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(20), dp(18), dp(28))
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime())
            KuroEventBus.postInAppImeVisibilityChanged(imeVisible)
            v.setPadding(
                dp(18) + bars.left,
                dp(16) + bars.top,
                dp(18) + bars.right,
                dp(28) + bars.bottom
            )
            insets
        }
        scroll.addView(
            root,
            ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        )

        // Header
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val titleCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        titleCol.addView(TextView(this).apply {
            text = "🐈‍⬛ KuroCat Android"
            setTextColor(0xFFF4F6FA.toInt())
            textSize = 23f
            typeface = Typeface.DEFAULT_BOLD
        })
        titleCol.addView(TextView(this).apply {
            text = t("subtitle")
            setTextColor(0xFF8F9DB5.toInt())
            textSize = 12.5f
            setPadding(0, dp(2), 0, 0)
        })
        header.addView(titleCol)
        header.addView(TextView(this).apply {
            text = t("skins_badge")
            setTextColor(0xFF0B0E15.toInt())
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0xFFC8F538.toInt(), 99)
            setPadding(dp(11), dp(5), dp(11), dp(5))
        })
        root.addView(header)

        // Live Interactive Preview Card
        val previewCard = FrameLayout(this).apply {
            background = roundedBg(0xFF131824.toInt(), 20, 0x33FFFFFF, 1)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(238)).apply {
                topMargin = dp(14)
            }
        }
        previewCardView = previewCard
        val loadingLabel = TextView(this).apply {
            text = t("waking")
            setTextColor(0xFF8F9DB5.toInt())
            textSize = 13.5f
            gravity = Gravity.CENTER
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            )
        }
        previewCard.addView(loadingLabel)
        previewBadge = TextView(this).apply {
            text = t("preview_hint")
            setTextColor(0xFFA9B7CE.toInt())
            textSize = 11.5f
            background = roundedBg(0x9910141F.toInt(), 99, 0x26FFFFFF, 1)
            setPadding(dp(10), dp(4), dp(10), dp(4))
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP or Gravity.START
            ).apply {
                setMargins(dp(12), dp(10), 0, 0)
            }
        }
        previewCard.addView(previewBadge)
        previewCard.postDelayed({
            if (isFinishing || isDestroyed) return@postDelayed
            val assetLoader = WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
                .addPathHandler("/plaza/", KuroWardrobeStore.createPathHandler(this))
                .build()
            val rubSlop = dp(8).toFloat()
            val rubSlopSq = rubSlop * rubSlop
            var downX = 0f
            var downY = 0f
            var downAt = 0L
            var rubbing = false
            var lastMoveJsAt = 0L
            val wv = WebView(this).apply {
                setBackgroundColor(Color.TRANSPARENT)
                overScrollMode = View.OVER_SCROLL_NEVER
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = true
                settings.mediaPlaybackRequiresUserGesture = false
                settings.cacheMode = WebSettings.LOAD_DEFAULT
                addJavascriptInterface(object {
                    @JavascriptInterface
                    fun onTreatEnded() {
                        runOnUiThread {
                            previewTreatActive = false
                            refreshTreatUi()
                        }
                    }

                    @JavascriptInterface
                    fun onTreatEndedWithSession(sessionId: Int) {
                        runOnUiThread {
                            if (sessionId != treatSessionId) return@runOnUiThread
                            previewTreatActive = false
                            refreshTreatUi()
                        }
                    }

                    @JavascriptInterface
                    fun onTreatSyncActive(active: Boolean, sessionId: Int) {
                        runOnUiThread {
                            if (sessionId != treatSessionId) return@runOnUiThread
                            if (previewTreatActive != active) {
                                previewTreatActive = active
                                refreshTreatUi()
                            }
                        }
                    }

                    @JavascriptInterface
                    fun onMemoryTrimHint() {
                        runOnUiThread {
                            previewWebView?.clearCache(false)
                        }
                    }

                    @JavascriptInterface
                    fun getFishingStateJson(): String =
                        KuroPrefs.fishingStateToJson(
                            KuroPrefs.getFishingState(this@MainActivity),
                            forceInactive = !previewFishingActive
                        ).toString()

                    @JavascriptInterface
                    fun getKnittingStateJson(): String =
                        KuroPrefs.knittingStateToJson(
                            KuroPrefs.getKnittingState(this@MainActivity)
                        ).toString()

                    @JavascriptInterface
                    fun onFishingStateChanged(json: String) {
                        runOnUiThread {
                            val st = KuroPrefs.mergeFishingStateFromJson(this@MainActivity, json)
                            val wasActive = previewFishingActive
                            previewFishingActive = st.active
                            KuroEventBus.previewFishingActive.set(st.active)
                            if (wasActive != st.active) {
                                updatePreviewCardHeight()
                            }
                            KuroEventBus.postFishingStateChanged(st, "preview")
                            refreshFishingUi(st)
                            refreshTreatUi(st)
                            if (st.wearCrown || st.wearDiamondCrown || st.wearTwinCrown) {
                                refreshKnittingUi()
                            }
                        }
                    }

                    @JavascriptInterface
                    fun onCafeStateChanged(active: Boolean) {
                        runOnUiThread {
                            val wasActive = previewCafeActive
                            previewCafeActive = active
                            KuroEventBus.previewCafeActive.set(active)
                            if (wasActive != active) {
                                updatePreviewCardHeight()
                            }
                            KuroEventBus.postCafeStateChanged(active, "preview")
                            refreshCafeUi()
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
                        runOnUiThread {
                            val next = KuroPrefs.mergeKnittingStateFromJson(this@MainActivity, json)
                            KuroEventBus.postKnittingStateChanged(next, "preview")
                            refreshKnittingUi(next)
                            if (next.wearSantaHat) {
                                refreshFishingUi()
                            }
                        }
                    }

                    @JavascriptInterface
                    fun onSantaBubbleVisible(visible: Boolean) {
                        // Preview WebView handles tapping × via onPreviewTouch -> tapAt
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
                        runOnUiThread { openSkillById(clean) }
                    }

                    @JavascriptInterface
                    fun onSkillDockAction(skillId: String, actionId: String) {
                        val clean = skillId.trim()
                        if (clean.isEmpty()) return
                        runOnUiThread { openSkillById(clean) }
                    }

                    @JavascriptInterface
                    fun onFishCaught(json: String) {
                        KuroAquariumStore.recordFishCatch(this@MainActivity, json)
                    }

                    @JavascriptInterface
                    fun onPianoStateChanged(json: String) {
                        runOnUiThread {
                            val obj = runCatching { JSONObject(json) }.getOrNull()
                            val active = obj?.optBoolean("active", false) ?: false
                            if (obj != null && active) {
                                obj.optString("mode", "").takeIf { it.isNotBlank() }?.let { KuroPrefs.setPianoMode(this@MainActivity, it) }
                                obj.optString("attire", "").takeIf { it.isNotBlank() }?.let { KuroPrefs.setPianoAttire(this@MainActivity, it) }
                                obj.optString("finish", "").takeIf { it.isNotBlank() }?.let { KuroPrefs.setPianoFinish(this@MainActivity, it) }
                            }
                            val prev = previewPianoActive
                            previewPianoActive = active
                            KuroEventBus.previewPianoActive.set(active)
                            if (prev != active) updatePreviewCardHeight()
                            KuroEventBus.postPianoStateChanged(json, "preview")
                            refreshPianoUi()
                        }
                    }

                    @JavascriptInterface
                    fun onTeaserWandStateChanged(json: String) {
                        runOnUiThread {
                            val active = runCatching { JSONObject(json).optBoolean("active", false) }.getOrDefault(false)
                            val prev = previewTeaserWandActive
                            previewTeaserWandActive = active
                            KuroEventBus.previewTeaserWandActive.set(active)
                            if (prev != active) updatePreviewCardHeight()
                            KuroEventBus.postTeaserWandStateChanged(json, "preview")
                            refreshWandUi()
                        }
                    }
                }, "KuroAndroidHost")
                webViewClient = object : WebViewClient() {
                    override fun shouldInterceptRequest(
                        view: WebView,
                        request: WebResourceRequest
                    ): WebResourceResponse? = assetLoader.shouldInterceptRequest(request.url)

                    override fun onPageFinished(view: WebView?, url: String?) {
                        previewReady = true
                        loadingLabel.visibility = View.GONE
                        syncPreviewJs()
                        if (previewTreatActive) {
                            val flavor = JSONObject.quote(KuroPrefs.getTreatFlavor(this@MainActivity))
                            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.startTreat($flavor, $treatSessionId);")
                        }
                        if (previewFishingActive) {
                            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.startFishing();")
                        }
                        if (previewCafeActive) {
                            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.startCafe();")
                        }
                        val roomJson = KuroVisitManager.getActiveRoomJson()
                        if (roomJson != null) {
                            previewVisitActive = true
                            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setVisitRoom(true, ${JSONObject.quote(roomJson)});")
                        }
                        KuroEventBus.activeSkillDockCmdJson?.let { dockCmd ->
                            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.handleSkillCommand(${JSONObject.quote(dockCmd)});")
                        }
                    }

                    override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                        android.util.Log.w("KuroCat", "previewWebView render process gone, recreating")
                        previewReady = false
                        val old = previewWebView
                        previewWebView = null
                        if (old != null) {
                            (old.parent as? ViewGroup)?.removeView(old)
                            runCatching { old.destroy() }
                        }
                        if (!isFinishing && !isDestroyed) {
                            recreate()
                        }
                        return true
                    }
                }
                loadUrl("https://appassets.androidplatform.net/assets/web/android-web.html")
                setOnTouchListener { v, ev ->
                    if (previewFishingActive || previewCafeActive || previewPianoActive || previewTeaserWandActive) {
                        when (ev.actionMasked) {
                            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE, MotionEvent.ACTION_POINTER_DOWN -> {
                                KuroEventBus.markPetTouchDown()
                                v.parent?.requestDisallowInterceptTouchEvent(true)
                            }
                            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                                v.parent?.requestDisallowInterceptTouchEvent(false)
                            }
                        }
                        return@setOnTouchListener false
                    }
                    val w = v.width.coerceAtLeast(1).toFloat()
                    val h = v.height.coerceAtLeast(1).toFloat()
                    val nx = (if (ev.x.isFinite()) ev.x / w else 0.5f).coerceIn(0f, 1f)
                    val ny = (if (ev.y.isFinite()) ev.y / h else 0.5f).coerceIn(0f, 1f)
                    when (ev.actionMasked) {
                        MotionEvent.ACTION_DOWN -> {
                            KuroEventBus.markPetTouchDown()
                            v.parent?.requestDisallowInterceptTouchEvent(true)
                            downX = ev.x
                            downY = ev.y
                            downAt = System.currentTimeMillis()
                            rubbing = false
                            lastMoveJsAt = 0L
                            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onPreviewTouch('down', $nx, $ny, false, false);")
                            true
                        }
                        MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_POINTER_UP -> {
                            v.parent?.requestDisallowInterceptTouchEvent(true)
                            true
                        }
                        MotionEvent.ACTION_MOVE -> {
                            v.parent?.requestDisallowInterceptTouchEvent(true)
                            val dx = ev.x - downX
                            val dy = ev.y - downY
                            if (!rubbing && (dx * dx + dy * dy) >= rubSlopSq) {
                                rubbing = true
                            }
                            val now = System.currentTimeMillis()
                            if (now - lastMoveJsAt >= 16L) {
                                lastMoveJsAt = now
                                evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onPreviewTouch('move', $nx, $ny, $rubbing, false);")
                            }
                            true
                        }
                        MotionEvent.ACTION_UP -> {
                            v.parent?.requestDisallowInterceptTouchEvent(false)
                            val wasRubbing = rubbing
                            rubbing = false
                            val isTap = !wasRubbing && (System.currentTimeMillis() - downAt) < 450L
                            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onPreviewTouch('up', $nx, $ny, $wasRubbing, $isTap);")
                            true
                        }
                        MotionEvent.ACTION_CANCEL -> {
                            v.parent?.requestDisallowInterceptTouchEvent(false)
                            val wasRubbing = rubbing
                            rubbing = false
                            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onPreviewTouch('cancel', $nx, $ny, $wasRubbing, false);")
                            true
                        }
                        else -> false
                    }
                }
            }
            previewWebView = wv
            previewCard.addView(
                wv,
                0,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT
                )
            )
        }, 120L)
        root.addView(previewCard)

        // Primary Start / Stop Floating Pet Button
        mainToggleBtn = TextView(this).apply {
            text = t("btn_start")
            gravity = Gravity.CENTER
            textSize = 16.5f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(0xFF0B0E15.toInt())
            background = roundedBg(0xFFC8F538.toInt(), 16)
            setPadding(dp(16), dp(15), dp(16), dp(15))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(14)
            }
            setOnClickListener { onClickMainToggle() }
        }
        root.addView(mainToggleBtn)

        // 2-Step Permission Setup Card
        val permCard = makeCard(root, t("card_perms"))
        val (ovBadge, ovBtn) = addPermissionRow(
            permCard,
            t("perm_overlay_title"),
            t("perm_overlay_desc"),
            t("btn_enable")
        ) {
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:$packageName")
            )
            startActivity(intent)
        }
        overlayStatusBadge = ovBadge
        overlayPermBtn = ovBtn

        addDivider(permCard)

        val (a11yBadge, a11yBtn) = addPermissionRow(
            permCard,
            t("perm_a11y_title"),
            t("perm_a11y_desc"),
            t("btn_enable")
        ) {
            Toast.makeText(this, t("toast_a11y_guide"), Toast.LENGTH_LONG).show()
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        }
        a11yStatusBadge = a11yBadge
        a11yPermBtn = a11yBtn

        // Skin, Render Mode, Collar & Treat Feeding Card
        val skinCard = makeCard(root, t("card_skin"))
        val skinScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
        }
        val skinRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        KuroPrefs.SKINS.forEachIndexed { idx, skin ->
            val btn = TextView(this).apply {
                text = "${skin.emoji} ${KuroI18n.skinName(this@MainActivity, skin.id)}"
                textSize = 13.5f
                typeface = Typeface.DEFAULT_BOLD
                setPadding(dp(14), dp(9), dp(14), dp(9))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply {
                    if (idx > 0) leftMargin = dp(8)
                }
                setOnClickListener {
                    KuroPrefs.setBreed(this@MainActivity, skin.id)
                    if (isNonCatBreed(skin.id) && previewTreatActive) {
                        stopPreviewTreat()
                    }
                    if (isCafeUnsupportedBreed(skin.id) && previewCafeActive) {
                        stopPreviewCafe()
                    }
                    if (KuroPrefs.isVisitEnabled(this@MainActivity)) {
                        KuroVisitManager.updateProfile(this@MainActivity, breed = skin.id)
                    }
                    KuroEventBus.postSettingsChanged()
                    refreshAllUi()
                }
            }
            skinButtons[skin.id] = btn
            skinRow.addView(btn)
        }
        skinScroll.addView(skinRow)
        skinCard.addView(skinScroll)

        // Imported Plaza Skins Row (visible when >= 1 skin is adopted)
        importedSkinsSection = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        importedSkinsSection.addView(TextView(this).apply {
            text = t("label_imported_skins")
            setTextColor(0xFF9FB0CB.toInt())
            textSize = 11.5f
            setPadding(0, 0, 0, dp(6))
        })
        val impSkinScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
        }
        importedSkinsRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        impSkinScroll.addView(importedSkinsRow)
        importedSkinsSection.addView(impSkinScroll)
        skinCard.addView(importedSkinsSection)

        // Skins Plaza / Custom Code & Accessory Import Row
        addSubLabel(skinCard, t("label_plaza_import"), topMarginDp = 12)
        val plazaInputRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        plazaCodeInput = EditText(this).apply {
            hint = t("plaza_hint")
            setSingleLine(true)
            setHintTextColor(0xFF6B7791.toInt())
            setTextColor(0xFFF4F6FA.toInt())
            textSize = 12.5f
            background = roundedBg(0xFF0D111A.toInt(), 10, 0x2EFFFFFF, 1)
            setPadding(dp(10), dp(9), dp(10), dp(9))
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                rightMargin = dp(6)
            }
        }
        plazaInputRow.addView(plazaCodeInput)
        btnPlazaImport = TextView(this).apply {
            text = t("btn_plaza_import")
            setTextColor(0xFF0B0E15.toInt())
            textSize = 12.5f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0xFFC8F538.toInt(), 10)
            setPadding(dp(12), dp(9), dp(12), dp(9))
            setOnClickListener { onClickPlazaImport() }
        }
        plazaInputRow.addView(btnPlazaImport)
        skinCard.addView(plazaInputRow)

        skinCard.addView(TextView(this).apply {
            text = t("btn_plaza_browse")
            gravity = Gravity.CENTER
            setTextColor(0xFF8FD3FF.toInt())
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x165CC8FF, 10, 0x385CC8FF, 1)
            setPadding(dp(10), dp(8), dp(10), dp(8))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(7) }
            setOnClickListener {
                runCatching {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://kurocat.org/skins/")))
                }
            }
        })

        // Imported Accessories Row (visible when >= 1 accessory is imported)
        importedAccSection = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        val accHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(6) }
        }
        accHeader.addView(TextView(this).apply {
            text = t("label_imported_acc")
            setTextColor(0xFF9FB0CB.toInt())
            textSize = 11.5f
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        accHeader.addView(TextView(this).apply {
            text = t("btn_acc_clear")
            setTextColor(0xFFFF9696.toInt())
            textSize = 11f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x20FF5C5C, 8)
            setPadding(dp(8), dp(3), dp(8), dp(3))
            setOnClickListener {
                KuroWardrobeStore.clearActiveAccessories(this@MainActivity)
                refreshImportedWardrobeUi()
            }
        })
        importedAccSection.addView(accHeader)
        val impAccScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
        }
        importedAccRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        impAccScroll.addView(importedAccRow)
        importedAccSection.addView(impAccScroll)
        skinCard.addView(importedAccSection)

        addSubLabel(skinCard, t("label_render"))
        val renderRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        btnRender3d = makeSegButton(t("render_3d")) {
            KuroPrefs.setRenderMode(this, "3d")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnRender3dFlat = makeSegButton(t("render_3d_flat")) {
            KuroPrefs.setRenderMode(this, "3d-flat")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnRender2d = makeSegButton(t("render_2d")) {
            KuroPrefs.setRenderMode(this, "2d")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        renderRow.addView(btnRender3d)
        renderRow.addView(btnRender3dFlat)
        renderRow.addView(btnRender2d)
        skinCard.addView(renderRow)

        collarLabelView = addSubLabel(skinCard, t("label_collar"))
        val collarRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        listOf(
            "none" to t("collar_none"),
            "red" to t("collar_red"),
            "blue" to t("collar_blue"),
            "pink" to t("collar_pink"),
            "green" to t("collar_green")
        ).forEach { (id, label) ->
            val b = makeSegButton(label) {
                KuroPrefs.setCollarColor(this, id)
                KuroEventBus.postSettingsChanged()
                refreshAllUi()
            }
            collarButtons[id] = b
            collarRow.addView(b)
        }
        collarRowView = collarRow
        skinCard.addView(collarRow)

        nameTagContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        swNameTag = addSwitchRow(
            nameTagContainer,
            t("sw_nametag_title"),
            t("sw_nametag_desc")
        ) { checked ->
            val curBreed = KuroPrefs.getBreed(this)
            KuroPrefs.setNameTagHidden(this, curBreed, !checked)
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        nameTagEditorBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        val tagNameRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        nameTagInput = EditText(this).apply {
            hint = t("nametag_hint")
            setSingleLine(true)
            filters = arrayOf(InputFilter.LengthFilter(8))
            setHintTextColor(0xFF6B7791.toInt())
            setTextColor(0xFFF4F6FA.toInt())
            textSize = 12.5f
            background = roundedBg(0xFF0D111A.toInt(), 10, 0x2EFFFFFF, 1)
            setPadding(dp(10), dp(8), dp(10), dp(8))
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                rightMargin = dp(6)
            }
        }
        tagNameRow.addView(nameTagInput)
        tagNameRow.addView(TextView(this).apply {
            text = t("nametag_save")
            setTextColor(0xFF0B0E15.toInt())
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0xFFC8F538.toInt(), 10)
            setPadding(dp(12), dp(8), dp(12), dp(8))
            setOnClickListener {
                val curBreed = KuroPrefs.getBreed(this@MainActivity)
                KuroPrefs.setCatNameTagName(this@MainActivity, curBreed, nameTagInput.text?.toString() ?: "")
                KuroEventBus.postSettingsChanged()
                Toast.makeText(this@MainActivity, t("toast_nametag_saved"), Toast.LENGTH_SHORT).show()
            }
        })
        nameTagEditorBox.addView(tagNameRow)
        val tagMatScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(7) }
        }
        val tagMatRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        KuroPrefs.NAME_TAG_MATERIALS.forEachIndexed { idx, mat ->
            val chip = TextView(this).apply {
                text = t("tagmat_$mat")
                textSize = 11.5f
                typeface = Typeface.DEFAULT_BOLD
                setPadding(dp(10), dp(6), dp(10), dp(6))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply {
                    if (idx > 0) leftMargin = dp(6)
                }
                setOnClickListener {
                    val curBreed = KuroPrefs.getBreed(this@MainActivity)
                    KuroPrefs.setCatNameTagMaterial(this@MainActivity, curBreed, mat)
                    KuroEventBus.postSettingsChanged()
                    refreshAllUi()
                }
            }
            nameTagMaterialButtons[mat] = chip
            tagMatRow.addView(chip)
        }
        tagMatScroll.addView(tagMatRow)
        nameTagEditorBox.addView(tagMatScroll)
        nameTagContainer.addView(nameTagEditorBox)
        skinCard.addView(nameTagContainer)

        // Secret 1% Golden Crown toggle — strictly hidden (View.GONE) until unlocked by fishing!
        crownContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        swWearCrown = addSwitchRow(
            crownContainer,
            t("sw_crown_title"),
            t("sw_crown_desc")
        ) { checked ->
            val next = KuroPrefs.setFishingWearCrown(this, checked)
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setWearCrown($checked);")
            KuroEventBus.postOverlayFishingCommand("toggle-crown", checked.toString())
            refreshFishingUi(next)
            if (checked) {
                refreshKnittingUi()
            }
        }
        skinCard.addView(crownContainer)

        // Secret Diamond Crown toggle — strictly hidden (View.GONE) until unlocked by fishing!
        diamondCrownContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        swWearDiamondCrown = addSwitchRow(
            diamondCrownContainer,
            t("sw_diamond_crown_title"),
            t("sw_diamond_crown_desc")
        ) { checked ->
            val next = KuroPrefs.setFishingWearDiamondCrown(this, checked)
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setWearDiamondCrown($checked);")
            KuroEventBus.postOverlayFishingCommand("toggle-diamond-crown", checked.toString())
            refreshFishingUi(next)
            if (checked) {
                refreshKnittingUi()
            }
        }
        skinCard.addView(diamondCrownContainer)

        // Secret Twin Bond Crown toggle — strictly hidden (View.GONE) until unlocked!
        twinCrownContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        swWearTwinCrown = addSwitchRow(
            twinCrownContainer,
            t("sw_twin_crown_title"),
            t("sw_twin_crown_desc")
        ) { checked ->
            val next = KuroPrefs.setFishingWearTwinCrown(this, checked)
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setWearTwinCrown($checked);")
            KuroEventBus.postOverlayFishingCommand("toggle-twin-crown", checked.toString())
            refreshFishingUi(next)
            if (checked) {
                refreshKnittingUi()
            }
        }
        skinCard.addView(twinCrownContainer)

        // Secret 1.5h Handmade Knitted Santa Hat toggle — strictly hidden (View.GONE) until unlocked!
        santaHatContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        swWearSantaHat = addSwitchRow(
            santaHatContainer,
            t("sw_santa_hat_title"),
            t("sw_santa_hat_desc")
        ) { checked ->
            val next = KuroPrefs.setKnittingWearSantaHat(this, checked)
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setWearSantaHat($checked);")
            KuroEventBus.postOverlayKnittingCommand("toggle-santa-hat", checked.toString())
            refreshKnittingUi(next)
            if (checked) {
                refreshFishingUi()
            }
        }
        skinCard.addView(santaHatContainer)

        // Secret Handmade Knitted Christmas Scarf toggle — strictly hidden (View.GONE) until unlocked!
        christmasScarfContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        swWearChristmasScarf = addSwitchRow(
            christmasScarfContainer,
            t("sw_scarf_title"),
            t("sw_scarf_desc")
        ) { checked ->
            val next = KuroPrefs.setKnittingWearChristmasScarf(this, checked)
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setWearChristmasScarf($checked);")
            KuroEventBus.postOverlayKnittingCommand("toggle-christmas-scarf", checked.toString())
            refreshKnittingUi(next)
        }
        skinCard.addView(christmasScarfContainer)

        addSubLabel(skinCard, t("label_treat"))
        val treatFlavorRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        listOf(
            "chicken" to t("treat_chicken"),
            "salmon" to t("treat_salmon"),
            "lobster" to t("treat_lobster")
        ).forEach { (flavor, label) ->
            val b = makeSegButton(label) {
                KuroPrefs.setTreatFlavor(this, flavor)
                if (previewTreatActive) {
                    stopPreviewTreat()
                }
                refreshAllUi()
            }
            treatFlavorButtons[flavor] = b
            treatFlavorRow.addView(b)
        }
        skinCard.addView(treatFlavorRow)
        btnTreatToggle = TextView(this).apply {
            text = t("btn_feed_start")
            gravity = Gravity.CENTER
            textSize = 13f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(12), dp(10), dp(12), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
            setOnClickListener {
                if (previewTreatActive) stopPreviewTreat() else startPreviewTreat()
            }
        }
        skinCard.addView(btnTreatToggle)

        // 3D & 2D Sailboat Fishing Card
        val fishingCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg(0xFF141926.toInt(), 18, 0x22FFFFFF, 1)
            setPadding(dp(15), dp(14), dp(15), dp(14))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(14) }
        }
        val fishingHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(10) }
        }
        fishingHeader.addView(TextView(this).apply {
            text = t("card_fishing")
            setTextColor(0xFF9FB0CB.toInt())
            textSize = 12.5f
            typeface = Typeface.DEFAULT_BOLD
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        fishingLuckyBadge = TextView(this).apply {
            text = ""
            visibility = View.GONE
            setTextColor(0xFFFEF08A.toInt())
            textSize = 11f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x2AFACC15, 99, 0x55FACC15, 1)
            setPadding(dp(7), dp(2), dp(7), dp(2))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { rightMargin = dp(6) }
        }
        fishingHeader.addView(fishingLuckyBadge)
        fishingCastsBadge = TextView(this).apply {
            text = String.format(t("fishing_casts_fmt"), KuroPrefs.INITIAL_FISHING_CASTS)
            setTextColor(0xFF0B0E15.toInt())
            textSize = 11.5f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0xFFC8F538.toInt(), 99)
            setPadding(dp(9), dp(3), dp(9), dp(3))
        }
        fishingHeader.addView(fishingCastsBadge)
        fishingCard.addView(fishingHeader)

        btnFishingToggle = TextView(this).apply {
            text = t("btn_fishing_start")
            gravity = Gravity.CENTER
            textSize = 14f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(12), dp(11), dp(12), dp(11))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            setOnClickListener { onClickFishingToggle() }
        }
        fishingCard.addView(btnFishingToggle)

        addSubLabel(fishingCard, t("label_fishing_rule_mode"), topMarginDp = 12)
        val fishRuleRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        btnFishRuleCasual = makeSegButton(t("fishing_rule_casual")) {
            val next = KuroPrefs.setFishingRuleMode(this, "casual")
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setFishingRuleMode('casual');")
            KuroEventBus.postOverlayFishingCommand("set-rule-mode", "casual")
            refreshFishingUi(next)
        }
        btnFishRuleFocus = makeSegButton(t("fishing_rule_focus")) {
            val next = KuroPrefs.setFishingRuleMode(this, "focus")
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setFishingRuleMode('focus');")
            KuroEventBus.postOverlayFishingCommand("set-rule-mode", "focus")
            refreshFishingUi(next)
        }
        fishRuleRow.addView(btnFishRuleCasual)
        fishRuleRow.addView(btnFishRuleFocus)
        fishingCard.addView(fishRuleRow)

        fishingRuleHintText = TextView(this).apply {
            text = t("fishing_rule_casual_hint")
            visibility = View.GONE
            setTextColor(0xFF8E9DB6.toInt())
            textSize = 11f
            setPadding(0, dp(6), 0, 0)
        }
        fishingCard.addView(fishingRuleHintText)

        fishingTypingProgText = TextView(this).apply {
            text = ""
            visibility = View.GONE
            setTextColor(0xFFC8F538.toInt())
            textSize = 11.5f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(0, dp(4), 0, 0)
        }
        fishingCard.addView(fishingTypingProgText)

        addDivider(fishingCard)

        addSubLabel(fishingCard, t("label_fishing_mode"), topMarginDp = 10)
        val fishModeRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        btnFishModeAuto = makeSegButton(t("fishing_mode_auto")) {
            val next = KuroPrefs.setFishingPlayMode(this, "companion")
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setFishingPlayMode('companion');")
            KuroEventBus.postOverlayFishingCommand("set-play-mode", "companion")
            refreshFishingUi(next)
        }
        btnFishModeManual = makeSegButton(t("fishing_mode_manual")) {
            val next = KuroPrefs.setFishingPlayMode(this, "manual")
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setFishingPlayMode('manual');")
            KuroEventBus.postOverlayFishingCommand("set-play-mode", "manual")
            refreshFishingUi(next)
        }
        fishModeRow.addView(btnFishModeAuto)
        fishModeRow.addView(btnFishModeManual)
        fishingCard.addView(fishModeRow)

        // Secret Golden Rod toggle — strictly hidden (View.GONE) until unlocked by fishing!
        goldRodContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        addDivider(goldRodContainer)
        swUseGoldRod = addSwitchRow(
            goldRodContainer,
            t("sw_gold_rod_title"),
            t("sw_gold_rod_desc")
        ) { checked ->
            val next = KuroPrefs.setFishingUseGoldRod(this, checked)
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setUseGoldRod($checked);")
            KuroEventBus.postOverlayFishingCommand("toggle-gold-rod", checked.toString())
            refreshFishingUi(next)
        }
        fishingCard.addView(goldRodContainer)

        // Secret Diamond Rod toggle — strictly hidden (View.GONE) until unlocked by fishing!
        diamondRodContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        addDivider(diamondRodContainer)
        swUseDiamondRod = addSwitchRow(
            diamondRodContainer,
            t("sw_diamond_rod_title"),
            t("sw_diamond_rod_desc")
        ) { checked ->
            val next = KuroPrefs.setFishingUseDiamondRod(this, checked)
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setUseDiamondRod($checked);")
            KuroEventBus.postOverlayFishingCommand("toggle-diamond-rod", checked.toString())
            refreshFishingUi(next)
        }
        fishingCard.addView(diamondRodContainer)

        val dexRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(12) }
        }
        fun makeDexPill(gold: Boolean = false, diamond: Boolean = false): TextView = TextView(this).apply {
            gravity = Gravity.CENTER
            textSize = 11.5f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(
                when {
                    diamond -> 0xFFA5F3FC.toInt()
                    gold -> 0xFFFEF08A.toInt()
                    else -> 0xFFDCE4F2.toInt()
                }
            )
            background = when {
                diamond -> roundedBg(0x2622D3EE, 9, 0x5538BDF8, 1)
                gold -> roundedBg(0x2AFACC15, 9, 0x55FACC15, 1)
                else -> roundedBg(0x14FFFFFF, 9, 0x20FFFFFF, 1)
            }
            setPadding(dp(6), dp(6), dp(6), dp(6))
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                setMargins(dp(2), 0, dp(2), 0)
            }
        }
        dexChickenPill = makeDexPill()
        dexSalmonPill = makeDexPill()
        dexLobsterPill = makeDexPill()
        dexCrownPill = makeDexPill(gold = true).apply { visibility = View.GONE }
        dexDiamondCrownPill = makeDexPill(diamond = true).apply { visibility = View.GONE }
        dexTwinCrownPill = makeDexPill(gold = true).apply { visibility = View.GONE }
        dexRow.addView(dexChickenPill)
        dexRow.addView(dexSalmonPill)
        dexRow.addView(dexLobsterPill)
        dexRow.addView(dexCrownPill)
        dexRow.addView(dexDiamondCrownPill)
        dexRow.addView(dexTwinCrownPill)
        fishingCard.addView(dexRow)
        btnAquariumOpen = TextView(this).apply {
            text = String.format(t("btn_aquarium_open_fmt"), KuroAquariumStore.getFishCount(this@MainActivity))
            gravity = Gravity.CENTER
            textSize = 13f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(0xFF38BDF8.toInt())
            background = roundedBg(0x1838BDF8, 12, 0x4438BDF8, 1)
            setPadding(dp(12), dp(10), dp(12), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
            setOnClickListener {
                startActivity(Intent(this@MainActivity, KuroAquariumActivity::class.java))
            }
        }
        fishingCard.addView(btnAquariumOpen)
        root.addView(fishingCard)

        // 3D Cat Café + Interactive Touch Latte Art Card
        val cafeCard = makeCard(root, t("card_cafe"))
        btnCafeToggle = TextView(this).apply {
            text = t("btn_cafe_start")
            gravity = Gravity.CENTER
            textSize = 14f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(12), dp(11), dp(12), dp(11))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            setOnClickListener { onClickCafeToggle() }
        }
        cafeCard.addView(btnCafeToggle)
        cafeCard.addView(TextView(this).apply {
            text = t("cafe_desc")
            setTextColor(0xFF8C9AB3.toInt())
            textSize = 11.5f
            setPadding(0, dp(8), 0, 0)
        })

        // 3D/2D Grand Piano Card
        val pianoCard = makeCard(root, t("card_piano"))
        btnPianoToggle = TextView(this).apply {
            text = t("btn_piano_start")
            gravity = Gravity.CENTER
            textSize = 14f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(12), dp(11), dp(12), dp(11))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            setOnClickListener { onClickPianoToggle() }
        }
        pianoCard.addView(btnPianoToggle)
        val pianoCtrlRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        val pianoCtrlSpecs = listOf(
            t("piano_prev") to "prev",
            t("piano_play_pause") to "togglePlay",
            t("piano_next") to "next"
        )
        pianoCtrlSpecs.forEachIndexed { idx, (label, act) ->
            pianoCtrlRow.addView(makeSegButton(label) {
                dispatchPianoAction(act)
            }.apply {
                styleSeg(this, false)
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    if (idx > 0) marginStart = dp(6)
                }
            })
        }
        pianoCard.addView(pianoCtrlRow)
        val pianoModeRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        btnPianoModeAuto = makeSegButton(t("piano_mode_auto")) {
            KuroPrefs.setPianoMode(this, "auto")
            dispatchPianoAction("setMode", "auto")
            refreshPianoUi()
        }
        btnPianoModeTyping = makeSegButton(t("piano_mode_typing")) {
            KuroPrefs.setPianoMode(this, "typing")
            dispatchPianoAction("setMode", "typing")
            refreshPianoUi()
        }
        pianoModeRow.addView(btnPianoModeAuto, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        pianoModeRow.addView(btnPianoModeTyping, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(6) })
        pianoCard.addView(pianoModeRow)
        val pianoStyleRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        pianoStyleRow.addView(makeSegButton(t("piano_attire_cycle")) {
            if (isAnyPianoActiveNow()) {
                dispatchPianoAction("setAttire")
            } else {
                val cycle = listOf("white-tie", "white-tux", "chopin-cravat", "none")
                val next = cycle[(cycle.indexOf(KuroPrefs.getPianoAttire(this)) + 1) % cycle.size]
                KuroPrefs.setPianoAttire(this, next)
            }
        }.apply { styleSeg(this, false) }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        pianoStyleRow.addView(makeSegButton(t("piano_finish_toggle")) {
            if (isAnyPianoActiveNow()) {
                dispatchPianoAction("setFinish")
            } else {
                val next = if (KuroPrefs.getPianoFinish(this) == "ebony") "walnut" else "ebony"
                KuroPrefs.setPianoFinish(this, next)
            }
        }.apply { styleSeg(this, false) }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(6) })
        pianoCard.addView(pianoStyleRow)
        addDivider(pianoCard)
        swPianoPrivacy = addSwitchRow(pianoCard, t("sw_piano_privacy_title"), t("sw_piano_privacy_desc")) { checked ->
            KuroPrefs.setPianoPrivacyEnabled(this, checked)
            dispatchPianoAction("setPrivacy", if (checked) "true" else "false")
        }
        pianoCard.addView(TextView(this).apply {
            text = t("piano_desc")
            setTextColor(0xFF8C9AB3.toInt())
            textSize = 11.5f
            setPadding(0, dp(6), 0, 0)
        })

        // 3D/2D Teaser Wand Card
        val wandCard = makeCard(root, t("card_wand"))
        btnWandToggle = TextView(this).apply {
            text = t("btn_wand_start")
            gravity = Gravity.CENTER
            textSize = 14f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(12), dp(11), dp(12), dp(11))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            setOnClickListener { onClickWandToggle() }
        }
        wandCard.addView(btnWandToggle)
        addDivider(wandCard)
        swWandHideHud = addSwitchRow(wandCard, t("sw_wand_hide_hud_title"), t("sw_wand_hide_hud_desc")) { checked ->
            KuroPrefs.setTeaserWandHideHud(this, checked)
            if (KuroEventBus.overlayTeaserWandActive.get()) {
                KuroEventBus.postOverlayTeaserWandCommand("hide-hud", checked.toString())
            } else if (previewTeaserWandActive) {
                evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setTeaserWandActive(true, $checked);")
            }
        }
        wandCard.addView(TextView(this).apply {
            text = t("wand_desc")
            setTextColor(0xFF8C9AB3.toInt())
            textSize = 11.5f
            setPadding(0, dp(6), 0, 0)
        })

        // Open Skills Ecosystem Card (API v3.1 + Co-op Skills)
        val skillsCard = makeCard(root, t("card_skills"))
        skillsCard.addView(TextView(this).apply {
            text = t("skills_desc")
            setTextColor(0xFF8C9AB3.toInt())
            textSize = 11.5f
            setPadding(0, 0, 0, dp(8))
        })
        val skillImportRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        skillCodeInput = EditText(this).apply {
            hint = t("skills_code_hint")
            setTextColor(0xFFF3F6FC.toInt())
            setHintTextColor(0xFF6B7B94.toInt())
            textSize = 13f
            isSingleLine = true
            background = roundedBg(0xFF0D111A.toInt(), 10, 0x26FFFFFF, 1)
            setPadding(dp(11), dp(9), dp(11), dp(9))
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        btnSkillInstall = TextView(this).apply {
            text = t("btn_skill_install")
            setTextColor(0xFF0B0E15.toInt())
            textSize = 13f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0xFFC8F538.toInt(), 10)
            setPadding(dp(14), dp(9), dp(14), dp(9))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { marginStart = dp(8) }
            setOnClickListener { onClickSkillInstall() }
        }
        skillImportRow.addView(skillCodeInput)
        skillImportRow.addView(btnSkillInstall)
        skillsCard.addView(skillImportRow)

        val skillLinksRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        skillLinksRow.addView(makeSegButton(t("btn_skill_plaza")) {
            runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://kurocat.org/skills/"))) }
        }.apply { styleSeg(this, false) }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        skillLinksRow.addView(makeSegButton(t("btn_skill_coop_plaza")) {
            runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://kurocat.org/skills/?cat=coop"))) }
        }.apply { styleSeg(this, false) }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(6) })
        skillsCard.addView(skillLinksRow)

        val skillUpdateRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
        }
        btnSkillCheckUpdates = makeSegButton(t("btn_skill_check_updates")) {
            skillsStatusText.visibility = View.VISIBLE
            skillsStatusText.text = "🔄 正在检查技能更新…"
            Thread {
                val res = runCatching { KuroSkillsStore.checkUpdates(this@MainActivity, force = true) }
                runOnUiThread {
                    res.onSuccess { chk ->
                        val n = chk.updates.size
                        skillsStatusText.text = if (n > 0) "✨ 发现 $n 款技能可更新" else "✅ 全部已安装技能均为最新版"
                        btnSkillUpdateAll.visibility = if (n > 0) View.VISIBLE else View.GONE
                    }.onFailure { err ->
                        skillsStatusText.text = "⚠️ 检查更新失败：${err.message ?: "网络异常"}"
                    }
                }
            }.start()
        }.apply { styleSeg(this, false) }
        btnSkillUpdateAll = makeSegButton(t("btn_skill_update_all")) {
            skillsStatusText.visibility = View.VISIBLE
            skillsStatusText.text = "⬆️ 正在批量更新…"
            Thread {
                val (updated, failed) = KuroSkillsStore.updateAll(this@MainActivity)
                runOnUiThread {
                    skillsStatusText.text = "✅ 已更新 $updated 款" + if (failed.isNotEmpty()) "（失败 ${failed.size}）" else ""
                    btnSkillUpdateAll.visibility = View.GONE
                    refreshSkillsUi()
                }
            }.start()
        }.apply {
            styleSeg(this, true)
            visibility = View.GONE
        }
        skillUpdateRow.addView(btnSkillCheckUpdates, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        skillUpdateRow.addView(btnSkillUpdateAll, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(6) })
        skillsCard.addView(skillUpdateRow)

        skillsStatusText = TextView(this).apply {
            setTextColor(0xFFC8F538.toInt())
            textSize = 11.5f
            visibility = View.GONE
            setPadding(0, dp(6), 0, 0)
        }
        skillsCard.addView(skillsStatusText)

        skillsListContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(4) }
        }
        skillsCard.addView(skillsListContainer)

        // Online Visit Multiplayer Hub Card (Real-Time Cross-Platform Interop)
        val visitCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg(0xFF141926.toInt(), 18, 0x22FFFFFF, 1)
            setPadding(dp(15), dp(14), dp(15), dp(14))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(14) }
        }
        val visitHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(10) }
        }
        visitHeader.addView(TextView(this).apply {
            text = t("card_visit")
            setTextColor(0xFF9FB0CB.toInt())
            textSize = 12.5f
            typeface = Typeface.DEFAULT_BOLD
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        visitStatusBadge = TextView(this).apply {
            text = t("visit_status_offline")
            setTextColor(0xFF9AA8C0.toInt())
            textSize = 11f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x1AFFFFFF, 99)
            setPadding(dp(9), dp(3), dp(9), dp(3))
        }
        visitHeader.addView(visitStatusBadge)
        visitCard.addView(visitHeader)

        swVisitEnable = addSwitchRow(
            visitCard,
            t("sw_visit_enable_title"),
            t("sw_visit_enable_desc")
        ) { checked ->
            KuroVisitManager.setVisitEnabled(this, checked)
            refreshVisitUi()
        }

        // My UID tap-to-copy badge (no self-edit UI; server-assigned vanity IDs sync automatically)
        visitMyUidText = TextView(this).apply {
            text = String.format(t("visit_my_uid_fmt"), KuroPrefs.getOrCreateVisitUid(this@MainActivity))
            setTextColor(0xFFC8F538.toInt())
            textSize = 12.5f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x14C8F538, 10, 0x33C8F538, 1)
            setPadding(dp(12), dp(8), dp(12), dp(8))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
            setOnClickListener {
                val uid = currentMyVisitUid.ifBlank { KuroPrefs.getOrCreateVisitUid(this@MainActivity) }
                val cm = getSystemService(CLIPBOARD_SERVICE) as? ClipboardManager
                cm?.setPrimaryClip(ClipData.newPlainText("KuroCat Visit UID", uid))
                Toast.makeText(this@MainActivity, "${t("toast_uid_copied")}: $uid", Toast.LENGTH_SHORT).show()
            }
        }
        visitCard.addView(visitMyUidText)

        // Nickname row
        val nickRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        visitNickInput = EditText(this).apply {
            hint = t("visit_nick_hint")
            setText(KuroPrefs.getVisitNick(this@MainActivity))
            setSingleLine(true)
            filters = arrayOf(InputFilter.LengthFilter(16))
            setHintTextColor(0xFF6B7791.toInt())
            setTextColor(0xFFF4F6FA.toInt())
            textSize = 12.5f
            background = roundedBg(0xFF0D111A.toInt(), 10, 0x2EFFFFFF, 1)
            setPadding(dp(10), dp(8), dp(10), dp(8))
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                rightMargin = dp(6)
            }
        }
        nickRow.addView(visitNickInput)
        nickRow.addView(TextView(this).apply {
            text = t("visit_nick_save")
            setTextColor(0xFF0B0E15.toInt())
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0xFFC8F538.toInt(), 10)
            setPadding(dp(12), dp(8), dp(12), dp(8))
            setOnClickListener {
                KuroVisitManager.updateProfile(this@MainActivity, nick = visitNickInput.text?.toString() ?: "")
                Toast.makeText(this@MainActivity, t("toast_nick_saved"), Toast.LENGTH_SHORT).show()
                refreshVisitUi()
            }
        })
        visitCard.addView(nickRow)

        // Door policy row
        addSubLabel(visitCard, t("label_door_policy"), topMarginDp = 10)
        val doorRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
        }
        listOf(
            "all" to t("door_all"),
            "friends" to t("door_friends"),
            "dnd" to t("door_dnd")
        ).forEach { (policy, label) ->
            val btn = makeSegButton(label) {
                KuroVisitManager.setDoorPolicy(this, policy)
                refreshVisitUi()
            }
            visitDoorButtons[policy] = btn
            doorRow.addView(btn)
        }
        visitCard.addView(doorRow)

        // Incoming knock banner (hidden unless knocked)
        visitIncomingKnockBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            background = roundedBg(0x22C8F538, 12, 0x66C8F538, 1)
            setPadding(dp(12), dp(10), dp(12), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        visitIncomingKnockTitle = TextView(this).apply {
            setTextColor(0xFFF4F6FA.toInt())
            textSize = 13f
            typeface = Typeface.DEFAULT_BOLD
        }
        visitIncomingKnockBox.addView(visitIncomingKnockTitle)
        val knockReplyRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        btnVisitAcceptKnock = TextView(this).apply {
            text = t("btn_visit_accept")
            gravity = Gravity.CENTER
            setTextColor(0xFF0B0E15.toInt())
            textSize = 12.5f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0xFFC8F538.toInt(), 10)
            setPadding(dp(10), dp(8), dp(10), dp(8))
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                rightMargin = dp(6)
            }
            setOnClickListener {
                currentIncomingKnockFromUid?.let { uid ->
                    KuroVisitManager.replyKnock(this@MainActivity, uid, true)
                }
            }
        }
        btnVisitDeclineKnock = TextView(this).apply {
            text = t("btn_visit_decline")
            gravity = Gravity.CENTER
            setTextColor(0xFFDCE4F2.toInt())
            textSize = 12.5f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x1EFFFFFF, 10)
            setPadding(dp(10), dp(8), dp(10), dp(8))
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            setOnClickListener {
                currentIncomingKnockFromUid?.let { uid ->
                    KuroVisitManager.replyKnock(this@MainActivity, uid, false)
                }
            }
        }
        knockReplyRow.addView(btnVisitAcceptKnock)
        knockReplyRow.addView(btnVisitDeclineKnock)
        visitIncomingKnockBox.addView(knockReplyRow)
        visitCard.addView(visitIncomingKnockBox)

        // Incoming UID Friend Requests list
        visitFriendReqsContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        visitCard.addView(visitFriendReqsContainer)

        // Active Visit Room Bar (visible while in a room)
        visitActiveRoomBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            background = roundedBg(0x185CC8FF, 12, 0x555CC8FF, 1)
            setPadding(dp(12), dp(10), dp(12), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        visitRoomHeaderText = TextView(this).apply {
            setTextColor(0xFF9BE1FF.toInt())
            textSize = 13f
            typeface = Typeface.DEFAULT_BOLD
        }
        visitActiveRoomBox.addView(visitRoomHeaderText)

        // Quick preset bubbles
        val presetScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        val presetRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        KuroVisitManager.STRANGER_PRESETS.forEachIndexed { idx, (presetId, label, msgText) ->
            presetRow.addView(TextView(this).apply {
                text = label
                setTextColor(0xFFE6ECF7.toInt())
                textSize = 11.5f
                typeface = Typeface.DEFAULT_BOLD
                background = roundedBg(0x22FFFFFF, 99, 0x30FFFFFF, 1)
                setPadding(dp(10), dp(5), dp(10), dp(5))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { if (idx > 0) leftMargin = dp(6) }
                setOnClickListener {
                    KuroVisitManager.sendBubble(msgText, presetId)
                }
            })
        }
        presetScroll.addView(presetRow)
        visitActiveRoomBox.addView(presetScroll)

        // Free chat row (unlocked when friends)
        visitFreeChatRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        visitChatInput = EditText(this).apply {
            hint = t("visit_chat_hint")
            setSingleLine(true)
            filters = arrayOf(InputFilter.LengthFilter(32))
            setHintTextColor(0xFF6B7791.toInt())
            setTextColor(0xFFF4F6FA.toInt())
            textSize = 12f
            background = roundedBg(0xFF0D111A.toInt(), 9, 0x2EFFFFFF, 1)
            setPadding(dp(9), dp(7), dp(9), dp(7))
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                rightMargin = dp(6)
            }
        }
        visitFreeChatRow.addView(visitChatInput)
        visitFreeChatRow.addView(TextView(this).apply {
            text = t("btn_visit_send")
            setTextColor(0xFF0B0E15.toInt())
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0xFF5CC8FF.toInt(), 9)
            setPadding(dp(11), dp(7), dp(11), dp(7))
            setOnClickListener {
                val msg = visitChatInput.text?.toString()?.trim() ?: ""
                if (msg.isNotEmpty()) {
                    KuroVisitManager.sendBubble(msg)
                    visitChatInput.setText("")
                }
            }
        })
        visitActiveRoomBox.addView(visitFreeChatRow)

        btnVisitReqFriend = TextView(this).apply {
            text = t("btn_visit_req_friend")
            gravity = Gravity.CENTER
            visibility = View.GONE
            setTextColor(0xFFFEF08A.toInt())
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x22FACC15, 9, 0x55FACC15, 1)
            setPadding(dp(10), dp(7), dp(10), dp(7))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(7) }
            setOnClickListener {
                when (currentInRoomFriendState) {
                    "received" -> KuroVisitManager.replyInRoomFriendRequest(true)
                    "sent" -> Unit
                    else -> KuroVisitManager.sendInRoomFriendRequest()
                }
            }
        }
        visitActiveRoomBox.addView(btnVisitReqFriend)

        // Guest Prop switcher pills
        val propRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        listOf(
            "cushion" to t("visit_prop_cushion"),
            "book" to t("visit_prop_book"),
            "cafe" to t("visit_prop_cafe"),
            "scratcher" to t("visit_prop_scratcher"),
            "pure" to t("visit_prop_pure")
        ).forEach { (propId, label) ->
            val pb = makeSegButton(label) {
                KuroVisitManager.sendGuestProp(this, propId)
                refreshVisitUi()
            }
            pb.textSize = 11f
            visitPropButtons[propId] = pb
            propRow.addView(pb)
        }
        visitActiveRoomBox.addView(propRow)

        // Pet / Treat / Leave row
        val roomActRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        roomActRow.addView(makeSegButton(t("btn_visit_pet")) {
            KuroVisitManager.sendPet("head")
        }.apply {
            setTextColor(0xFFFEF08A.toInt())
            background = roundedBg(0x22FACC15, 9)
        })
        roomActRow.addView(makeSegButton(t("btn_visit_treat")) {
            KuroVisitManager.sendTreat(KuroPrefs.getTreatFlavor(this))
        }.apply {
            setTextColor(0xFFFFC978.toInt())
            background = roundedBg(0x22FFAE42, 9)
        })
        roomActRow.addView(makeSegButton(t("btn_visit_leave")) {
            KuroVisitManager.leaveRoom()
        }.apply {
            setTextColor(0xFFFF9696.toInt())
            background = roundedBg(0x28FF5C5C, 9, 0x55FF5C5C, 1)
        })
        visitActiveRoomBox.addView(roomActRow)
        visitCard.addView(visitActiveRoomBox)

        // Blind-Box Matchmaking row
        addSubLabel(visitCard, t("label_blind_match"), topMarginDp = 12)
        val matchRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(7) }
        }
        btnMatchAny = makeSegButton(t("btn_match_any")) {
            KuroVisitManager.joinMatch(this, "any")
        }.apply {
            setTextColor(0xFF0B0E15.toInt())
            background = roundedBg(0xFF5CC8FF.toInt(), 10)
        }
        btnMatchChill = makeSegButton(t("btn_match_chill")) {
            KuroVisitManager.joinMatch(this, "chill")
        }.apply {
            setTextColor(0xFFDCE4F2.toInt())
            background = roundedBg(0x1CFFFFFF, 10, 0x2AFFFFFF, 1)
        }
        btnMatchCancel = makeSegButton(t("btn_match_cancel")) {
            KuroVisitManager.cancelMatch()
        }.apply {
            visibility = View.GONE
            setTextColor(0xFFFF9696.toInt())
            background = roundedBg(0x28FF5C5C, 10, 0x55FF5C5C, 1)
        }
        matchRow.addView(btnMatchAny)
        matchRow.addView(btnMatchChill)
        matchRow.addView(btnMatchCancel)
        visitCard.addView(matchRow)

        visitMatchingText = TextView(this).apply {
            visibility = View.GONE
            setTextColor(0xFF7DD3FC.toInt())
            textSize = 11.5f
            setPadding(0, dp(5), 0, 0)
        }
        visitCard.addView(visitMatchingText)

        // Knock / Add Friend by UID (accepts KC-XXXXXXX AND server-assigned vanity IDs like kuroboss / kurocat)
        val targetRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        visitTargetUidInput = EditText(this).apply {
            hint = t("visit_uid_input_hint")
            setSingleLine(true)
            setHintTextColor(0xFF6B7791.toInt())
            setTextColor(0xFFF4F6FA.toInt())
            textSize = 12f
            background = roundedBg(0xFF0D111A.toInt(), 10, 0x2EFFFFFF, 1)
            setPadding(dp(10), dp(8), dp(10), dp(8))
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                rightMargin = dp(6)
            }
        }
        targetRow.addView(visitTargetUidInput)
        targetRow.addView(TextView(this).apply {
            text = t("btn_visit_knock")
            setTextColor(0xFF0B0E15.toInt())
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0xFFC8F538.toInt(), 10)
            setPadding(dp(10), dp(8), dp(10), dp(8))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { rightMargin = dp(5) }
            setOnClickListener {
                val err = KuroVisitManager.knock(this@MainActivity, visitTargetUidInput.text?.toString() ?: "")
                if (err != null) {
                    Toast.makeText(this@MainActivity, err, Toast.LENGTH_SHORT).show()
                }
            }
        })
        targetRow.addView(TextView(this).apply {
            text = t("btn_visit_add_friend")
            setTextColor(0xFFDCE4F2.toInt())
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x1EFFFFFF, 10, 0x2EFFFFFF, 1)
            setPadding(dp(10), dp(8), dp(10), dp(8))
            setOnClickListener {
                val err = KuroVisitManager.sendUidFriendRequest(
                    this@MainActivity,
                    visitTargetUidInput.text?.toString() ?: ""
                )
                if (err != null) {
                    Toast.makeText(this@MainActivity, err, Toast.LENGTH_SHORT).show()
                }
            }
        })
        visitCard.addView(targetRow)

        btnVisitCancelKnock = TextView(this).apply {
            text = t("btn_visit_cancel_knock")
            gravity = Gravity.CENTER
            visibility = View.GONE
            setTextColor(0xFFFF9696.toInt())
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x26FF5C5C, 9, 0x55FF5C5C, 1)
            setPadding(dp(10), dp(7), dp(10), dp(7))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(7) }
            setOnClickListener { KuroVisitManager.cancelKnock() }
        }
        visitCard.addView(btnVisitCancelKnock)

        visitNoticeText = TextView(this).apply {
            visibility = View.GONE
            setTextColor(0xFFFDE68A.toInt())
            textSize = 11.5f
            setPadding(0, dp(6), 0, 0)
        }
        visitCard.addView(visitNoticeText)

        addSubLabel(visitCard, t("label_visit_friends"), topMarginDp = 12)
        visitFriendsContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
        }
        visitCard.addView(visitFriendsContainer)
        root.addView(visitCard)

        // Keyboard Layout & Scale Card
        val styleCard = makeCard(root, t("card_style"))

        val kbRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        btnLayout65 = makeSegButton(t("kb_65")) {
            KuroPrefs.setLayout(this, "65")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnLayout98 = makeSegButton(t("kb_98")) {
            KuroPrefs.setLayout(this, "98")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnLayout108 = makeSegButton(t("kb_108")) {
            KuroPrefs.setLayout(this, "108")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnLayoutMac = makeSegButton(t("kb_mac")) {
            KuroPrefs.setLayout(this, "macbook")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        kbRow.addView(btnLayout65)
        kbRow.addView(btnLayout98)
        kbRow.addView(btnLayout108)
        kbRow.addView(btnLayoutMac)
        styleCard.addView(kbRow)

        val orientRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        btnOrientCat = makeSegButton(t("orient_cat")) {
            KuroPrefs.setOrientation(this, "cat")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnOrientViewer = makeSegButton(t("orient_viewer")) {
            KuroPrefs.setOrientation(this, "viewer")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        orientRow.addView(btnOrientCat)
        orientRow.addView(btnOrientViewer)
        styleCard.addView(orientRow)

        addSubLabel(styleCard, t("label_tail"))
        val tailSegRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        btnTailSmart = makeSegButton(t("tail_smart")) {
            KuroPrefs.setTailKeyMode(this, "smart")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnTailEdge = makeSegButton(t("tail_edge")) {
            KuroPrefs.setTailKeyMode(this, "edge")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnTailOff = makeSegButton(t("tail_off")) {
            KuroPrefs.setTailKeyMode(this, "off")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        tailSegRow.addView(btnTailSmart)
        tailSegRow.addView(btnTailEdge)
        tailSegRow.addView(btnTailOff)
        styleCard.addView(tailSegRow)

        val scaleHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(16) }
        }
        scaleHeader.addView(TextView(this).apply {
            text = t("label_scale")
            setTextColor(0xFFE6ECF7.toInt())
            textSize = 14f
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        scaleValueText = TextView(this).apply {
            text = "78%"
            setTextColor(0xFFC8F538.toInt())
            textSize = 13.5f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x16C8F538, 8)
            setPadding(dp(8), dp(3), dp(8), dp(3))
            setOnClickListener {
                KuroPrefs.setScale(this@MainActivity, 0.78f)
                KuroEventBus.postSettingsChanged()
                refreshAllUi()
                Toast.makeText(this@MainActivity, t("toast_scale_reset"), Toast.LENGTH_SHORT).show()
            }
        }
        scaleHeader.addView(scaleValueText)
        styleCard.addView(scaleHeader)

        scaleSeekBar = SeekBar(this).apply {
            max = 105
            progress = (KuroPrefs.getScale(this@MainActivity) * 100).roundToInt() - 35
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                    val pct = (progress + 35).coerceIn(35, 140)
                    scaleValueText.text = "$pct%"
                    if (fromUser) {
                        KuroPrefs.setScale(this@MainActivity, pct / 100f)
                        KuroEventBus.postSettingsChanged()
                    }
                }
                override fun onStartTrackingTouch(seekBar: SeekBar?) {}
                override fun onStopTrackingTouch(seekBar: SeekBar?) {}
            })
        }
        styleCard.addView(scaleSeekBar)

        val opacityHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(12) }
        }
        opacityHeader.addView(TextView(this).apply {
            text = t("label_opacity")
            setTextColor(0xFFE6ECF7.toInt())
            textSize = 14f
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        opacityValueText = TextView(this).apply {
            text = "100%"
            setTextColor(0xFFC8F538.toInt())
            textSize = 13.5f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x16C8F538, 8)
            setPadding(dp(8), dp(3), dp(8), dp(3))
            setOnClickListener {
                KuroPrefs.setOpacity(this@MainActivity, 1.0f)
                KuroEventBus.postSettingsChanged()
                refreshAllUi()
                Toast.makeText(this@MainActivity, t("toast_opacity_reset"), Toast.LENGTH_SHORT).show()
            }
        }
        opacityHeader.addView(opacityValueText)
        styleCard.addView(opacityHeader)

        opacitySeekBar = SeekBar(this).apply {
            max = 80
            progress = (KuroPrefs.getOpacity(this@MainActivity) * 100).roundToInt() - 20
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                    val pct = (progress + 20).coerceIn(20, 100)
                    opacityValueText.text = "$pct%"
                    if (fromUser) {
                        KuroPrefs.setOpacity(this@MainActivity, pct / 100f)
                        KuroEventBus.postSettingsChanged()
                    }
                }
                override fun onStartTrackingTouch(seekBar: SeekBar?) {}
                override fun onStopTrackingTouch(seekBar: SeekBar?) {}
            })
        }
        styleCard.addView(opacitySeekBar)

        val resetPosRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(12) }
        }
        resetPosRow.addView(TextView(this).apply {
            text = t("label_reset_pos")
            setTextColor(0xFF8C9AB3.toInt())
            textSize = 12f
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                rightMargin = dp(8)
            }
        })
        resetPosRow.addView(TextView(this).apply {
            text = t("btn_reset_pos")
            setTextColor(0xFFDCE4F2.toInt())
            textSize = 12.5f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x18FFFFFF, 10, 0x26FFFFFF, 1)
            setPadding(dp(12), dp(7), dp(12), dp(7))
            setOnClickListener {
                KuroPrefs.clearOverlayPos(this@MainActivity)
                if (KuroEventBus.overlayRunning.get()) {
                    val intent = Intent(this@MainActivity, KuroOverlayService::class.java)
                        .setAction(KuroOverlayService.ACTION_RESET_POS)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        startForegroundService(intent)
                    } else {
                        startService(intent)
                    }
                }
                Toast.makeText(this@MainActivity, t("toast_pos_reset"), Toast.LENGTH_SHORT).show()
            }
        })
        styleCard.addView(resetPosRow)

        // Switches & Peripherals Card
        val switchCard = makeCard(root, t("card_switches"))
        swHandover = addSwitchRow(
            switchCard,
            t("sw_handover_title"),
            t("sw_handover_desc")
        ) { checked ->
            KuroPrefs.setLaoWuHandoverEnabled(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swTouchThrough = addSwitchRow(
            switchCard,
            t("sw_lock_title"),
            t("sw_lock_desc")
        ) { checked ->
            KuroPrefs.setTouchThroughLocked(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swPrivacy = addSwitchRow(
            switchCard,
            t("sw_privacy_title"),
            t("sw_privacy_desc")
        ) { checked ->
            KuroPrefs.setPrivacyGuardEnabled(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swBubbles = addSwitchRow(
            switchCard,
            t("sw_bubbles_title"),
            t("sw_bubbles_desc")
        ) { checked ->
            KuroPrefs.setShowKeyBubbles(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swShowMouse = addSwitchRow(
            switchCard,
            t("sw_mouse_title"),
            t("sw_mouse_desc")
        ) { checked ->
            KuroPrefs.setShowMouse(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swMasterMute = addSwitchRow(
            switchCard,
            t("sw_mute_title"),
            t("sw_mute_desc")
        ) { checked ->
            KuroPrefs.setMasterMuted(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        val volumeHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        volumeHeader.addView(TextView(this).apply {
            text = t("label_volume")
            setTextColor(0xFFE6ECF7.toInt())
            textSize = 13.5f
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        volumeValueText = TextView(this).apply {
            text = "100%"
            setTextColor(0xFFC8F538.toInt())
            textSize = 13f
            typeface = Typeface.DEFAULT_BOLD
            background = roundedBg(0x16C8F538, 8)
            setPadding(dp(8), dp(3), dp(8), dp(3))
            setOnClickListener {
                KuroPrefs.setMasterVolume(this@MainActivity, 1.0f)
                KuroEventBus.postSettingsChanged()
                refreshAllUi()
                Toast.makeText(this@MainActivity, t("toast_volume_reset"), Toast.LENGTH_SHORT).show()
            }
        }
        volumeHeader.addView(volumeValueText)
        switchCard.addView(volumeHeader)
        volumeSeekBar = SeekBar(this).apply {
            max = 100
            progress = (KuroPrefs.getMasterVolume(this@MainActivity) * 100).roundToInt().coerceIn(0, 100)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(4) }
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                    val pct = progress.coerceIn(0, 100)
                    volumeValueText.text = "$pct%"
                    if (fromUser) {
                        KuroPrefs.setMasterVolume(this@MainActivity, pct / 100f)
                        KuroEventBus.postSettingsChanged()
                    }
                }
                override fun onStartTrackingTouch(seekBar: SeekBar?) {}
                override fun onStopTrackingTouch(seekBar: SeekBar?) {}
            })
        }
        switchCard.addView(volumeSeekBar)
        addDivider(switchCard)
        swSound = addSwitchRow(
            switchCard,
            t("sw_sound_title"),
            t("sw_sound_desc")
        ) { checked ->
            KuroPrefs.setSoundEnabled(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swIdlePurr = addSwitchRow(
            switchCard,
            t("sw_idle_purr_title"),
            t("sw_idle_purr_desc")
        ) { checked ->
            KuroPrefs.setIdlePurrEnabled(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swTypingSound = addSwitchRow(
            switchCard,
            t("sw_typing_title"),
            t("sw_typing_desc")
        ) { checked ->
            KuroPrefs.setTypingSoundEnabled(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swHeadphones = addSwitchRow(
            switchCard,
            t("sw_headphones_title"),
            t("sw_headphones_desc")
        ) { checked ->
            KuroPrefs.setHeadphonesEnabled(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        addSubLabel(switchCard, t("label_gamepad"), topMarginDp = 2)
        val gpRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        btnGpAuto = makeSegButton(t("gp_auto")) {
            KuroPrefs.setGamepadMode(this, "auto")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnGpOn = makeSegButton(t("gp_on")) {
            KuroPrefs.setGamepadMode(this, "on")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        btnGpOff = makeSegButton(t("gp_off")) {
            KuroPrefs.setGamepadMode(this, "off")
            KuroEventBus.postSettingsChanged()
            refreshAllUi()
        }
        gpRow.addView(btnGpAuto)
        gpRow.addView(btnGpOn)
        gpRow.addView(btnGpOff)
        switchCard.addView(gpRow)
        addDivider(switchCard)
        swTablet = addSwitchRow(
            switchCard,
            t("sw_tablet_title"),
            t("sw_tablet_desc")
        ) { checked ->
            KuroPrefs.setTabletEnabled(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swNightLamp = addSwitchRow(
            switchCard,
            t("sw_night_lamp_title"),
            t("sw_night_lamp_desc")
        ) { checked ->
            KuroPrefs.setCompanionNightLampEnabled(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swEdgePeek = addSwitchRow(
            switchCard,
            t("sw_edge_peek_title"),
            t("sw_edge_peek_desc")
        ) { checked ->
            KuroPrefs.setEdgePeekEnabled(this, checked)
            KuroEventBus.postSettingsChanged()
        }
        addDivider(switchCard)
        swFpsEco = addSwitchRow(
            switchCard,
            t("sw_fps_title"),
            t("sw_fps_desc")
        ) { checked ->
            KuroPrefs.setFpsCap(this, if (checked) 30 else 0)
            KuroEventBus.postSettingsChanged()
        }

        // 9-Language Selector Card
        val langCard = makeCard(root, t("card_lang"))
        val langScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
        }
        val langRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        KuroI18n.LANG_OPTIONS.forEachIndexed { idx, opt ->
            val btn = TextView(this).apply {
                text = opt.label
                textSize = 12.5f
                typeface = Typeface.DEFAULT_BOLD
                setPadding(dp(12), dp(8), dp(12), dp(8))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply {
                    if (idx > 0) leftMargin = dp(6)
                }
                setOnClickListener {
                    if (KuroPrefs.getLanguage(this@MainActivity) != opt.code) {
                        KuroPrefs.setLanguage(this@MainActivity, opt.code)
                        KuroEventBus.postSettingsChanged()
                        recreate()
                    }
                }
            }
            langButtons[opt.code] = btn
            langRow.addView(btn)
        }
        langScroll.addView(langRow)
        langCard.addView(langScroll)

        // Built-in Live Test Card
        val testCard = makeCard(root, t("card_test"))
        val normalInput = EditText(this).apply {
            hint = t("hint_normal")
            setHintTextColor(0xFF6B7791.toInt())
            setTextColor(0xFFF4F6FA.toInt())
            textSize = 13.5f
            background = roundedBg(0xFF0D111A.toInt(), 12, 0x2EFFFFFF, 1)
            setPadding(dp(12), dp(11), dp(12), dp(11))
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                    inAppPrivacyActive = false
                    KuroEventBus.postPrivacyChanged(false)
                    if (count == 0 && before > 0) {
                        KuroEventBus.postTypingBurst(1, "delete")
                    } else if (count > 0) {
                        val sinceSensor = System.currentTimeMillis() - KuroEventBus.lastImeSensorEmitMs
                        if (count > 3 || sinceSensor >= 135L) {
                            KuroEventBus.postTypingBurst(count.coerceAtMost(3), "char")
                        }
                    }
                }
                override fun afterTextChanged(s: Editable?) {}
            })
            setOnFocusChangeListener { _, hasFocus ->
                if (hasFocus) {
                    inAppPrivacyActive = false
                    KuroEventBus.postPrivacyChanged(false)
                }
            }
        }
        testCard.addView(normalInput)

        val pwdInput = EditText(this).apply {
            hint = t("hint_pwd")
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            setHintTextColor(0xFF6B7791.toInt())
            setTextColor(0xFFF4F6FA.toInt())
            textSize = 13.5f
            background = roundedBg(0xFF0D111A.toInt(), 12, 0x33FFD859, 1)
            setPadding(dp(12), dp(11), dp(12), dp(11))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
            setOnFocusChangeListener { _, hasFocus ->
                inAppPrivacyActive = hasFocus
                KuroEventBus.postPrivacyChanged(hasFocus && KuroPrefs.isPrivacyGuardEnabled(this@MainActivity))
            }
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                    if (KuroPrefs.isPrivacyGuardEnabled(this@MainActivity)) {
                        inAppPrivacyActive = true
                        KuroEventBus.postPrivacyChanged(true)
                        KuroEventBus.postPrivacyTyping()
                    }
                }
                override fun afterTextChanged(s: Editable?) {}
            })
        }
        testCard.addView(pwdInput)

        // Footer Tip
        root.addView(TextView(this).apply {
            text = t("footer")
            gravity = Gravity.CENTER
            setTextColor(0xFF6F7B94.toInt())
            textSize = 11.5f
            setLineSpacing(dp(3).toFloat(), 1f)
            setPadding(0, dp(16), 0, dp(6))
        })

        return scroll
    }

    private fun addSubLabel(parent: LinearLayout, label: String, topMarginDp: Int = 14): TextView {
        val tv = TextView(this).apply {
            text = label
            setTextColor(0xFFE6ECF7.toInt())
            textSize = 13.5f
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(topMarginDp) }
        }
        parent.addView(tv)
        return tv
    }

    private fun makeCard(parent: LinearLayout, title: String): LinearLayout {
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg(0xFF141926.toInt(), 18, 0x22FFFFFF, 1)
            setPadding(dp(15), dp(14), dp(15), dp(14))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(14) }
        }
        card.addView(TextView(this).apply {
            text = title
            setTextColor(0xFF9FB0CB.toInt())
            textSize = 12.5f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(0, 0, 0, dp(10))
        })
        parent.addView(card)
        return card
    }

    private fun addDivider(parent: LinearLayout) {
        parent.addView(View(this).apply {
            setBackgroundColor(0x18FFFFFF)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)).apply {
                topMargin = dp(10)
                bottomMargin = dp(10)
            }
        })
    }

    private fun addPermissionRow(
        parent: LinearLayout,
        title: String,
        desc: String,
        btnText: String,
        onClick: () -> Unit
    ): Pair<TextView, TextView> {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                rightMargin = dp(10)
            }
        }
        val titleRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        titleRow.addView(TextView(this).apply {
            text = title
            setTextColor(0xFFF4F6FA.toInt())
            textSize = 14.5f
            typeface = Typeface.DEFAULT_BOLD
        })
        val badge = TextView(this).apply {
            text = t("badge_disabled")
            textSize = 11f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(7), dp(2), dp(7), dp(2))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { leftMargin = dp(8) }
        }
        titleRow.addView(badge)
        col.addView(titleRow)
        col.addView(TextView(this).apply {
            text = desc
            setTextColor(0xFF8C9AB3.toInt())
            textSize = 12f
            setPadding(0, dp(3), 0, 0)
        })
        row.addView(col)

        val btn = TextView(this).apply {
            text = btnText
            textSize = 12.5f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(12), dp(7), dp(12), dp(7))
            setOnClickListener { onClick() }
        }
        row.addView(btn)
        parent.addView(row)
        return badge to btn
    }

    private fun makeSegButton(label: String, onClick: () -> Unit): TextView {
        return TextView(this).apply {
            text = label
            gravity = Gravity.CENTER
            textSize = 12.5f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(6), dp(9), dp(6), dp(9))
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                setMargins(dp(2), 0, dp(2), 0)
            }
            setOnClickListener { onClick() }
        }
    }

    private fun addSwitchRow(
        parent: LinearLayout,
        title: String,
        desc: String,
        onToggle: (Boolean) -> Unit
    ): SwitchCompat {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                rightMargin = dp(10)
            }
        }
        col.addView(TextView(this).apply {
            text = title
            setTextColor(0xFFF0F4FA.toInt())
            textSize = 14f
            typeface = Typeface.DEFAULT_BOLD
        })
        col.addView(TextView(this).apply {
            text = desc
            setTextColor(0xFF8795AE.toInt())
            textSize = 11.5f
            setPadding(0, dp(2), 0, 0)
        })
        row.addView(col)

        val sw = SwitchCompat(this).apply {
            setOnCheckedChangeListener { _, isChecked ->
                if (!updatingUi) onToggle(isChecked)
            }
        }
        row.addView(sw)
        parent.addView(row)
        return sw
    }

    private fun onClickMainToggle() {
        val now = SystemClock.uptimeMillis()
        if (now - lastOverlayToggleAtMs < 400L) {
            return
        }
        lastOverlayToggleAtMs = now
        val running = KuroEventBus.overlayRunning.get()
        val canDraw = Settings.canDrawOverlays(this)
        if (running) {
            KuroOverlayService.stop(this)
            refreshAllUi()
            return
        }
        if (!canDraw) {
            Toast.makeText(this, t("toast_need_overlay"), Toast.LENGTH_SHORT).show()
            startActivity(
                Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:$packageName")
                )
            )
            return
        }
        if (previewFishingActive) {
            stopPreviewFishing()
        }
        if (previewCafeActive) {
            stopPreviewCafe()
        }
        KuroOverlayService.start(this)
        refreshAllUi()
    }

    private fun onClickPlazaImport() {
        if (plazaImporting) return
        val raw = plazaCodeInput.text?.toString()?.trim() ?: ""
        if (raw.isEmpty()) {
            Toast.makeText(this, t("toast_plaza_empty"), Toast.LENGTH_SHORT).show()
            return
        }
        plazaImporting = true
        btnPlazaImport.text = t("btn_plaza_importing")
        KuroPlazaImporter.importAsync(this, raw) { result ->
            plazaImporting = false
            if (::btnPlazaImport.isInitialized) {
                btnPlazaImport.text = t("btn_plaza_import")
            }
            when (result) {
                is KuroPlazaImportResult.SkinSuccess -> {
                    plazaCodeInput.setText("")
                    if (KuroPrefs.isVisitEnabled(this)) {
                        KuroVisitManager.updateProfile(this, breed = result.summary.id)
                    }
                    Toast.makeText(
                        this,
                        String.format(t("toast_plaza_imported_fmt"), result.summary.name),
                        Toast.LENGTH_SHORT
                    ).show()
                    refreshAllUi()
                }
                is KuroPlazaImportResult.AccessorySuccess -> {
                    plazaCodeInput.setText("")
                    Toast.makeText(
                        this,
                        String.format(t("toast_plaza_acc_imported_fmt"), result.entry.name),
                        Toast.LENGTH_SHORT
                    ).show()
                    refreshAllUi()
                }
                is KuroPlazaImportResult.Error -> {
                    Toast.makeText(this, result.message, Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun refreshImportedWardrobeUi() {
        if (!::importedSkinsSection.isInitialized || !::importedAccSection.isInitialized) return
        val curBreed = KuroPrefs.getBreed(this)
        val skins = KuroWardrobeStore.listSkins(this)
        importedSkinsRow.removeAllViews()
        if (skins.isEmpty()) {
            importedSkinsSection.visibility = View.GONE
        } else {
            importedSkinsSection.visibility = View.VISIBLE
            skins.forEachIndexed { idx, skin ->
                val selected = skin.id == curBreed
                val pill = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    background = if (selected) {
                        roundedBg(0xFFC8F538.toInt(), 12)
                    } else {
                        roundedBg(0x16FFFFFF, 12, 0x26FFFFFF, 1)
                    }
                    setPadding(dp(10), dp(7), dp(6), dp(7))
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { if (idx > 0) leftMargin = dp(8) }
                    setOnClickListener {
                        KuroPrefs.setBreed(this@MainActivity, skin.id)
                        if (isNonCatBreed(skin.id) && previewTreatActive) stopPreviewTreat()
                        if (isCafeUnsupportedBreed(skin.id) && previewCafeActive) stopPreviewCafe()
                        if (KuroPrefs.isVisitEnabled(this@MainActivity)) {
                            KuroVisitManager.updateProfile(this@MainActivity, breed = skin.id)
                        }
                        KuroEventBus.postSettingsChanged()
                        refreshAllUi()
                    }
                    setOnLongClickListener {
                        KuroWardrobeStore.deleteSkin(this@MainActivity, skin.id)
                        Toast.makeText(this@MainActivity, t("toast_plaza_deleted"), Toast.LENGTH_SHORT).show()
                        refreshAllUi()
                        true
                    }
                }
                pill.addView(TextView(this).apply {
                    text = "🎨 ${skin.name}"
                    textSize = 12.5f
                    typeface = Typeface.DEFAULT_BOLD
                    setTextColor(if (selected) 0xFF0B0E15.toInt() else 0xFFE6ECF7.toInt())
                })
                pill.addView(TextView(this).apply {
                    text = " ×"
                    textSize = 13f
                    typeface = Typeface.DEFAULT_BOLD
                    setTextColor(if (selected) 0xFF3A4458.toInt() else 0xFFFF9696.toInt())
                    setPadding(dp(5), 0, dp(4), 0)
                    setOnClickListener {
                        KuroWardrobeStore.deleteSkin(this@MainActivity, skin.id)
                        Toast.makeText(this@MainActivity, t("toast_plaza_deleted"), Toast.LENGTH_SHORT).show()
                        refreshAllUi()
                    }
                })
                importedSkinsRow.addView(pill)
            }
        }

        val accs = KuroWardrobeStore.listAccessories(this)
        importedAccRow.removeAllViews()
        if (accs.isEmpty()) {
            importedAccSection.visibility = View.GONE
        } else {
            importedAccSection.visibility = View.VISIBLE
            accs.forEachIndexed { idx, acc ->
                val equipped = KuroWardrobeStore.isAccessoryEquipped(this, acc)
                val pill = TextView(this).apply {
                    text = if (equipped) "✓ ${acc.name}" else acc.name
                    textSize = 12f
                    typeface = Typeface.DEFAULT_BOLD
                    setTextColor(if (equipped) 0xFF0B0E15.toInt() else 0xFFDCE4F2.toInt())
                    background = if (equipped) {
                        roundedBg(0xFF7DD3FC.toInt(), 10)
                    } else {
                        roundedBg(0x16FFFFFF, 10, 0x26FFFFFF, 1)
                    }
                    setPadding(dp(11), dp(7), dp(11), dp(7))
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { if (idx > 0) leftMargin = dp(7) }
                    setOnClickListener {
                        KuroWardrobeStore.toggleAccessory(this@MainActivity, acc.id)
                        refreshImportedWardrobeUi()
                    }
                    setOnLongClickListener {
                        KuroWardrobeStore.deleteAccessory(this@MainActivity, acc.id)
                        refreshImportedWardrobeUi()
                        true
                    }
                }
                importedAccRow.addView(pill)
            }
        }
    }

    private fun refreshVisitUi(snapshotJson: String = KuroVisitManager.getSnapshotJson(this)) {
        if (!::swVisitEnable.isInitialized) return
        val snap = try {
            JSONObject(snapshotJson)
        } catch (_: Throwable) {
            return
        }
        val prevUpdating = updatingUi
        updatingUi = true
        try {
            val enabled = snap.optBoolean("enabled", false)
            if (swVisitEnable.isChecked != enabled) {
                swVisitEnable.isChecked = enabled
            }
            val st = snap.optString("status", "offline")
            val onlineCount = snap.optInt("onlineCount", 0)
            when (st) {
                "online" -> {
                    visitStatusBadge.text = String.format(t("visit_status_online_fmt"), onlineCount)
                    visitStatusBadge.setTextColor(0xFF0B0E15.toInt())
                    visitStatusBadge.background = roundedBg(0xFFC8F538.toInt(), 99)
                }
                "connecting" -> {
                    visitStatusBadge.text = t("visit_status_connecting")
                    visitStatusBadge.setTextColor(0xFFFFD859.toInt())
                    visitStatusBadge.background = roundedBg(0x26FFD859, 99)
                }
                "reconnecting" -> {
                    visitStatusBadge.text = t("visit_status_reconnecting")
                    visitStatusBadge.setTextColor(0xFFFFD859.toInt())
                    visitStatusBadge.background = roundedBg(0x26FFD859, 99)
                }
                else -> {
                    visitStatusBadge.text = t("visit_status_offline")
                    visitStatusBadge.setTextColor(0xFF9AA8C0.toInt())
                    visitStatusBadge.background = roundedBg(0x1AFFFFFF, 99)
                }
            }

            val myUid = snap.optString("myUid", KuroPrefs.getOrCreateVisitUid(this))
            currentMyVisitUid = myUid
            visitMyUidText.text = String.format(t("visit_my_uid_fmt"), myUid)

            val myNick = snap.optString("myNick", KuroPrefs.getVisitNick(this))
            if (!visitNickInput.hasFocus() && visitNickInput.text?.toString() != myNick) {
                visitNickInput.setText(myNick)
            }

            val policy = snap.optString("doorPolicy", "friends")
            visitDoorButtons.forEach { (k, tv) -> styleSeg(tv, k == policy) }

            val matching = snap.optBoolean("matching", false)
            val queueSize = snap.optInt("matchQueueSize", 0)
            btnMatchCancel.visibility = if (matching) View.VISIBLE else View.GONE
            if (matching) {
                visitMatchingText.text = String.format(t("visit_matching_fmt"), queueSize)
                visitMatchingText.visibility = View.VISIBLE
            } else {
                visitMatchingText.visibility = View.GONE
            }

            val outgoing = snap.optJSONObject("outgoingKnock")
            btnVisitCancelKnock.visibility = if (outgoing != null) View.VISIBLE else View.GONE

            val notice = snap.optString("notice", "").trim()
            if (notice.isNotEmpty()) {
                visitNoticeText.text = notice
                visitNoticeText.visibility = View.VISIBLE
            } else {
                visitNoticeText.visibility = View.GONE
            }

            val pending = snap.optJSONObject("pendingKnock")
            if (pending != null) {
                val fromUid = pending.optString("fromUid", "")
                currentIncomingKnockFromUid = fromUid
                val fromNick = pending.optString("fromNick", "").ifBlank { fromUid.ifBlank { "KuroCat" } }
                val knockMsg = String.format(t("visit_incoming_knock_fmt"), fromNick)
                visitIncomingKnockTitle.text = knockMsg
                visitIncomingKnockBox.visibility = View.VISIBLE
                if (fromUid.isNotEmpty() && fromUid != lastDialogKnockFromUid && !isFinishing && !isDestroyed) {
                    lastDialogKnockFromUid = fromUid
                    incomingKnockDialog?.dismiss()
                    incomingKnockDialog = AlertDialog.Builder(this)
                        .setTitle(t("card_visit"))
                        .setMessage(knockMsg)
                        .setCancelable(true)
                        .setPositiveButton(t("btn_visit_accept")) { _, _ ->
                            KuroVisitManager.replyKnock(this@MainActivity, fromUid, true)
                            mainScrollView.post { mainScrollView.smoothScrollTo(0, 0) }
                        }
                        .setNegativeButton(t("btn_visit_decline")) { _, _ ->
                            KuroVisitManager.replyKnock(this@MainActivity, fromUid, false)
                        }
                        .setOnDismissListener {
                            incomingKnockDialog = null
                        }
                        .show()
                }
            } else {
                currentIncomingKnockFromUid = null
                lastDialogKnockFromUid = null
                incomingKnockDialog?.dismiss()
                incomingKnockDialog = null
                visitIncomingKnockBox.visibility = View.GONE
            }

            val reqs = snap.optJSONArray("incomingFriendRequests")
            visitFriendReqsContainer.removeAllViews()
            if (reqs != null && reqs.length() > 0) {
                visitFriendReqsContainer.visibility = View.VISIBLE
                for (i in 0 until reqs.length()) {
                    val req = reqs.optJSONObject(i) ?: continue
                    val reqId = req.optString("reqId", "")
                    val fromUid = req.optString("fromUid", "")
                    val fromNick = req.optString("fromNick", "").ifBlank { fromUid }
                    val row = LinearLayout(this).apply {
                        orientation = LinearLayout.HORIZONTAL
                        gravity = Gravity.CENTER_VERTICAL
                        background = roundedBg(0x1CFACC15, 10, 0x44FACC15, 1)
                        setPadding(dp(10), dp(8), dp(10), dp(8))
                        layoutParams = LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        ).apply { if (i > 0) topMargin = dp(6) }
                    }
                    row.addView(TextView(this).apply {
                        text = String.format(t("visit_friend_req_fmt"), fromNick, fromUid)
                        setTextColor(0xFFF4F6FA.toInt())
                        textSize = 12f
                        layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                            rightMargin = dp(6)
                        }
                    })
                    row.addView(TextView(this).apply {
                        text = t("btn_visit_agree")
                        setTextColor(0xFF0B0E15.toInt())
                        textSize = 11.5f
                        typeface = Typeface.DEFAULT_BOLD
                        background = roundedBg(0xFFC8F538.toInt(), 8)
                        setPadding(dp(9), dp(5), dp(9), dp(5))
                        layoutParams = LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        ).apply { rightMargin = dp(5) }
                        setOnClickListener {
                            KuroVisitManager.replyUidFriendRequest(this@MainActivity, reqId, fromUid, true)
                        }
                    })
                    row.addView(TextView(this).apply {
                        text = t("btn_visit_reject")
                        setTextColor(0xFFDCE4F2.toInt())
                        textSize = 11.5f
                        background = roundedBg(0x1EFFFFFF, 8)
                        setPadding(dp(9), dp(5), dp(9), dp(5))
                        setOnClickListener {
                            KuroVisitManager.replyUidFriendRequest(this@MainActivity, reqId, fromUid, false)
                        }
                    })
                    visitFriendReqsContainer.addView(row)
                }
            } else {
                visitFriendReqsContainer.visibility = View.GONE
            }

            val room = snap.optJSONObject("room")
            if (room != null) {
                visitActiveRoomBox.visibility = View.VISIBLE
                val peer = room.optJSONObject("peer")
                val peerNick = peer?.optString("nick", "")?.ifBlank { peer.optString("uid", "KuroCat") } ?: "KuroCat"
                visitRoomHeaderText.text = String.format(t("visit_room_header_fmt"), peerNick)
                val freeChat = room.optBoolean("freeChatUnlocked", false)
                val anon = room.optBoolean("anonymous", false)
                val friendState = room.optString("friendState", "none")
                currentInRoomFriendState = friendState
                visitFreeChatRow.visibility = if (freeChat) View.VISIBLE else View.GONE
                val showFriendBtn = anon && friendState != "friends"
                btnVisitReqFriend.visibility = if (showFriendBtn) View.VISIBLE else View.GONE
                btnVisitReqFriend.text = when (friendState) {
                    "received" -> "✓ ${t("btn_visit_agree")} · ${t("btn_visit_req_friend")}"
                    "sent" -> "⏳ ${t("btn_visit_req_friend")}"
                    else -> t("btn_visit_req_friend")
                }
                val myProp = snap.optString("myGuestProp", "cushion")
                visitPropButtons.forEach { (k, tv) -> styleSeg(tv, k == myProp) }
            } else {
                visitActiveRoomBox.visibility = View.GONE
            }

            val friends = snap.optJSONArray("friends")
            visitFriendsContainer.removeAllViews()
            if (friends == null || friends.length() == 0) {
                visitFriendsContainer.addView(TextView(this).apply {
                    text = t("visit_friends_empty")
                    setTextColor(0xFF7D8BA6.toInt())
                    textSize = 11.5f
                    setPadding(0, dp(2), 0, dp(2))
                })
            } else {
                for (i in 0 until friends.length()) {
                    val f = friends.optJSONObject(i) ?: continue
                    val uid = f.optString("uid", "")
                    val displayName = f.optString("displayName", uid).ifBlank { uid }
                    val online = f.optBoolean("online", false)
                    val row = LinearLayout(this).apply {
                        orientation = LinearLayout.HORIZONTAL
                        gravity = Gravity.CENTER_VERTICAL
                        background = roundedBg(0x12FFFFFF, 10, 0x1EFFFFFF, 1)
                        setPadding(dp(10), dp(8), dp(8), dp(8))
                        layoutParams = LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        ).apply { if (i > 0) topMargin = dp(6) }
                    }
                    val infoCol = LinearLayout(this).apply {
                        orientation = LinearLayout.VERTICAL
                        layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                            rightMargin = dp(6)
                        }
                    }
                    infoCol.addView(TextView(this).apply {
                        text = "${if (online) t("visit_online_dot") else t("visit_offline_dot")}  $displayName"
                        setTextColor(if (online) 0xFFF4F6FA.toInt() else 0xFFA6B4CC.toInt())
                        textSize = 12.5f
                        typeface = Typeface.DEFAULT_BOLD
                    })
                    infoCol.addView(TextView(this).apply {
                        text = uid
                        setTextColor(0xFF7D8BA6.toInt())
                        textSize = 11f
                    })
                    row.addView(infoCol)
                    row.addView(TextView(this).apply {
                        text = t("btn_visit_knock")
                        setTextColor(if (online) 0xFF0B0E15.toInt() else 0xFF9AA8C0.toInt())
                        textSize = 11.5f
                        typeface = Typeface.DEFAULT_BOLD
                        background = if (online) roundedBg(0xFFC8F538.toInt(), 8) else roundedBg(0x18FFFFFF, 8)
                        setPadding(dp(9), dp(5), dp(9), dp(5))
                        layoutParams = LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        ).apply { rightMargin = dp(5) }
                        setOnClickListener {
                            val err = KuroVisitManager.knock(this@MainActivity, uid)
                            if (err != null) {
                                Toast.makeText(this@MainActivity, err, Toast.LENGTH_SHORT).show()
                            }
                        }
                    })
                    row.addView(TextView(this).apply {
                        text = "×"
                        setTextColor(0xFFFF9696.toInt())
                        textSize = 13f
                        typeface = Typeface.DEFAULT_BOLD
                        background = roundedBg(0x1EFF5C5C, 8)
                        setPadding(dp(8), dp(4), dp(8), dp(4))
                        setOnClickListener {
                            KuroVisitManager.removeFriend(this@MainActivity, uid)
                        }
                    })
                    visitFriendsContainer.addView(row)
                }
            }
        } finally {
            updatingUi = prevUpdating
        }
    }

    private fun refreshAllUi() {
        updatingUi = true
        try {
            val hasOverlay = Settings.canDrawOverlays(this)
            val hasA11y = isAccessibilityEnabled()
            val running = KuroEventBus.overlayRunning.get()

            if (hasOverlay) {
                overlayStatusBadge.text = t("badge_enabled")
                overlayStatusBadge.setTextColor(0xFF0B0E15.toInt())
                overlayStatusBadge.background = roundedBg(0xFFC8F538.toInt(), 99)
                overlayPermBtn.text = t("btn_ready")
                overlayPermBtn.setTextColor(0xFF9AA8C0.toInt())
                overlayPermBtn.background = roundedBg(0x18FFFFFF, 10)
            } else {
                overlayStatusBadge.text = t("badge_required")
                overlayStatusBadge.setTextColor(0xFFFFD859.toInt())
                overlayStatusBadge.background = roundedBg(0x26FFD859, 99)
                overlayPermBtn.text = t("btn_enable")
                overlayPermBtn.setTextColor(0xFF0B0E15.toInt())
                overlayPermBtn.background = roundedBg(0xFFC8F538.toInt(), 10)
            }

            if (hasA11y) {
                a11yStatusBadge.text = t("badge_enabled")
                a11yStatusBadge.setTextColor(0xFF0B0E15.toInt())
                a11yStatusBadge.background = roundedBg(0xFF5CC8FF.toInt(), 99)
                a11yPermBtn.text = t("btn_ready")
                a11yPermBtn.setTextColor(0xFF9AA8C0.toInt())
                a11yPermBtn.background = roundedBg(0x18FFFFFF, 10)
            } else {
                a11yStatusBadge.text = t("badge_disabled")
                a11yStatusBadge.setTextColor(0xFF9AA8C0.toInt())
                a11yStatusBadge.background = roundedBg(0x1AFFFFFF, 99)
                a11yPermBtn.text = t("btn_enable")
                a11yPermBtn.setTextColor(0xFF0B0E15.toInt())
                a11yPermBtn.background = roundedBg(0xFF5CC8FF.toInt(), 10)
            }

            if (running) {
                mainToggleBtn.text = t("btn_stop")
                mainToggleBtn.setTextColor(0xFFFF9696.toInt())
                mainToggleBtn.background = roundedBg(0x2BFF5C5C, 16, 0x66FF5C5C, 1)
            } else {
                mainToggleBtn.text = t("btn_start")
                mainToggleBtn.setTextColor(0xFF0B0E15.toInt())
                mainToggleBtn.background = roundedBg(0xFFC8F538.toInt(), 16)
            }

            val curBreed = KuroPrefs.getBreed(this)
            if (isNonCatBreed(curBreed) && previewTreatActive) {
                stopPreviewTreat()
            }
            KuroPrefs.SKINS.forEach { skin ->
                val tv = skinButtons[skin.id] ?: return@forEach
                if (skin.id == curBreed) {
                    tv.setTextColor(0xFF0B0E15.toInt())
                    tv.background = roundedBg(skin.accentHex, 12)
                } else {
                    tv.setTextColor(0xFFDCE4F2.toInt())
                    tv.background = roundedBg(0x14FFFFFF, 12, 0x22FFFFFF, 1)
                }
            }

            val curRender = KuroPrefs.getRenderMode(this)
            styleSeg(btnRender3d, curRender == "3d")
            styleSeg(btnRender3dFlat, curRender == "3d-flat")
            styleSeg(btnRender2d, curRender == "2d")

            val curCollar = KuroPrefs.getCollarColor(this)
            val collarAllowed = !isNonCatBreed(curBreed)
            collarLabelView.visibility = if (collarAllowed) View.VISIBLE else View.GONE
            collarRowView.visibility = if (collarAllowed) View.VISIBLE else View.GONE
            collarButtons.forEach { (id, tv) -> styleSeg(tv, id == curCollar) }
            nameTagContainer.visibility = if (collarAllowed && curCollar != "none") View.VISIBLE else View.GONE
            val tagEntry = KuroPrefs.getCatNameTagEntry(this, curBreed)
            val showNameTag = !tagEntry.hidden
            if (swNameTag.isChecked != showNameTag) {
                swNameTag.isChecked = showNameTag
            }
            nameTagEditorBox.visibility = if (showNameTag) View.VISIBLE else View.GONE
            if (lastNameTagBreedId != curBreed || !nameTagInput.hasFocus()) {
                lastNameTagBreedId = curBreed
                if (nameTagInput.text?.toString() != tagEntry.name) {
                    nameTagInput.setText(tagEntry.name)
                }
            }
            nameTagMaterialButtons.forEach { (mat, tv) -> styleSeg(tv, mat == tagEntry.material) }

            val fishingState = KuroPrefs.getFishingState(this).copy(active = isAnyFishingActiveNow())
            refreshImportedWardrobeUi()
            refreshTreatUi(fishingState)
            refreshFishingUi(fishingState)
            refreshKnittingUi()
            refreshCafeUi()
            refreshVisitUi()

            val curLayout = KuroPrefs.getLayout(this)
            styleSeg(btnLayout65, curLayout == "65")
            styleSeg(btnLayout98, curLayout == "98")
            styleSeg(btnLayout108, curLayout == "108")
            styleSeg(btnLayoutMac, curLayout == "macbook")

            val isViewer = KuroPrefs.getOrientation(this) == "viewer"
            styleSeg(btnOrientCat, !isViewer)
            styleSeg(btnOrientViewer, isViewer)

            val tailMode = KuroPrefs.getTailKeyMode(this)
            styleSeg(btnTailSmart, tailMode == "smart")
            styleSeg(btnTailEdge, tailMode == "edge")
            styleSeg(btnTailOff, tailMode == "off")

            val gpMode = KuroPrefs.getGamepadMode(this)
            styleSeg(btnGpAuto, gpMode == "auto")
            styleSeg(btnGpOn, gpMode == "on")
            styleSeg(btnGpOff, gpMode == "off")

            val curLang = KuroPrefs.getLanguage(this)
            langButtons.forEach { (code, tv) ->
                if (code == curLang) {
                    tv.setTextColor(0xFF0B0E15.toInt())
                    tv.background = roundedBg(0xFFC8F538.toInt(), 10)
                } else {
                    tv.setTextColor(0xFFD1DAEB.toInt())
                    tv.background = roundedBg(0x14FFFFFF, 10)
                }
            }

            val pct = (KuroPrefs.getScale(this) * 100).roundToInt()
            scaleValueText.text = "$pct%"
            if (scaleSeekBar.progress != pct - 35) {
                scaleSeekBar.progress = (pct - 35).coerceIn(0, 105)
            }

            val opacityPct = (KuroPrefs.getOpacity(this) * 100).roundToInt().coerceIn(20, 100)
            opacityValueText.text = "$opacityPct%"
            if (opacitySeekBar.progress != opacityPct - 20) {
                opacitySeekBar.progress = (opacityPct - 20).coerceIn(0, 80)
            }

            if (swHandover.isChecked != KuroPrefs.isLaoWuHandoverEnabled(this)) {
                swHandover.isChecked = KuroPrefs.isLaoWuHandoverEnabled(this)
            }
            if (swTouchThrough.isChecked != KuroPrefs.isTouchThroughLocked(this)) {
                swTouchThrough.isChecked = KuroPrefs.isTouchThroughLocked(this)
            }
            if (swPrivacy.isChecked != KuroPrefs.isPrivacyGuardEnabled(this)) {
                swPrivacy.isChecked = KuroPrefs.isPrivacyGuardEnabled(this)
            }
            if (swBubbles.isChecked != KuroPrefs.isShowKeyBubbles(this)) {
                swBubbles.isChecked = KuroPrefs.isShowKeyBubbles(this)
            }
            if (swShowMouse.isChecked != KuroPrefs.isShowMouse(this)) {
                swShowMouse.isChecked = KuroPrefs.isShowMouse(this)
            }
            if (swMasterMute.isChecked != KuroPrefs.isMasterMuted(this)) {
                swMasterMute.isChecked = KuroPrefs.isMasterMuted(this)
            }
            val volPct = (KuroPrefs.getMasterVolume(this) * 100).roundToInt().coerceIn(0, 100)
            volumeValueText.text = "$volPct%"
            if (volumeSeekBar.progress != volPct) {
                volumeSeekBar.progress = volPct
            }
            if (swSound.isChecked != KuroPrefs.isSoundEnabled(this)) {
                swSound.isChecked = KuroPrefs.isSoundEnabled(this)
            }
            if (swIdlePurr.isChecked != KuroPrefs.isIdlePurrEnabled(this)) {
                swIdlePurr.isChecked = KuroPrefs.isIdlePurrEnabled(this)
            }
            if (swTypingSound.isChecked != KuroPrefs.isTypingSoundEnabled(this)) {
                swTypingSound.isChecked = KuroPrefs.isTypingSoundEnabled(this)
            }
            if (swHeadphones.isChecked != KuroPrefs.isHeadphonesEnabled(this)) {
                swHeadphones.isChecked = KuroPrefs.isHeadphonesEnabled(this)
            }
            if (swTablet.isChecked != KuroPrefs.isTabletEnabled(this)) {
                swTablet.isChecked = KuroPrefs.isTabletEnabled(this)
            }
            if (swNightLamp.isChecked != KuroPrefs.isCompanionNightLampEnabled(this)) {
                swNightLamp.isChecked = KuroPrefs.isCompanionNightLampEnabled(this)
            }
            if (::swEdgePeek.isInitialized && swEdgePeek.isChecked != KuroPrefs.isEdgePeekEnabled(this)) {
                swEdgePeek.isChecked = KuroPrefs.isEdgePeekEnabled(this)
            }
            val fpsEco = KuroPrefs.getFpsCap(this) == 30
            if (swFpsEco.isChecked != fpsEco) {
                swFpsEco.isChecked = fpsEco
            }
        } finally {
            updatingUi = false
        }

        refreshAquariumUi()
        refreshPianoUi()
        refreshWandUi()
        refreshSkillsUi()
        syncPreviewJs()
    }

    private fun styleSeg(tv: TextView, active: Boolean) {
        if (active) {
            tv.setTextColor(0xFF0B0E15.toInt())
            tv.background = roundedBg(0xFFC8F538.toInt(), 10)
        } else {
            tv.setTextColor(0xFFD1DAEB.toInt())
            tv.background = roundedBg(0x14FFFFFF, 10)
        }
    }

    private fun evalPreviewJs(script: String) {
        if (!previewReady) return
        previewWebView?.evaluateJavascript(script, null)
    }

    private fun syncPreviewJs() {
        val overlayUp = KuroEventBus.overlayRunning.get()
        val json = KuroPrefs.toJsJson(
            ctx = this,
            privacyActive = inAppPrivacyActive || KuroEventBus.privacyActive.get(),
            audioMuted = overlayUp,
            hostRole = "preview",
            countTypingKeys = !overlayUp
        )
        val escaped = JSONObject.quote(json)
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setSettings($escaped);")
    }

    private fun syncPreviewFishingStateJs(state: KuroFishingState) {
        val json = KuroPrefs.fishingStateToJson(state, forceInactive = !previewFishingActive).toString()
        val escaped = JSONObject.quote(json)
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.syncFishingState($escaped);")
    }

    private fun syncPreviewKnittingStateJs(state: KuroKnittingState) {
        val json = KuroPrefs.knittingStateToJson(state).toString()
        val escaped = JSONObject.quote(json)
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.syncKnittingState($escaped);")
    }

    override fun onTypingBurst(count: Int, kind: String) {
        val safeKind = JSONObject.quote(kind)
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onTypingBurst($count, $safeKind);")
    }

    override fun onHardwareKey(vk: Int, isDown: Boolean, repeat: Boolean) {
        if (isDown) {
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onKeyDown($vk, $repeat);")
        } else {
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onKeyUp($vk);")
        }
    }

    override fun onGamepadState(json: String) {
        val escaped = JSONObject.quote(json)
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onGamepadState($escaped);")
    }

    override fun onPrivacyChanged(active: Boolean) {
        val effective = active && KuroPrefs.isPrivacyGuardEnabled(this)
        if (effective && previewTreatActive) {
            stopPreviewTreat()
        }
        if (effective && previewFishingActive) {
            stopPreviewFishing()
        }
        if (effective && previewCafeActive) {
            stopPreviewCafe()
        }
        if (effective && previewPianoActive) {
            stopPreviewPiano()
        }
        if (effective && previewTeaserWandActive) {
            stopPreviewWand()
        }
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setPrivacyMode($effective);")
    }

    override fun onPrivacyTyping() {
        if (KuroPrefs.isPrivacyGuardEnabled(this)) {
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onPrivacyTyping();")
        }
    }

    override fun onSettingsChanged() {
        refreshAllUi()
    }

    override fun onOverlayStateChanged(running: Boolean) {
        refreshAllUi()
    }

    override fun onCafeStateChanged(active: Boolean, source: String) {
        refreshCafeUi()
    }

    override fun onWardrobeChanged() {
        refreshAllUi()
    }

    override fun onVisitStateChanged(snapshotJson: String) {
        refreshVisitUi(snapshotJson)
    }

    override fun onVisitUidUpdated(uid: String) {
        refreshVisitUi()
    }

    override fun onVisitRoomChanged(active: Boolean, roomJson: String?) {
        previewVisitActive = active
        val arg = if (active && roomJson != null) JSONObject.quote(roomJson) else "null"
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.setVisitRoom($active, $arg);")
        refreshVisitUi()
        refreshSkillsUi()
    }

    override fun onVisitRelayMessage(msgJson: String) {
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.onVisitRelay(${JSONObject.quote(msgJson)});")
    }

    override fun onFishingStateChanged(state: KuroFishingState, source: String) {
        if (source != "preview") {
            syncPreviewFishingStateJs(state)
        }
        val effective = state.copy(active = state.active || isAnyFishingActiveNow())
        refreshFishingUi(effective)
        refreshTreatUi(effective)
        if (state.wearCrown || state.wearDiamondCrown || state.wearTwinCrown) {
            refreshKnittingUi()
        }
    }

    override fun onKnittingStateChanged(state: KuroKnittingState, source: String) {
        if (source != "preview") {
            syncPreviewKnittingStateJs(state)
        }
        refreshKnittingUi(state)
        if (state.wearSantaHat) {
            refreshFishingUi()
        }
    }

    override fun onSkillsChanged() {
        refreshSkillsUi()
    }

    override fun onSkillStageCommand(cmdJson: String) {
        evalPreviewJs("window.KuroAndroid && window.KuroAndroid.handleSkillCommand(${JSONObject.quote(cmdJson)});")
    }

    override fun onSkillSnapshotRequested(reqId: String, optionsJson: String) {
        val overlayServing = KuroEventBus.overlayRunning.get() && !KuroEventBus.overlayHidden.get()
        if (!overlayServing && previewReady) {
            val wasPaused = !KuroEventBus.mainActivityResumed.get()
            if (wasPaused) {
                previewWebView?.onResume()
                previewWebView?.resumeTimers()
                evalPreviewJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(false);")
            }
            evalPreviewJs("window.KuroAndroid && window.KuroAndroid.captureSkillSnapshot(${JSONObject.quote(reqId)}, ${JSONObject.quote(optionsJson)});")
            if (wasPaused) {
                previewWebView?.postDelayed({
                    if (!KuroEventBus.mainActivityResumed.get() && !isFinishing && !isDestroyed) {
                        evalPreviewJs("window.__kuroSetDisplaySleeping && window.__kuroSetDisplaySleeping(true);")
                        previewWebView?.onPause()
                    }
                }, 700L)
            }
        }
    }

    override fun onAquariumChanged() {
        refreshAquariumUi()
    }

    override fun onPianoStateChanged(stateJson: String, source: String) {
        refreshPianoUi()
    }

    override fun onTeaserWandStateChanged(stateJson: String, source: String) {
        refreshWandUi()
    }

    override fun onVisitPluginInviteIncoming(inviteJson: String) {
        showIncomingSkillInviteDialog(inviteJson)
    }
}
