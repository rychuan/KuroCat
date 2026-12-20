package com.kurocat.pet

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.min
import kotlin.math.roundToLong
import kotlin.random.Random

/**
 * Single OkHttp WebSocket manager for KuroCat Online Visit Multiplayer (`wss://kurocat.org/ws/visit`).
 * 100% wire-protocol compatible with `visit-relay-rs` and Windows/macOS/Linux desktop clients.
 * - Connects ONLY when `visitEnabled == true && doorPolicy != "dnd"` (0 sockets otherwise).
 * - Supports both standard `KC-XXXXXXX` UIDs AND server-assigned vanity UIDs (e.g. `kuroboss`, `kurocat`).
 * - Privacy-safe: `v_key` sends only a cyclic zone integer `0..3` rate-limited to 65ms (zero typed text!).
 */
object KuroVisitManager {
    private const val TAG = "KuroVisit"
    private const val GATEWAY_WS_URL = "wss://kurocat.org/ws/visit"
    private const val KNOCK_CHANNEL_ID = "kurocat_visit_knock_channel"
    private const val KNOCK_NOTIF_ID = 4720

    private const val RECONNECT_BASE_MS = 1200L
    private const val RECONNECT_MAX_MS = 24_000L
    private const val REDIRECT_MAX_COUNT = 3
    private const val REDIRECT_WINDOW_MS = 30_000L
    private const val KEY_PULSE_MIN_MS = 65L
    private const val SKIN_SEND_MIN_MS = 1600L

    private val lock = Any()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val keyZoneCounter = AtomicInteger(0)
    private val lastKeyPulseMs = AtomicLong(0L)
    private var lastSkinSentMs = 0L

    private var appCtx: Context? = null
    private val httpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .build()

    private var ws: WebSocket? = null
    private var wsUrl: String = GATEWAY_WS_URL
    private var status: String = "offline" // offline | connecting | online | reconnecting
    private var intentionallyOffline = true
    private var reconnectDelayMs = RECONNECT_BASE_MS
    private var consecutiveFailures = 0
    private val redirectTimestamps = ArrayList<Long>()

    private var myUid: String = ""
    private var myToken: String = ""
    private var myNick: String = "KuroCat"
    private var myBreed: String = "black"
    private var doorPolicy: String = "friends"
    private var myGuestProp: String = "cushion"

    private var rttMs: Int = 0
    private var onlineCount: Int = 0
    private var matchWaitingTotal: Int = 0
    private var matching: Boolean = false
    private var matchVibe: String = "any"
    private var matchQueueSize: Int = 0

    private var pendingKnock: JSONObject? = null
    private var outgoingKnockUid: String? = null
    private var outgoingKnockNick: String? = null

    private var activeRoom: JSONObject? = null
    private var peerAppearanceJson: JSONObject? = null
    private var peerGuestProp: String = "cushion"
    private var cachedHostAppearanceJson: JSONObject? = null
    private var pendingSkinResendRunnable: Runnable? = null

    private val friendsOnlineMap = HashMap<String, Boolean>()
    private val incomingFriendReqs = ArrayList<JSONObject>()
    private var noticeText: String = ""

    private val reconnectRunnable = Runnable { connectInternal() }
    private val pingRunnable = object : Runnable {
        override fun run() {
            synchronized(lock) {
                if (intentionallyOffline || status != "online") return
                sendJsonLocked(JSONObject().apply {
                    put("t", "ping")
                    put("c0", System.currentTimeMillis())
                })
                scheduleNextPingLocked()
            }
        }
    }

    val STRANGER_PRESETS: List<Triple<String, String, String>> = listOf(
        Triple("hi", "👋 打招呼", "👋 哈喽！来一起陪坐摸鱼~"),
        Triple("focus", "📚 一起冲", "📚 一起认真工作学习冲呀！"),
        Triple("cute", "✨ 夸可爱", "✨ 你的小宠物太可爱啦！"),
        Triple("coffee", "☕ 喝口水", "☕ 休息一下喝口水吧~"),
        Triple("piano", "🎹 约弹琴", "🎹 要不要一起弹首 4K 钢琴？"),
        Triple("bye", "👋 先撤啦", "👋 今天很开心，先撤啦~"),
    )

    fun init(ctx: Context) {
        val app = ctx.applicationContext
        synchronized(lock) {
            appCtx = app
            myUid = KuroPrefs.getOrCreateVisitUid(app)
            myToken = KuroPrefs.getOrCreateVisitToken(app)
            myNick = KuroPrefs.getVisitNick(app)
            myBreed = KuroPrefs.getBreed(app)
            doorPolicy = KuroPrefs.getVisitDoorPolicy(app)
            myGuestProp = KuroPrefs.getVisitGuestProp(app)
            ensureKnockNotificationChannel(app)
            syncConnectionStateLocked()
        }
    }

    fun setVisitEnabled(ctx: Context, enabled: Boolean) {
        val app = ctx.applicationContext
        KuroPrefs.setVisitEnabled(app, enabled)
        synchronized(lock) {
            appCtx = app
            syncConnectionStateLocked()
            broadcastStateLocked()
        }
    }

