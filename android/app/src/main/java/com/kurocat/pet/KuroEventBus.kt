package com.kurocat.pet

import android.os.Handler
import android.os.Looper
import android.util.Log
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.atomic.AtomicBoolean

interface KuroPetListener {
    fun onTypingBurst(count: Int, kind: String) {}
    fun onHardwareKey(vk: Int, isDown: Boolean, repeat: Boolean) {}
    fun onGamepadState(json: String) {}
    fun onScreenTap(nx: Float, ny: Float) {}
    fun onPrivacyChanged(active: Boolean) {}
    fun onPrivacyTyping() {}
    fun onImeVisibilityChanged(visible: Boolean) {}
    fun onSettingsChanged() {}
    fun onOverlayStateChanged(running: Boolean) {}
    fun onPetVisibilityChanged(visible: Boolean) {}
    fun onFishingStateChanged(state: KuroFishingState, source: String) {}
    fun onOverlayFishingCommand(action: String, arg: String? = null) {}
    fun onKnittingStateChanged(state: KuroKnittingState, source: String) {}
    fun onOverlayKnittingCommand(action: String, arg: String? = null) {}
    fun onCafeStateChanged(active: Boolean, source: String) {}
    fun onOverlayCafeCommand(action: String, arg: String? = null) {}
    fun onWardrobeChanged() {}
    fun onVisitStateChanged(snapshotJson: String) {}
    fun onVisitRoomChanged(active: Boolean, roomJson: String?) {}
    fun onVisitRelayMessage(msgJson: String) {}
    fun onVisitUidUpdated(uid: String) {}
    fun onVisitPluginPacket(packetJson: String) {}
    fun onVisitPluginInviteIncoming(inviteJson: String) {}
    fun onSkillsChanged() {}
    fun onSkillStageCommand(cmdJson: String) {}
    fun onSkillSnapshotRequested(reqId: String, optionsJson: String) {}
    fun onSkillSnapshotResult(reqId: String, ok: Boolean, dataUrlOrError: String) {}
    fun onAquariumChanged() {}
    fun onPianoStateChanged(stateJson: String, source: String) {}
    fun onOverlayPianoCommand(action: String, arg: String? = null) {}
    fun onTeaserWandStateChanged(stateJson: String, source: String) {}
    fun onOverlayTeaserWandCommand(action: String, arg: String? = null) {}
}

object KuroEventBus {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val listeners = CopyOnWriteArraySet<KuroPetListener>()

    val overlayRunning = AtomicBoolean(false)
    val overlayHidden = AtomicBoolean(false)
    val overlayFishingActive = AtomicBoolean(false)
    val previewFishingActive = AtomicBoolean(false)
    val overlayCafeActive = AtomicBoolean(false)
    val previewCafeActive = AtomicBoolean(false)
    val overlayPianoActive = AtomicBoolean(false)
    val previewPianoActive = AtomicBoolean(false)
    val overlayTeaserWandActive = AtomicBoolean(false)
    val previewTeaserWandActive = AtomicBoolean(false)
    val overlayVisitActive = AtomicBoolean(false)
    val mainActivityResumed = AtomicBoolean(false)
    val accessibilityConnected = AtomicBoolean(false)
    val privacyActive = AtomicBoolean(false)
    val systemImeVisible = AtomicBoolean(false)
    val inAppImeVisible = AtomicBoolean(false)
    val imeVisible = AtomicBoolean(false)
    @Volatile
    var lastTypingSignalMs: Long = 0L
    @Volatile
    var lastImeSensorEmitMs: Long = 0L
    @Volatile
    var lastPetTouchDownMs: Long = 0L
    @Volatile
    var activityRecorder: ((Int, String) -> Unit)? = null
    @Volatile
    var activeSkillDockCmdJson: String? = null
    @Volatile
    var lastPianoStateJson: String = "{\"active\":false}"
    @Volatile
    var lastTeaserWandStateJson: String = "{\"active\":false}"
    @Volatile
    var overlayBounds: IntArray = intArrayOf(0, 0, 320, 320)

    fun isAnyPetVisible(): Boolean =
        (overlayRunning.get() && !overlayHidden.get()) || mainActivityResumed.get()