    fun setDoorPolicy(ctx: Context, policy: String) {
        val app = ctx.applicationContext
        val norm = KuroPrefs.setVisitDoorPolicy(app, policy)
        synchronized(lock) {
            appCtx = app
            doorPolicy = norm
            if (norm == "dnd") {
                if (activeRoom != null) {
                    sendJsonLocked(JSONObject().put("t", "leave"))
                    clearRoomLocked()
                }
                matching = false
                disconnectLocked()
            } else {
                syncConnectionStateLocked()
                if (status == "online") {
                    sendJsonLocked(JSONObject().apply {
                        put("t", "door_policy")
                        put("policy", doorPolicy)
                        put("friendUids", buildFriendUidArray(app))
                    })
                }
            }
            broadcastStateLocked()
        }
    }

    fun updateProfile(ctx: Context, nick: String? = null, breed: String? = null) {
        val app = ctx.applicationContext
        synchronized(lock) {
            appCtx = app
            if (nick != null) {
                myNick = KuroPrefs.setVisitNick(app, nick)
            } else {
                myNick = KuroPrefs.getVisitNick(app)
            }
            myBreed = breed ?: KuroPrefs.getBreed(app)
            if (status == "online") {
                sendJsonLocked(JSONObject().apply {
                    put("t", "profile")
                    put("nick", myNick)
                    put("breed", myBreed)
                })
            }
            broadcastStateLocked()
        }
    }

    fun updateHostAppearance(rawJson: String) {
        val parsed = try {
            JSONObject(rawJson)
        } catch (_: Throwable) {
            return
        }
        synchronized(lock) {
            cachedHostAppearanceJson = parsed
            if (status == "online" && activeRoom != null) {
                sendHostSkinThrottledLocked(parsed)
            }
        }
    }

    private fun sendHostSkinThrottledLocked(appearance: JSONObject, force: Boolean = false) {
        val now = System.currentTimeMillis()
        if (!force && now - lastSkinSentMs < SKIN_SEND_MIN_MS) {
            pendingSkinResendRunnable?.let { mainHandler.removeCallbacks(it) }
            val r = Runnable {
                synchronized(lock) {
                    pendingSkinResendRunnable = null
                    val latest = cachedHostAppearanceJson ?: return@synchronized
                    if (status == "online" && activeRoom != null) {
                        lastSkinSentMs = System.currentTimeMillis()
                        sendJsonLocked(JSONObject().apply {
                            put("t", "v_skin")
                            put("appearance", latest)
                        })
                    }
                }
            }
            pendingSkinResendRunnable = r
            mainHandler.postDelayed(r, SKIN_SEND_MIN_MS - (now - lastSkinSentMs) + 80L)
            return
        }
        lastSkinSentMs = now
        sendJsonLocked(JSONObject().apply {
            put("t", "v_skin")
            put("appearance", appearance)
        })
    }

    fun onLocalTypingActivity() {
        if (KuroEventBus.privacyActive.get()) return
        if (activeRoom == null) return
        val now = System.currentTimeMillis()
        val prev = lastKeyPulseMs.get()
        if (now - prev < KEY_PULSE_MIN_MS) return
        if (!lastKeyPulseMs.compareAndSet(prev, now)) return
        val zone = keyZoneCounter.getAndIncrement() and 3
        synchronized(lock) {
            if (status == "online" && activeRoom != null) {
                sendJsonLocked(JSONObject().apply {
                    put("t", "v_key")
                    put("z", zone)
                })
            }
        }
    }

    fun joinMatch(ctx: Context, vibe: String = "any") {
        val app = ctx.applicationContext
        val cleanVibe = if (vibe in setOf("any", "chill", "fishing", "cafe", "piano")) vibe else "any"
        synchronized(lock) {
            appCtx = app
            if (!KuroPrefs.isVisitEnabled(app)) {
                KuroPrefs.setVisitEnabled(app, true)
                if (doorPolicy == "dnd") {
                    doorPolicy = KuroPrefs.setVisitDoorPolicy(app, "friends")
                }
                syncConnectionStateLocked()
            }
            if (status != "online") {
                noticeText = "正在连接联机服务器，请稍候再点匹配…"
                broadcastStateLocked()
                return
            }
            matchVibe = cleanVibe
            val dim = if (KuroPrefs.getRenderMode(app) == "2d") "2d" else "3d"
            val locale = KuroI18n.resolveLocale(app)
            sendJsonLocked(JSONObject().apply {
                put("t", "match_join")
                put("vibe", cleanVibe)
                put("dim", dim)
                put("locale", locale)
                cachedHostAppearanceJson?.let { put("appearance", it) }
            })
            matching = true
            noticeText = ""
            broadcastStateLocked()
        }
    }

    fun cancelMatch() {
        synchronized(lock) {
            matching = false
            if (status == "online") {
                sendJsonLocked(JSONObject().put("t", "match_cancel"))
            }
            broadcastStateLocked()
        }
    }

    fun knock(ctx: Context, rawTargetUid: String): String? {
        val app = ctx.applicationContext
        val clean = KuroPrefs.normalizeVisitUidInput(rawTargetUid)
        if (!KuroPrefs.isValidVisitUid(clean)) {
            return "请输入有效 UID（如 KC-7K9M3P2 或专属 ID）"
        }
        synchronized(lock) {
            appCtx = app
            if (clean.equals(myUid, ignoreCase = true)) {
                return "不能敲自己的门哦"
            }
            if (status != "online") {
                return "请先开启在线联机串门并等待上线"
            }
            sendJsonLocked(JSONObject().apply {
                put("t", "knock")
                put("targetUid", clean)
                put("mode", "desk")
                cachedHostAppearanceJson?.let { put("appearance", it) }
            })
            outgoingKnockUid = clean
            outgoingKnockNick = clean
            noticeText = "已向 $clean 敲门，等待开门…"
            broadcastStateLocked()
            return null
        }
    }

    fun cancelKnock() {
        synchronized(lock) {
            val target = outgoingKnockUid ?: return
            outgoingKnockUid = null
            outgoingKnockNick = null
            if (status == "online") {
                sendJsonLocked(JSONObject().apply {
                    put("t", "knock_cancel")
                    put("targetUid", target)
                })
            }
            noticeText = ""
            broadcastStateLocked()
        }
    }

    fun replyKnock(ctx: Context, fromUid: String, accept: Boolean) {
        val app = ctx.applicationContext
        cancelKnockNotification(app)
        synchronized(lock) {
            appCtx = app
            pendingKnock = null
            if (status == "online") {
                sendJsonLocked(JSONObject().apply {
                    put("t", "knock_reply")
                    put("fromUid", fromUid.trim())
                    put("accept", accept)
                    put("mode", "desk")
                })
            }
            broadcastStateLocked()
        }
    }

    fun sendUidFriendRequest(ctx: Context, rawTargetUid: String, note: String = ""): String? {
        val app = ctx.applicationContext
        val clean = KuroPrefs.normalizeVisitUidInput(rawTargetUid)
        if (!KuroPrefs.isValidVisitUid(clean)) {
            return "请输入有效 UID（如 KC-7K9M3P2 或专属 ID）"
        }
        synchronized(lock) {
            appCtx = app
            if (clean.equals(myUid, ignoreCase = true)) {
                return "不能加自己为好友哦"
            }
            if (status != "online") {
                return "请先开启在线联机串门并等待上线"
            }
            sendJsonLocked(JSONObject().apply {
                put("t", "uid_friend_req")
                put("targetUid", clean)
                put("note", note.trim().take(24))
            })
            noticeText = "已向 $clean 发送好友申请"
            broadcastStateLocked()
            return null
        }
    }

    fun replyUidFriendRequest(ctx: Context, reqId: String, fromUid: String, accept: Boolean) {
        val app = ctx.applicationContext
        synchronized(lock) {
            appCtx = app
            incomingFriendReqs.removeAll { it.optString("reqId") == reqId }
            if (status == "online") {
                sendJsonLocked(JSONObject().apply {
                    put("t", "uid_friend_reply")
                    put("reqId", reqId)
                    put("fromUid", fromUid.trim())
                    put("accept", accept)
                })
            }
            broadcastStateLocked()
        }
    }

    fun removeFriend(ctx: Context, targetUid: String) {
        val app = ctx.applicationContext
        val clean = KuroPrefs.normalizeVisitUidInput(targetUid)
        KuroPrefs.removeVisitFriend(app, clean)
        synchronized(lock) {
            appCtx = app
            friendsOnlineMap.remove(clean.uppercase(Locale.ROOT))
            if (status == "online") {
                sendJsonLocked(JSONObject().apply {
                    put("t", "uid_friend_remove")
                    put("targetUid", clean)
                })
            }
            broadcastStateLocked()
        }
    }

    fun sendInRoomFriendRequest() {
        synchronized(lock) {
            if (status == "online" && activeRoom != null) {
                sendJsonLocked(JSONObject().put("t", "friend_req"))
                activeRoom?.put("friendState", "sent")
                broadcastStateLocked()
            }
        }
    }

    fun replyInRoomFriendRequest(accept: Boolean) {
        synchronized(lock) {
            if (status == "online" && activeRoom != null) {
                sendJsonLocked(JSONObject().apply {
                    put("t", "friend_reply")
                    put("accept", accept)
                })
                if (!accept) {
                    activeRoom?.put("friendState", "declined")
                }
                broadcastStateLocked()
            }
        }
    }

    fun leaveRoom() {
        synchronized(lock) {
            if (status == "online") {
                sendJsonLocked(JSONObject().put("t", "leave"))
            }
            clearRoomLocked()
            noticeText = ""
            broadcastStateLocked()
        }
    }

    fun sendGuestProp(ctx: Context, prop: String) {
        val app = ctx.applicationContext
        val clean = KuroPrefs.setVisitGuestProp(app, prop)
        synchronized(lock) {
            myGuestProp = clean
            if (status == "online" && activeRoom != null) {
                sendJsonLocked(JSONObject().apply {
                    put("t", "v_prop")
                    put("prop", clean)
                })
            }
            broadcastStateLocked()
        }
    }

    fun sendBubble(text: String, presetId: String? = null) {
        val cleanText = text.trim().take(32)
        if (cleanText.isEmpty()) return
        synchronized(lock) {
            if (status == "online" && activeRoom != null) {
                val payload = JSONObject().apply {
                    put("t", "v_bubble")
                    put("text", cleanText)
                    if (!presetId.isNullOrBlank()) put("presetId", presetId)
                }
                sendJsonLocked(payload)
                // Echo to local JS so host bubble floats above our own cat too!
                KuroEventBus.postVisitRelayMessage(JSONObject().apply {
                    put("t", "v_host_bubble")
                    put("text", cleanText)
                }.toString())
            }
        }
    }

    fun sendPet(kind: String = "head") {
        val safeKind = if (kind == "chin") "chin" else "head"
        synchronized(lock) {
            if (status == "online" && activeRoom != null) {
                sendJsonLocked(JSONObject().apply {
                    put("t", "v_pet")
                    put("kind", safeKind)
                })
            }
        }
    }

    fun sendBoop() {
        synchronized(lock) {
            if (status == "online" && activeRoom != null) {
                sendJsonLocked(JSONObject().put("t", "v_boop"))
            }
        }
    }