    fun isAnyFishingActive(): Boolean =
        overlayFishingActive.get() || previewFishingActive.get()

    fun isAnyCafeActive(): Boolean =
        overlayCafeActive.get() || previewCafeActive.get()

    fun isAnyPianoActive(): Boolean =
        overlayPianoActive.get() || previewPianoActive.get()

    fun isAnyTeaserWandActive(): Boolean =
        overlayTeaserWandActive.get() || previewTeaserWandActive.get()

    private fun recomputeImeVisibility() {
        val next = systemImeVisible.get() || inAppImeVisible.get()
        val prev = imeVisible.getAndSet(next)
        if (prev != next) {
            mainHandler.post {
                listeners.forEach { it.onImeVisibilityChanged(next) }
            }
        }
    }

    private fun notifyPetVisibility() {
        val visible = isAnyPetVisible()
        mainHandler.post {
            listeners.forEach { it.onPetVisibilityChanged(visible) }
        }
    }

    fun markPetTouchDown() {
        lastPetTouchDownMs = System.currentTimeMillis()
    }

    fun register(listener: KuroPetListener) {
        listeners.add(listener)
    }

    fun unregister(listener: KuroPetListener) {
        listeners.remove(listener)
    }

    fun postTypingBurst(count: Int, kind: String = "char") {
        lastTypingSignalMs = System.currentTimeMillis()
        if (Log.isLoggable("KuroCat", Log.DEBUG)) {
            Log.d("KuroCat", "typingBurst kind=$kind count=$count")
        }
        if (!privacyActive.get()) {
            KuroVisitManager.onLocalTypingActivity()
            try { activityRecorder?.invoke(count.coerceAtLeast(1), "key") } catch (_: Throwable) {}
        }
        mainHandler.post {
            listeners.forEach { it.onTypingBurst(count, kind) }
        }
    }

    fun postHardwareKey(vk: Int, isDown: Boolean, repeat: Boolean = false) {
        if (isDown && !repeat && !privacyActive.get()) {
            KuroVisitManager.onLocalTypingActivity()
            try { activityRecorder?.invoke(1, "key") } catch (_: Throwable) {}
        }
        mainHandler.post {
            listeners.forEach { it.onHardwareKey(vk, isDown, repeat) }
        }
    }

    fun postGamepadState(json: String) {
        mainHandler.post {
            listeners.forEach { it.onGamepadState(json) }
        }
    }

    fun postScreenTap(nx: Float, ny: Float) {
        if (!privacyActive.get()) {
            try { activityRecorder?.invoke(1, "tap") } catch (_: Throwable) {}
        }
        mainHandler.post {
            listeners.forEach { it.onScreenTap(nx, ny) }
        }
    }

    fun postPrivacyChanged(active: Boolean) {
        val prev = privacyActive.getAndSet(active)
        if (prev != active) {
            mainHandler.post {
                listeners.forEach { it.onPrivacyChanged(active) }
            }
        }
    }

    fun postPrivacyTyping() {
        mainHandler.post {
            listeners.forEach { it.onPrivacyTyping() }
        }
    }

    fun postImeVisibilityChanged(visible: Boolean) {
        systemImeVisible.set(visible)
        recomputeImeVisibility()
    }

    fun postInAppImeVisibilityChanged(visible: Boolean) {
        inAppImeVisible.set(visible)
        recomputeImeVisibility()
    }

    fun postOverlayHiddenChanged(hidden: Boolean) {
        overlayHidden.set(hidden)
        notifyPetVisibility()
    }

    fun postMainActivityResumedChanged(resumed: Boolean) {
        mainActivityResumed.set(resumed)
        if (!resumed) {
            inAppImeVisible.set(false)
            recomputeImeVisibility()
        }
        notifyPetVisibility()
    }

    fun postSettingsChanged() {
        mainHandler.post {
            listeners.forEach { it.onSettingsChanged() }
        }
    }

    fun postOverlayStateChanged(running: Boolean) {
        overlayRunning.set(running)
        if (!running) {
            overlayHidden.set(false)
            overlayFishingActive.set(false)
            overlayCafeActive.set(false)
            overlayPianoActive.set(false)
            overlayTeaserWandActive.set(false)
        }
        mainHandler.post {
            listeners.forEach { it.onOverlayStateChanged(running) }
        }
        notifyPetVisibility()
    }