    fun sendTail(escalated: Boolean = false) {
        synchronized(lock) {
            if (status == "online" && activeRoom != null) {
                sendJsonLocked(JSONObject().apply {
                    put("t", "v_tail")
                    put("escalated", escalated)
                })
            }
        }
    }

    fun sendTreat(flavor: String = "salmon") {
        val f = if (flavor == "chicken" || flavor == "lobster") flavor else "salmon"
        synchronized(lock) {
            if (status == "online" && activeRoom != null) {
                sendJsonLocked(JSONObject().apply {
                    put("t", "v_treat")
                    put("flavor", f)
                })
            }
        }
    }

    fun sendRelayJson(packetJson: String): Boolean {
        val raw = packetJson.trim()
        if (raw.isEmpty() || raw.toByteArray(Charsets.UTF_8).size > 8192) return false
        val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return false
        val t = obj.optString("t", "")
        if (!t.startsWith("v_plugin_") && !t.startsWith("p_") && !t.startsWith("v_")) return false
        return synchronized(lock) {
            if (status != "online" || activeRoom == null) return@synchronized false
            sendJsonLocked(obj)
        }
    }

    fun inviteCoopSkill(
        pluginId: String,
        skillCode: String,
        skillName: String,
        version: String = "1.0.0"
    ): Boolean {
        val pid = pluginId.trim()
        if (pid.isEmpty()) return false
        return synchronized(lock) {
            if (status != "online" || activeRoom == null) return@synchronized false
            sendJsonLocked(JSONObject().apply {
                put("t", "v_plugin_invite")
                put("pluginId", pid)
                put("skillCode", skillCode.trim())
                put("skillName", skillName.trim().take(48))
                put("version", version.trim().ifEmpty { "1.0.0" })
                put("meta", JSONObject())
            })
        }
    }

    fun replyPluginInvite(pluginId: String, accept: Boolean): Boolean {
        val pid = pluginId.trim()
        if (pid.isEmpty()) return false
        return synchronized(lock) {
            if (status != "online" || activeRoom == null) return@synchronized false
            sendJsonLocked(JSONObject().apply {
                put("t", "v_plugin_invite_reply")
                put("pluginId", pid)
                put("accept", accept)
            })
        }
    }

    fun refreshFriendsAndStats() {
        synchronized(lock) {
            val ctx = appCtx ?: return
            if (status != "online") return
            sendJsonLocked(JSONObject().put("t", "match_stats"))
            val uids = buildFriendUidArray(ctx)
            if (uids.length() > 0) {
                sendJsonLocked(JSONObject().apply {
                    put("t", "check_friends")
                    put("uids", uids)
                })
            }
        }
    }

    fun isInRoom(): Boolean = synchronized(lock) { activeRoom != null }

    fun getActivePeerNick(): String = synchronized(lock) {
        activeRoom?.optJSONObject("peer")?.optString("nick", "") ?: ""
    }

    fun getActiveRoomJson(): String? = synchronized(lock) {
        val room = activeRoom ?: return@synchronized null
        JSONObject(room.toString()).apply {
            peerAppearanceJson?.let { put("peerAppearance", it) }
            put("peerGuestProp", peerGuestProp)
        }.toString()
    }

    fun getSnapshotJson(ctx: Context): String = synchronized(lock) {
        val friends = KuroPrefs.getVisitFriends(ctx)
        val friendsArr = JSONArray()
        for (f in friends) {
            val online = friendsOnlineMap[f.uid.uppercase(Locale.ROOT)] == true
            friendsArr.put(JSONObject().apply {
                put("uid", f.uid)
                put("remark", f.remark)
                put("lastNick", f.lastNick)
                put("displayName", f.displayName())
                put("lastBreed", f.lastBreed)
                put("online", online)
            })
        }
        val reqsArr = JSONArray()
        for (r in incomingFriendReqs) {
            reqsArr.put(r)
        }
        JSONObject().apply {
            put("enabled", KuroPrefs.isVisitEnabled(ctx))
            put("myUid", myUid.ifEmpty { KuroPrefs.getOrCreateVisitUid(ctx) })
            put("myNick", myNick.ifEmpty { KuroPrefs.getVisitNick(ctx) })
            put("doorPolicy", doorPolicy)
            put("myGuestProp", myGuestProp)
            put("status", status)
            put("rttMs", rttMs)
            put("onlineCount", onlineCount)
            put("matchWaitingTotal", matchWaitingTotal)
            put("matching", matching)
            put("matchVibe", matchVibe)
            put("matchQueueSize", matchQueueSize)
            if (pendingKnock != null) put("pendingKnock", pendingKnock)
            if (outgoingKnockUid != null) {
                put("outgoingKnock", JSONObject().apply {
                    put("targetUid", outgoingKnockUid)
                    put("targetNick", outgoingKnockNick ?: outgoingKnockUid)
                })
            }
            if (activeRoom != null) {
                put("room", JSONObject(activeRoom.toString()).apply {
                    put("peerGuestProp", peerGuestProp)
                })
            }
            put("friends", friendsArr)
            put("incomingFriendRequests", reqsArr)
            put("notice", noticeText)
        }.toString()
    }

    // ---- Connection Lifecycle ----

    private fun syncConnectionStateLocked() {
        val ctx = appCtx ?: return
        val shouldConnect = KuroPrefs.isVisitEnabled(ctx) && KuroPrefs.getVisitDoorPolicy(ctx) != "dnd"
        if (shouldConnect) {
            intentionallyOffline = false
            if (ws == null && status == "offline") {
                connectInternalLocked()
            }
        } else {
            disconnectLocked()
        }
    }

    private fun connectInternal() {
        synchronized(lock) {
            connectInternalLocked()
        }
    }

    private fun connectInternalLocked() {
        if (intentionallyOffline) return
        if (ws != null) return
        mainHandler.removeCallbacks(reconnectRunnable)
        mainHandler.removeCallbacks(pingRunnable)
        status = if (status == "offline") "connecting" else "reconnecting"
        broadcastStateLocked()

        val req = Request.Builder().url(wsUrl).build()
        val socket = httpClient.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                synchronized(lock) {
                    if (ws !== webSocket || intentionallyOffline) {
                        webSocket.close(1000, "stale")
                        return
                    }
                    val ctx = appCtx ?: return
                    myUid = KuroPrefs.getOrCreateVisitUid(ctx)
                    myToken = KuroPrefs.getOrCreateVisitToken(ctx)
                    myNick = KuroPrefs.getVisitNick(ctx)
                    myBreed = KuroPrefs.getBreed(ctx)
                    doorPolicy = KuroPrefs.getVisitDoorPolicy(ctx)
                    sendJsonLocked(JSONObject().apply {
                        put("t", "register")
                        put("uid", myUid)
                        if (myToken.isNotEmpty()) put("token", myToken)
                        put("nick", myNick)
                        put("breed", myBreed)
                        put("doorPolicy", doorPolicy)
                        put("friendUids", buildFriendUidArray(ctx))
                    })
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val msg = try {
                    JSONObject(text)
                } catch (_: Throwable) {
                    return
                }
                synchronized(lock) {
                    if (ws !== webSocket || intentionallyOffline) return
                    handleMessageLocked(msg, text)
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                onSocketLost(webSocket)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                Log.d(TAG, "ws failure: ${t.javaClass.simpleName}: ${t.message}")
                onSocketLost(webSocket)
            }
        })
        ws = socket
    }

    private fun onSocketLost(socket: WebSocket) {
        synchronized(lock) {
            if (ws !== socket) return
            ws = null
            mainHandler.removeCallbacks(pingRunnable)
            if (activeRoom != null) {
                clearRoomLocked()
            }
            matching = false
            outgoingKnockUid = null
            if (intentionallyOffline) {
                status = "offline"
                broadcastStateLocked()
                return
            }
            consecutiveFailures += 1
            if (wsUrl != GATEWAY_WS_URL && consecutiveFailures >= 3) {
                wsUrl = GATEWAY_WS_URL
            }
            status = "reconnecting"
            broadcastStateLocked()
            scheduleReconnectLocked()
        }
    }

    private fun disconnectLocked() {
        intentionallyOffline = true
        mainHandler.removeCallbacks(reconnectRunnable)
        mainHandler.removeCallbacks(pingRunnable)
        pendingSkinResendRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingSkinResendRunnable = null
        reconnectDelayMs = RECONNECT_BASE_MS
        consecutiveFailures = 0
        val old = ws
        ws = null
        runCatching { old?.close(1000, "idle") }
        if (activeRoom != null) {
            clearRoomLocked()
        }
        matching = false
        pendingKnock = null
        outgoingKnockUid = null
        status = "offline"
        appCtx?.let { cancelKnockNotification(it) }
    }

    private fun scheduleReconnectLocked() {
        if (intentionallyOffline) return
        mainHandler.removeCallbacks(reconnectRunnable)
        val jitter = 0.65 + Random.nextDouble() * 0.70
        val delay = (reconnectDelayMs * jitter).roundToLong().coerceAtLeast(450L)
        reconnectDelayMs = min(RECONNECT_MAX_MS, (reconnectDelayMs * 1.75).roundToLong())
        mainHandler.postDelayed(reconnectRunnable, delay)
    }

    private fun scheduleNextPingLocked() {
        mainHandler.removeCallbacks(pingRunnable)
        if (intentionallyOffline || status != "online") return
        val delay = 15_000L + Random.nextLong(5_000L)
        mainHandler.postDelayed(pingRunnable, delay)
    }

    private fun validateRedirectUrl(raw: String): String? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || trimmed.length > 512) return null
        val uri = runCatching { Uri.parse(trimmed) }.getOrNull() ?: return null
        if (!uri.scheme.equals("wss", ignoreCase = true)) return null
        val host = uri.host?.lowercase(Locale.ROOT) ?: return null
        if (host == "kurocat.org" || (host.endsWith(".kurocat.org") && !host.startsWith(".") && !host.contains(".."))) {
            return trimmed
        }
        return null
    }

    private fun handleMessageLocked(msg: JSONObject, rawText: String) {
        val ctx = appCtx ?: return
        val t = msg.optString("t", "")

        when (t) {
            "redirect" -> {
                val nextUrl = validateRedirectUrl(msg.optString("url", "")) ?: return
                val now = System.currentTimeMillis()
                redirectTimestamps.removeAll { now - it >= REDIRECT_WINDOW_MS }
                if (redirectTimestamps.size >= REDIRECT_MAX_COUNT) return
                redirectTimestamps.add(now)
                wsUrl = nextUrl
                consecutiveFailures = 0
                val old = ws
                ws = null
                runCatching { old?.close(1000, "redirect") }
                if (activeRoom != null) clearRoomLocked()
                status = "reconnecting"
                broadcastStateLocked()
                mainHandler.postDelayed(reconnectRunnable, 60L)
                return
            }

            "registered" -> {
                reconnectDelayMs = RECONNECT_BASE_MS
                consecutiveFailures = 0
                val assignedUid = msg.optString("uid", "").trim()
                if (assignedUid.isNotEmpty() && KuroPrefs.isValidVisitUid(assignedUid)) {
                    val changed = !assignedUid.equals(myUid, ignoreCase = true)
                    myUid = KuroPrefs.setVisitUid(ctx, assignedUid)
                    if (changed) {
                        KuroEventBus.postVisitUidUpdated(myUid)
                    }
                }
                val assignedToken = msg.optString("token", "").trim()
                if (assignedToken.isNotEmpty()) {
                    KuroPrefs.setVisitToken(ctx, assignedToken)
                    myToken = KuroPrefs.getOrCreateVisitToken(ctx)
                }
                val srvNick = msg.optString("nick", "").trim()
                if (srvNick.isNotEmpty()) myNick = srvNick
                onlineCount = msg.optInt("onlineCount", 1).coerceAtLeast(1)
                status = "online"
                noticeText = ""
                sendJsonLocked(JSONObject().apply {
                    put("t", "ping")
                    put("c0", System.currentTimeMillis())
                })
                sendJsonLocked(JSONObject().put("t", "match_stats"))
                val friendUids = buildFriendUidArray(ctx)
                if (friendUids.length() > 0) {
                    sendJsonLocked(JSONObject().apply {
                        put("t", "check_friends")
                        put("uids", friendUids)
                    })
                }
                scheduleNextPingLocked()
                broadcastStateLocked()
                return
            }

            "uid_renamed" -> {
                val newUid = msg.optString("uid", "").trim()
                val newToken = msg.optString("token", "").trim()
                if (newUid.isNotEmpty() && KuroPrefs.isValidVisitUid(newUid)) {
                    myUid = KuroPrefs.setVisitUid(ctx, newUid)
                    if (newToken.isNotEmpty()) {
                        KuroPrefs.setVisitToken(ctx, newToken)
                        myToken = KuroPrefs.getOrCreateVisitToken(ctx)
                    }
                    KuroEventBus.postVisitUidUpdated(myUid)
                    broadcastStateLocked()
                }
                return
            }

            "pong" -> {
                val c0 = msg.optLong("c0", 0L)
                if (c0 > 0L) {
                    rttMs = (System.currentTimeMillis() - c0).toInt().coerceIn(4, 2000)
                    broadcastStateLocked()
                }
                return
            }

            "match_stats" -> {
                val online = msg.optInt("online", onlineCount)
                if (online > 0) onlineCount = online
                val waiting = msg.optJSONObject("waiting")
                matchWaitingTotal = if (waiting != null) {
                    waiting.optInt("any", 0) +
                        waiting.optInt("fishing", 0) +
                        waiting.optInt("cafe", 0) +
                        waiting.optInt("piano", 0)
                } else 0
                broadcastStateLocked()
                return
            }

            "match_waiting" -> {
                matching = true
                matchVibe = msg.optString("vibe", matchVibe)
                matchQueueSize = msg.optInt("queueSize", 1).coerceAtLeast(1)
                broadcastStateLocked()
                return
            }

            "match_cancelled" -> {
                matching = false
                broadcastStateLocked()
                return
            }

            "incoming_knock" -> {
                val fromUid = msg.optString("fromUid", "").trim()
                val fromNick = msg.optString("fromNick", "猫友").trim().ifEmpty { "猫友" }
                val fromBreed = msg.optString("fromBreed", "orange-tabby")
                pendingKnock = JSONObject().apply {
                    put("fromUid", fromUid)
                    put("fromNick", fromNick)
                    put("fromBreed", fromBreed)
                }
                if (!KuroEventBus.mainActivityResumed.get() && fromUid.isNotEmpty()) {
                    showIncomingKnockNotification(ctx, fromUid, fromNick)
                }
                broadcastStateLocked()
                return
            }

            "knock_sent" -> {
                outgoingKnockUid = msg.optString("targetUid", outgoingKnockUid ?: "")
                outgoingKnockNick = msg.optString("targetNick", outgoingKnockNick ?: "好友")
                noticeText = "已向 ${outgoingKnockNick} 敲门，等待开门…"
                broadcastStateLocked()
                return
            }

            "knock_declined" -> {
                val nick = msg.optString("targetNick", outgoingKnockNick ?: "对方")
                outgoingKnockUid = null
                outgoingKnockNick = null
                noticeText = "$nick 暂时不方便开门"
                broadcastStateLocked()
                return
            }

            "knock_cancelled" -> {
                val fromUid = msg.optString("fromUid", "")
                if (pendingKnock?.optString("fromUid").equals(fromUid, ignoreCase = true)) {
                    pendingKnock = null
                    cancelKnockNotification(ctx)
                }
                broadcastStateLocked()
                return
            }

            "room_joined" -> {
                matching = false
                pendingKnock = null
                outgoingKnockUid = null
                outgoingKnockNick = null
                cancelKnockNotification(ctx)

                val peerRaw = msg.optJSONObject("peer") ?: JSONObject()
                val peerUid = peerRaw.optString("uid", "").trim()
                val peerNick = peerRaw.optString("nick", "好友").trim().ifEmpty { "好友" }
                val peerBreed = peerRaw.optString("breed", "orange-tabby")
                val anonymous = msg.optBoolean("anonymous", false)
                val freeChatUnlocked = if (msg.has("freeChatUnlocked")) {
                    msg.optBoolean("freeChatUnlocked", !anonymous)
                } else {
                    !anonymous
                }

                peerAppearanceJson = msg.optJSONObject("peerAppearance")
                peerGuestProp = "cushion"
                activeRoom = JSONObject().apply {
                    put("roomId", msg.optString("roomId", ""))
                    put("role", msg.optString("role", "host"))
                    put("mode", msg.optString("mode", "desk"))
                    put("matched", msg.optBoolean("matched", false))
                    put("anonymous", anonymous)
                    put("freeChatUnlocked", freeChatUnlocked)
                    put("friendState", if (anonymous) "none" else "friends")
                    put("peer", JSONObject().apply {
                        put("uid", peerUid)
                        put("nick", peerNick)
                        put("breed", peerBreed)
                    })
                }
                if (!anonymous && KuroPrefs.isValidVisitUid(peerUid)) {
                    KuroPrefs.upsertVisitFriend(ctx, peerUid, lastNick = peerNick, lastBreed = peerBreed)
                    friendsOnlineMap[peerUid.uppercase(Locale.ROOT)] = true
                }
                noticeText = ""

                // Immediately push our appearance & companion prop to peer (plus a backup after 1.6s)
                cachedHostAppearanceJson?.let { appJson ->
                    sendHostSkinThrottledLocked(appJson, force = true)
                }
                sendJsonLocked(JSONObject().apply {
                    put("t", "v_prop")
                    put("prop", myGuestProp)
                })
                mainHandler.postDelayed({
                    synchronized(lock) {
                        if (status == "online" && activeRoom != null) {
                            cachedHostAppearanceJson?.let { sendHostSkinThrottledLocked(it, force = true) }
                        }
                    }
                }, 1700L)

                KuroEventBus.postVisitRoomChanged(true, getActiveRoomJson())
                broadcastStateLocked()
                return
            }

            "peer_profile" -> {
                val peer = msg.optJSONObject("peer") ?: return
                activeRoom?.put("peer", peer)
                broadcastStateLocked()
                return
            }

            "peer_left" -> {
                val nick = msg.optString("nick", getActivePeerNick().ifEmpty { "好友" })
                clearRoomLocked()
                noticeText = "$nick 已离开房间"
                broadcastStateLocked()
                return
            }

            "friends_status" -> {
                val map = msg.optJSONObject("friends") ?: return
                val keys = map.keys()
                while (keys.hasNext()) {
                    val uid = keys.next()
                    val entry = map.optJSONObject(uid) ?: continue
                    friendsOnlineMap[uid.uppercase(Locale.ROOT)] = entry.optBoolean("online", false)
                }
                broadcastStateLocked()
                return
            }

            "friend_req_sent" -> {
                activeRoom?.put("friendState", "sent")
                broadcastStateLocked()
                return
            }

            "friend_req_received" -> {
                activeRoom?.put("friendState", "received")
                activeRoom?.put("incomingFriendReqNick", msg.optString("fromNick", "陌生搭子"))
                broadcastStateLocked()
                return
            }

            "friend_req_declined", "friend_req_closed" -> {
                activeRoom?.put("friendState", "declined")
                broadcastStateLocked()
                return
            }

            "friend_exchanged" -> {
                val peerUid = msg.optString("peerUid", "").trim()
                val peerNick = msg.optString("peerNick", "好友").trim()
                val peerBreed = msg.optString("peerBreed", "black")
                activeRoom?.apply {
                    put("anonymous", false)
                    put("freeChatUnlocked", msg.optBoolean("freeChatUnlocked", true))
                    put("friendState", "friends")
                    optJSONObject("peer")?.apply {
                        if (peerUid.isNotEmpty()) put("uid", peerUid)
                        if (peerNick.isNotEmpty()) put("nick", peerNick)
                        put("breed", peerBreed)
                    }
                }
                if (KuroPrefs.isValidVisitUid(peerUid)) {
                    KuroPrefs.upsertVisitFriend(ctx, peerUid, lastNick = peerNick, lastBreed = peerBreed)
                    friendsOnlineMap[peerUid.uppercase(Locale.ROOT)] = true
                }
                noticeText = "已互加好友，自由聊天已解锁！"
                broadcastStateLocked()
                return
            }

            "uid_friend_pending" -> {
                incomingFriendReqs.clear()
                val arr = msg.optJSONArray("requests")
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        arr.optJSONObject(i)?.let { incomingFriendReqs.add(it) }
                    }
                }
                broadcastStateLocked()
                return
            }

            "uid_friend_incoming" -> {
                val req = msg.optJSONObject("request") ?: return
                val reqId = req.optString("reqId", "")
                incomingFriendReqs.removeAll { it.optString("reqId") == reqId }
                incomingFriendReqs.add(0, req)
                broadcastStateLocked()
                return
            }

            "uid_friend_sent" -> {
                val targetNick = msg.optString("targetNick", msg.optString("targetUid", ""))
                noticeText = "好友申请已发送给 $targetNick"
                broadcastStateLocked()
                return
            }

            "uid_friend_accepted" -> {
                val peerUid = msg.optString("peerUid", "").trim()
                val peerNick = msg.optString("peerNick", "猫友").trim()
                val peerBreed = msg.optString("peerBreed", "black")
                if (KuroPrefs.isValidVisitUid(peerUid)) {
                    KuroPrefs.upsertVisitFriend(ctx, peerUid, lastNick = peerNick, lastBreed = peerBreed)
                    friendsOnlineMap[peerUid.uppercase(Locale.ROOT)] = true
                }
                noticeText = "已与 $peerNick 成为好友！"
                broadcastStateLocked()
                return
            }

            "uid_friend_declined" -> {
                val targetNick = msg.optString("targetNick", msg.optString("targetUid", ""))
                noticeText = "$targetNick 拒绝了好友申请"
                broadcastStateLocked()
                return
            }

            "uid_friend_req_removed" -> {
                val reqId = msg.optString("reqId", "")
                incomingFriendReqs.removeAll { it.optString("reqId") == reqId }
                broadcastStateLocked()
                return
            }

            "uid_friend_removed" -> {
                val peerUid = msg.optString("peerUid", "").trim()
                if (peerUid.isNotEmpty()) {
                    KuroPrefs.removeVisitFriend(ctx, peerUid)
                    friendsOnlineMap.remove(peerUid.uppercase(Locale.ROOT))
                }
                broadcastStateLocked()
                return
            }

            "profile_moderated" -> {
                val clean = msg.optString("nick", "").trim()
                if (clean.isNotEmpty()) {
                    myNick = KuroPrefs.setVisitNick(ctx, clean)
                    broadcastStateLocked()
                }
                return
            }

            "error" -> {
                val code = msg.optString("code", "ERR")
                val errMsg = msg.optString("msg", "连接异常")
                if (code == "OFFLINE" || code == "BUSY" || code == "DND" || code == "FRIENDS_ONLY") {
                    outgoingKnockUid = null
                    outgoingKnockNick = null
                }
                noticeText = errMsg
                broadcastStateLocked()
                return
            }
        }

        // Room relay messages (`v_*` / `p_*`)
        if (t.startsWith("v_") || t.startsWith("p_")) {
            if (t == "v_skin") {
                msg.optJSONObject("appearance")?.let { peerAppearanceJson = it }
            } else if (t == "v_prop") {
                val p = msg.optString("prop", "")
                if (p in setOf("pure", "cushion", "scratcher", "cafe", "book")) {
                    peerGuestProp = p
                }
            }
            if (t.startsWith("v_plugin_")) {
                KuroEventBus.postVisitPluginPacket(rawText)
                if (t == "v_plugin_invite") {
                    KuroEventBus.postVisitPluginInviteIncoming(rawText)
                }
            }
            KuroEventBus.postVisitRelayMessage(rawText)
        }
    }

    private fun clearRoomLocked() {
        val hadRoom = activeRoom != null
        activeRoom = null
        peerAppearanceJson = null
        peerGuestProp = "cushion"
        pendingSkinResendRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingSkinResendRunnable = null
        if (hadRoom) {
            KuroEventBus.postVisitRoomChanged(false, null)
        }
    }

    private fun sendJsonLocked(obj: JSONObject): Boolean {
        val socket = ws ?: return false
        return try {
            socket.send(obj.toString())
        } catch (_: Throwable) {
            false
        }
    }

    private fun buildFriendUidArray(ctx: Context): JSONArray {
        val arr = JSONArray()
        for (f in KuroPrefs.getVisitFriends(ctx).take(200)) {
            arr.put(f.uid)
        }
        return arr
    }

    private fun broadcastStateLocked() {
        val ctx = appCtx ?: return
        KuroEventBus.postVisitStateChanged(getSnapshotJson(ctx))
    }

    // ---- Background Knock Notification ----

    private fun ensureKnockNotificationChannel(ctx: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            val ch = NotificationChannel(
                KNOCK_CHANNEL_ID,
                KuroI18n.t(ctx, "notif_visit_ch_name"),
                NotificationManager.IMPORTANCE_HIGH
            )
            nm.createNotificationChannel(ch)
        }
    }

    private fun showIncomingKnockNotification(ctx: Context, fromUid: String, fromNick: String) {
        try {
            ensureKnockNotificationChannel(ctx)
            val openPi = PendingIntent.getActivity(
                ctx,
                40,
                Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val acceptPi = PendingIntent.getBroadcast(
                ctx,
                41,
                Intent(ctx, KuroVisitActionReceiver::class.java)
                    .setAction(KuroVisitActionReceiver.ACTION_ACCEPT_KNOCK)
                    .putExtra(KuroVisitActionReceiver.EXTRA_FROM_UID, fromUid),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val declinePi = PendingIntent.getBroadcast(
                ctx,
                42,
                Intent(ctx, KuroVisitActionReceiver::class.java)
                    .setAction(KuroVisitActionReceiver.ACTION_DECLINE_KNOCK)
                    .putExtra(KuroVisitActionReceiver.EXTRA_FROM_UID, fromUid),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val notif = NotificationCompat.Builder(ctx, KNOCK_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_kurocat)
                .setContentTitle(KuroI18n.t(ctx, "notif_visit_knock_title"))
                .setContentText(String.format(KuroI18n.t(ctx, "notif_visit_knock_body_fmt"), fromNick))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(openPi)
                .addAction(0, KuroI18n.t(ctx, "btn_visit_accept"), acceptPi)
                .addAction(0, KuroI18n.t(ctx, "btn_visit_decline"), declinePi)
                .build()
            val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.notify(KNOCK_NOTIF_ID, notif)
        } catch (_: Throwable) {
            // Notification permission may not be granted yet
        }
    }

    private fun cancelKnockNotification(ctx: Context) {
        try {
            val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.cancel(KNOCK_NOTIF_ID)
        } catch (_: Throwable) {
        }
    }
}