    fun postFishingStateChanged(state: KuroFishingState, source: String) {
        mainHandler.post {
            listeners.forEach { it.onFishingStateChanged(state, source) }
        }
    }

    fun postOverlayFishingCommand(action: String, arg: String? = null) {
        mainHandler.post {
            listeners.forEach { it.onOverlayFishingCommand(action, arg) }
        }
    }

    fun postKnittingStateChanged(state: KuroKnittingState, source: String) {
        mainHandler.post {
            listeners.forEach { it.onKnittingStateChanged(state, source) }
        }
    }

    fun postOverlayKnittingCommand(action: String, arg: String? = null) {
        mainHandler.post {
            listeners.forEach { it.onOverlayKnittingCommand(action, arg) }
        }
    }

    fun postCafeStateChanged(active: Boolean, source: String) {
        mainHandler.post {
            listeners.forEach { it.onCafeStateChanged(active, source) }
        }
    }

    fun postOverlayCafeCommand(action: String, arg: String? = null) {
        mainHandler.post {
            listeners.forEach { it.onOverlayCafeCommand(action, arg) }
        }
    }

    fun postWardrobeChanged() {
        mainHandler.post {
            listeners.forEach { it.onWardrobeChanged() }
        }
    }

    fun postVisitStateChanged(snapshotJson: String) {
        mainHandler.post {
            listeners.forEach { it.onVisitStateChanged(snapshotJson) }
        }
    }

    fun postVisitRoomChanged(active: Boolean, roomJson: String?) {
        overlayVisitActive.set(active)
        mainHandler.post {
            listeners.forEach { it.onVisitRoomChanged(active, roomJson) }
        }
    }

    fun postVisitRelayMessage(msgJson: String) {
        mainHandler.post {
            listeners.forEach { it.onVisitRelayMessage(msgJson) }
        }
    }

    fun postVisitUidUpdated(uid: String) {
        mainHandler.post {
            listeners.forEach { it.onVisitUidUpdated(uid) }
        }
    }

    fun postVisitPluginPacket(packetJson: String) {
        mainHandler.post {
            listeners.forEach { it.onVisitPluginPacket(packetJson) }
        }
    }

    fun postVisitPluginInviteIncoming(inviteJson: String) {
        mainHandler.post {
            listeners.forEach { it.onVisitPluginInviteIncoming(inviteJson) }
        }
    }

    fun postSkillsChanged() {
        mainHandler.post {
            listeners.forEach { it.onSkillsChanged() }
        }
    }

    fun postSkillStageCommand(cmdJson: String) {
        mainHandler.post {
            listeners.forEach { it.onSkillStageCommand(cmdJson) }
        }
    }

    fun postSkillSnapshotRequested(reqId: String, optionsJson: String) {
        mainHandler.post {
            listeners.forEach { it.onSkillSnapshotRequested(reqId, optionsJson) }
        }
    }

    fun postSkillSnapshotResult(reqId: String, ok: Boolean, dataUrlOrError: String) {
        mainHandler.post {
            listeners.forEach { it.onSkillSnapshotResult(reqId, ok, dataUrlOrError) }
        }
    }

    fun postAquariumChanged() {
        mainHandler.post {
            listeners.forEach { it.onAquariumChanged() }
        }
    }

    fun postPianoStateChanged(stateJson: String, source: String) {
        lastPianoStateJson = stateJson
        mainHandler.post {
            listeners.forEach { it.onPianoStateChanged(stateJson, source) }
        }
    }

    fun postOverlayPianoCommand(action: String, arg: String? = null) {
        mainHandler.post {
            listeners.forEach { it.onOverlayPianoCommand(action, arg) }
        }
    }

    fun postTeaserWandStateChanged(stateJson: String, source: String) {
        lastTeaserWandStateJson = stateJson
        mainHandler.post {
            listeners.forEach { it.onTeaserWandStateChanged(stateJson, source) }
        }
    }

    fun postOverlayTeaserWandCommand(action: String, arg: String? = null) {
        mainHandler.post {
            listeners.forEach { it.onOverlayTeaserWandCommand(action, arg) }
        }
    }
}
