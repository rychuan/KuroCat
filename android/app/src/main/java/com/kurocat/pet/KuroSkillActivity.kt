package com.kurocat.pet

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.MediaStore
import android.util.Base64
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/**
 * Strictly sandboxed offline Skill Host Activity for KuroCat Android v5.2.7.
 *
 * Security invariants:
 * - Loads ONLY `https://appassets.androidplatform.net/assets/web/android-skill-host.html` via `WebViewAssetLoader`.
 * - `shouldInterceptRequest` ONLY serves `appassets.androidplatform.net` from local APK assets and returns
 *   `403 Forbidden` empty responses for EVERY other host or scheme (zero external network access).
 * - `allowFileAccess = false`, `allowContentAccess = false`, `shouldOverrideUrlLoading` blocks all navigations.
 * - Exposes the full desktop-parity `KuroSkillAndroid` `@JavascriptInterface` bridge.
 */
class KuroSkillActivity : AppCompatActivity(), KuroPetListener {

    companion object {
        const val EXTRA_SKILL_ID = "skill_id"
        const val EXTRA_AUTO_JOINED = "auto_joined"

        private const val HOST_ORIGIN = "appassets.androidplatform.net"
        private const val SNAPSHOT_TIMEOUT_MS = 2500L
        private const val TYPING_EVENT_THROTTLE_MS = 250L
        private const val MAX_PNG_BYTES = 8 * 1024 * 1024
        private const val MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024
        private const val MAX_PLUGIN_PACKET_BYTES = 4096
        private val PNG_MAGIC = byteArrayOf(
            0x89.toByte(), 'P'.code.toByte(), 'N'.code.toByte(), 'G'.code.toByte(),
            0x0D, 0x0A, 0x1A, 0x0A,
        )
        private val ALLOWED_TEXT_EXTS = setOf("txt", "md", "json", "csv", "tsv", "yaml", "yml", "lrc")
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val pendingSnapshots = ConcurrentHashMap<String, Runnable>()
    private val lastTypingEmitMonoMs = AtomicLong(0L)

    private var webView: WebView? = null
    private var pageReady = false
    private var skillId: String = ""
    private var autoJoined: Boolean = false
    private var stageOrPoseTouched: Boolean = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        KuroSkillsStore.init(this)

        skillId = KuroSkillsStore.sanitizeSkillId(intent?.getStringExtra(EXTRA_SKILL_ID) ?: "")
        autoJoined = intent?.getBooleanExtra(EXTRA_AUTO_JOINED, false) == true
        if (skillId.isEmpty()) {
            finish()
            return
        }

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#0B0E15"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        val wv = createSandboxedWebView()
        webView = wv
        root.addView(
            wv,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            ),
        )
        setContentView(root)

        KuroEventBus.register(this)
        loadSkillHostUrl(skillId, autoJoined)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val nextSkillId = KuroSkillsStore.sanitizeSkillId(intent.getStringExtra(EXTRA_SKILL_ID) ?: "")
        val nextAutoJoined = intent.getBooleanExtra(EXTRA_AUTO_JOINED, false)
        if (nextSkillId.isNotEmpty() && (nextSkillId != skillId || nextAutoJoined != autoJoined)) {
            releaseStageRuntimeIfNeeded("skill_switched")
            skillId = nextSkillId
            autoJoined = nextAutoJoined
            loadSkillHostUrl(skillId, autoJoined)
        }
    }

    override fun onResume() {
        super.onResume()
        webView?.onResume()
        webView?.resumeTimers()
    }

    override fun onPause() {
        webView?.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        cancelAllPendingSnapshots()
        releaseStageRuntimeIfNeeded("window_closed")
        KuroEventBus.unregister(this)
        webView?.let { wv ->
            (wv.parent as? ViewGroup)?.removeView(wv)
            wv.removeJavascriptInterface("KuroSkillAndroid")
            wv.stopLoading()
            wv.destroy()
        }
        webView = null
        pageReady = false
        super.onDestroy()
    }

    private fun loadSkillHostUrl(targetSkillId: String, isAutoJoined: Boolean) {
        pageReady = false
        val encodedId = Uri.encode(targetSkillId)
        val flag = if (isAutoJoined) "1" else "0"
        val url = "https://$HOST_ORIGIN/assets/web/android-skill-host.html?skillId=$encodedId&autoJoined=$flag"
        webView?.loadUrl(url)
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Suppress("DEPRECATION")
    private fun createSandboxedWebView(): WebView {
        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        return WebView(this).apply {
            setBackgroundColor(Color.parseColor("#0B0E15"))
            overScrollMode = WebView.OVER_SCROLL_NEVER
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = false
                allowContentAccess = false
                allowFileAccessFromFileURLs = false
                allowUniversalAccessFromFileURLs = false
                javaScriptCanOpenWindowsAutomatically = false
                setSupportMultipleWindows(false)
                mediaPlaybackRequiresUserGesture = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                cacheMode = WebSettings.LOAD_DEFAULT
            }
            addJavascriptInterface(KuroSkillAndroid(), "KuroSkillAndroid")
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest,
                ): WebResourceResponse {
                    val uri = request.url
                    val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: ""
                    val host = uri.host?.lowercase(Locale.ROOT) ?: ""
                    if (scheme == "https" && host == HOST_ORIGIN) {
                        return assetLoader.shouldInterceptRequest(uri) ?: emptyResponse(404, "Not Found")
                    }
                    return emptyResponse(403, "Forbidden")
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest,
                ): Boolean {
                    val uri = request.url
                    val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: ""
                    val host = uri.host?.lowercase(Locale.ROOT) ?: ""
                    val path = uri.path ?: ""
                    val isHostPage = scheme == "https" &&
                        host == HOST_ORIGIN &&
                        path == "/assets/web/android-skill-host.html"
                    return !isHostPage
                }

                override fun onPageFinished(view: WebView?, url: String?) {
                    pageReady = true
                }

                override fun onRenderProcessGone(
                    view: WebView?,
                    detail: RenderProcessGoneDetail?,
                ): Boolean {
                    if (!isFinishing && !isDestroyed) {
                        finish()
                    }
                    return true
                }
            }
        }
    }

    private fun emptyResponse(statusCode: Int, reasonPhrase: String): WebResourceResponse =
        WebResourceResponse(
            "text/plain",
            "utf-8",
            statusCode,
            reasonPhrase,
            mapOf("Cache-Control" to "no-store"),
            ByteArrayInputStream(ByteArray(0)),
        )

    private fun jsQuote(value: String): String =
        JSONObject.quote(value)
            .replace("\u2028", "\\u2028")
            .replace("\u2029", "\\u2029")

    private fun evalJs(script: String) {
        mainHandler.post {
            if (isFinishing || isDestroyed) return@post
            webView?.evaluateJavascript(script, null)
        }
    }

    private fun dispatchSkillEvent(type: String, payload: Any?) {
        if (!pageReady || isFinishing || isDestroyed) return
        val envelope = JSONObject().apply {
            put("type", type)
            put("payload", payload ?: JSONObject.NULL)
        }
        val quotedEnvelope = jsQuote(envelope.toString())
        val quotedType = jsQuote(type)
        val quotedPayload = when (payload) {
            null, JSONObject.NULL -> "null"
            is JSONObject -> jsQuote(payload.toString())
            else -> jsQuote(payload.toString())
        }
        evalJs(
            "(function(){var fn=window.__kuroAndroidSkillEvent;if(typeof fn!=='function')return;" +
                "if(fn.length>=2){fn($quotedType,$quotedPayload);}else{fn($quotedEnvelope);}})();",
        )
    }

    private fun deliverSnapshotResult(reqId: String, ok: Boolean, dataUrlOrError: String) {
        val qReq = jsQuote(reqId)
        val qVal = jsQuote(dataUrlOrError)
        evalJs(
            "window.__kuroAndroidSnapshotResult && window.__kuroAndroidSnapshotResult($qReq, $ok, $qVal);",
        )
    }

    private fun cancelAllPendingSnapshots() {
        val entries = pendingSnapshots.entries.toList()
        pendingSnapshots.clear()
        for ((_, runnable) in entries) {
            mainHandler.removeCallbacks(runnable)
        }
    }

    private fun releaseStageRuntimeIfNeeded(reason: String) {
        if (!stageOrPoseTouched || skillId.isEmpty()) return
        stageOrPoseTouched = false
        for (cmdType in listOf("stage-release", "pose-clear", "peer-pose-clear", "rhythm-stop")) {
            val cmd = JSONObject().apply {
                put("type", cmdType)
                put("skillId", skillId)
                put("payload", JSONObject().put("reason", reason))
            }
            KuroEventBus.postSkillStageCommand(cmd.toString())
        }
    }

    private fun buildPetMetaJson(): JSONObject {
        val appCtx = applicationContext
        val breed = KuroPrefs.getBreed(appCtx)
        val collarName = KuroPrefs.getCatNameTagEntry(appCtx, breed).name.trim()
        val resolvedName = KuroPrefs.getVisitNick(appCtx).trim()
            .ifEmpty { collarName }
            .ifEmpty { KuroI18n.skinName(appCtx, breed) }
            .ifEmpty { "KuroCat" }
        return JSONObject().apply {
            put("breed", breed)
            put("name", resolvedName)
            put("renderMode", KuroPrefs.getRenderMode(appCtx))
            put("locale", KuroI18n.resolveLocale(appCtx))
        }
    }

    private fun buildEnrichedVisitRoomJson(rawRoomJson: String?): JSONObject? {
        if (rawRoomJson.isNullOrBlank()) return null
        val room = runCatching { JSONObject(rawRoomJson) }.getOrNull() ?: return null
        val appCtx = applicationContext
        if (!room.has("self")) {
            room.put("self", JSONObject().apply {
                put("uid", KuroPrefs.getOrCreateVisitUid(appCtx))
                put("nick", KuroPrefs.getVisitNick(appCtx))
                put("breed", KuroPrefs.getBreed(appCtx))
            })
        }
        room.put("autoJoined", autoJoined)
        return room
    }

    // ---- KuroPetListener Events ----

    override fun onSkillSnapshotResult(reqId: String, ok: Boolean, dataUrlOrError: String) {
        val timeoutRunnable = pendingSnapshots.remove(reqId) ?: return
        mainHandler.removeCallbacks(timeoutRunnable)
        deliverSnapshotResult(reqId, ok, dataUrlOrError)
    }

    override fun onVisitPluginPacket(packetJson: String) {
        val parsed = runCatching { JSONObject(packetJson) }.getOrNull() ?: return
        dispatchSkillEvent("visit-plugin-recv", parsed)
    }

    override fun onVisitRoomChanged(active: Boolean, roomJson: String?) {
        val payload = if (active) buildEnrichedVisitRoomJson(roomJson) else null
        dispatchSkillEvent("visit-room-changed", payload)
    }

    override fun onTypingBurst(count: Int, kind: String) {
        if (!pageReady) return
        val now = SystemClock.elapsedRealtime()
        val prev = lastTypingEmitMonoMs.get()
        if (now - prev < TYPING_EVENT_THROTTLE_MS) return
        if (!lastTypingEmitMonoMs.compareAndSet(prev, now)) return
        val live = runCatching {
            JSONObject(KuroSkillsStore.getActivityLiveStateJson(applicationContext))
        }.getOrElse { JSONObject() }
        live.put("count", count)
        live.put("kind", kind)
        dispatchSkillEvent("activity-tick", live)
    }

    override fun onSettingsChanged() {
        dispatchSkillEvent("pet-changed", buildPetMetaJson())
    }

    override fun onWardrobeChanged() {
        dispatchSkillEvent("pet-changed", buildPetMetaJson())
    }

    // ---- Media / File Export Helpers ----

    private fun decodePngDataUrl(dataUrl: String): Pair<ByteArray?, String?> {
        val trimmed = dataUrl.trim()
        val prefix = "data:image/png;base64,"
        if (!trimmed.startsWith(prefix, ignoreCase = true)) {
            return null to "仅支持 PNG 格式图片导出"
        }
        val b64 = trimmed.substring(prefix.length)
        val bytes = try {
            Base64.decode(b64, Base64.DEFAULT)
        } catch (_: Throwable) {
            return null to "无效的 Base64 图片数据"
        }
        if (bytes.size > MAX_PNG_BYTES) {
            return null to "导出的图片体积超过 8 MB 上限"
        }
        if (bytes.size < PNG_MAGIC.size) {
            return null to "无效的 PNG 图片头部"
        }
        for (i in PNG_MAGIC.indices) {
            if (bytes[i] != PNG_MAGIC[i]) {
                return null to "无效的 PNG 图片头部"
            }
        }
        return bytes to null
    }

    private fun sanitizePngFilename(suggested: String?): String {
        val base = suggested.orEmpty().trim().substringAfterLast('/').substringAfterLast('\\')
        val stem = when {
            base.endsWith(".png", ignoreCase = true) -> base.dropLast(4)
            else -> base
        }
        val clean = buildString {
            for (ch in stem) {
                if (ch in 'a'..'z' || ch in 'A'..'Z' || ch in '0'..'9' || ch == '-' || ch == '_' || ch == '.') {
                    append(ch)
                    if (length >= 64) break
                }
            }
        }.trim('.')
        return if (clean.isEmpty()) "KuroCat-Report.png" else "$clean.png"
    }

    private fun sanitizeTextFilename(suggested: String?): String {
        val base = suggested.orEmpty().trim().substringAfterLast('/').substringAfterLast('\\')
        val dotIdx = base.lastIndexOf('.')
        val rawStem = if (dotIdx > 0) base.substring(0, dotIdx) else base
        val rawExt = if (dotIdx > 0) base.substring(dotIdx + 1).lowercase(Locale.ROOT) else ""
        val ext = if (rawExt in ALLOWED_TEXT_EXTS) rawExt else "txt"
        val cleanStem = buildString {
            for (ch in rawStem) {
                if (ch.isLetterOrDigit() || ch == '-' || ch == '_' || ch == ' ' || ch == '.') {
                    append(ch)
                    if (length >= 64) break
                }
            }
        }.trim().trim('.')
        return if (cleanStem.isEmpty()) "kurocat-skill.$ext" else "$cleanStem.$ext"
    }

    private fun savePngToGallery(bytes: ByteArray, cleanName: String): Triple<Boolean, String, Uri?> {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val resolver = contentResolver
            val values = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, cleanName)
                put(MediaStore.Images.Media.MIME_TYPE, "image/png")
                put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/KuroCat")
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
            val uri = runCatching {
                resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            }.getOrNull()
            if (uri != null) {
                val wrote = runCatching {
                    resolver.openOutputStream(uri)?.use { os ->
                        os.write(bytes)
                        os.flush()
                    } ?: throw IllegalStateException("openOutputStream returned null")
                    val done = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
                    resolver.update(uri, done, null, null)
                    true
                }.getOrElse {
                    runCatching { resolver.delete(uri, null, null) }
                    false
                }
                if (wrote) {
                    return Triple(true, "Pictures/KuroCat/$cleanName", uri)
                }
            }
        }

        // API 26-28 or MediaStore fallback
        return try {
            val dir = File(getExternalFilesDir(Environment.DIRECTORY_PICTURES) ?: filesDir, "KuroCat")
            if (!dir.exists()) dir.mkdirs()
            val dest = uniqueFile(dir, cleanName, ".png")
            FileOutputStream(dest).use { it.write(bytes) }
            Triple(true, dest.absolutePath, null)
        } catch (t: Throwable) {
            Triple(false, t.message ?: "保存图片失败", null)
        }
    }

    private fun uniqueFile(dir: File, filename: String, suffix: String): File {
        val first = File(dir, filename)
        if (!first.exists()) return first
        val stem = if (filename.endsWith(suffix, ignoreCase = true)) {
            filename.dropLast(suffix.length)
        } else {
            filename
        }
        for (idx in 2..999) {
            val cand = File(dir, "$stem-$idx$suffix")
            if (!cand.exists()) return cand
        }
        return File(dir, "$stem-${System.currentTimeMillis()}$suffix")
    }

    private fun showToast(msg: String) {
        mainHandler.post {
            if (!isFinishing && !isDestroyed) {
                Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun isZhLocale(): Boolean =
        KuroI18n.resolveLocale(applicationContext).startsWith("zh", ignoreCase = true)

    // ---- WebView @JavascriptInterface Bridge (`KuroSkillAndroid`) ----

    private inner class KuroSkillAndroid {

        @JavascriptInterface
        fun loadSkillPackage(skillId: String?): String =
            KuroSkillsStore.loadPackageJson(applicationContext, skillId.orEmpty()) ?: "null"

        @JavascriptInterface
        fun storageGet(skillId: String?, key: String?): String =
            KuroSkillsStore.storageGet(applicationContext, skillId.orEmpty(), key.orEmpty())

        @JavascriptInterface
        fun storageSet(skillId: String?, key: String?, valueJson: String?): Boolean =
            KuroSkillsStore.storageSet(applicationContext, skillId.orEmpty(), key.orEmpty(), valueJson)

        @JavascriptInterface
        fun storageListKeys(skillId: String?): String =
            KuroSkillsStore.storageListKeys(applicationContext, skillId.orEmpty())

        @JavascriptInterface
        fun activityGetDay(date: String?): String =
            KuroSkillsStore.getActivityDayJson(applicationContext, date)

        @JavascriptInterface
        fun activityGetHistory(limit: Int): String =
            KuroSkillsStore.getActivityHistoryJson(applicationContext, limit)

        @JavascriptInterface
        fun activityGetLiveState(): String =
            KuroSkillsStore.getActivityLiveStateJson(applicationContext)

        @JavascriptInterface
        fun activityClockOut(): String =
            KuroSkillsStore.clockOut(applicationContext)

        @JavascriptInterface
        fun activityClearClockOut(): String =
            KuroSkillsStore.clearClockOut(applicationContext)

        @JavascriptInterface
        fun activityGetWorkdayConfig(): String =
            KuroSkillsStore.getWorkdayConfigJson(applicationContext)

        @JavascriptInterface
        fun activitySetWorkdayConfig(configJson: String?): String =
            KuroSkillsStore.setWorkdayConfigJson(applicationContext, configJson ?: "{}")

        @JavascriptInterface
        fun systemGetStatus(): String =
            KuroSkillsStore.getSystemStatusJson(applicationContext)

        @JavascriptInterface
        fun reminderUpsert(skillId: String?, ruleJson: String?): String =
            KuroSkillsStore.reminderUpsert(applicationContext, skillId.orEmpty(), ruleJson ?: "{}")

        @JavascriptInterface
        fun reminderList(skillId: String?): String =
            KuroSkillsStore.reminderList(applicationContext, skillId.orEmpty())

        @JavascriptInterface
        fun reminderRemove(skillId: String?, ruleId: String?): Boolean =
            KuroSkillsStore.reminderRemove(applicationContext, skillId.orEmpty(), ruleId.orEmpty())

        @JavascriptInterface
        fun reminderClear(skillId: String?): Boolean =
            KuroSkillsStore.reminderClear(applicationContext, skillId.orEmpty())

        @JavascriptInterface
        fun petGetMeta(): String = buildPetMetaJson().toString()

        @JavascriptInterface
        fun petGetMemory(): String =
            KuroSkillsStore.getCompanionMemoryJson(applicationContext)

        @JavascriptInterface
        fun petCommand(cmdJson: String?): Boolean {
            val raw = cmdJson?.trim().orEmpty()
            if (raw.isEmpty()) return false
            val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return false
            val type = obj.optString("type", "").trim()
            if (type.isEmpty()) return false
            when (type) {
                "dock-set" -> KuroEventBus.activeSkillDockCmdJson = raw
                "dock-clear" -> KuroEventBus.activeSkillDockCmdJson = null
                "stage-acquire",
                "pose-set",
                "pose-motion",
                "pose-lookat",
                "pose-facing",
                "peer-pose-set",
                "peer-pose-motion",
                "rhythm-start",
                -> stageOrPoseTouched = true
            }
            KuroEventBus.postSkillStageCommand(raw)
            return true
        }

        @JavascriptInterface
        fun petCaptureSnapshotAsync(reqId: String?, optionsJson: String?) {
            val cleanReqId = reqId?.trim().orEmpty()
            if (cleanReqId.isEmpty()) return
            val safeOpts = optionsJson?.takeIf { it.isNotBlank() } ?: "{}"
            val timeoutRunnable = Runnable {
                if (pendingSnapshots.remove(cleanReqId) != null) {
                    deliverSnapshotResult(cleanReqId, false, "timeout")
                }
            }
            pendingSnapshots.put(cleanReqId, timeoutRunnable)?.let { prev ->
                mainHandler.removeCallbacks(prev)
            }
            mainHandler.postDelayed(timeoutRunnable, SNAPSHOT_TIMEOUT_MS)
            KuroEventBus.postSkillSnapshotRequested(cleanReqId, safeOpts)
        }

        @JavascriptInterface
        fun getStageScreenState(): String {
            val bounds = KuroEventBus.overlayBounds
            val winX = if (bounds.size >= 4) bounds[0] else 0
            val winY = if (bounds.size >= 4) bounds[1] else 0
            val winW = if (bounds.size >= 4) bounds[2].coerceAtLeast(1) else 320
            val winH = if (bounds.size >= 4) bounds[3].coerceAtLeast(1) else 320
            val dm = resources.displayMetrics
            return JSONObject().apply {
                put("cursorX", winX + winW / 2)
                put("cursorY", winY + winH / 2)
                put("winX", winX)
                put("winY", winY)
                put("winW", winW)
                put("winH", winH)
                put("monitorLeft", 0)
                put("monitorTop", 0)
                put("monitorRight", dm.widthPixels)
                put("monitorBottom", dm.heightPixels)
                put("scaleFactor", dm.density.toDouble())
            }.toString()
        }

        @JavascriptInterface
        fun imageSavePng(dataUrl: String?, filename: String?): String {
            val (bytes, err) = decodePngDataUrl(dataUrl.orEmpty())
            if (bytes == null) {
                return JSONObject().put("ok", false).put("error", err ?: "Invalid PNG").toString()
            }
            val cleanName = sanitizePngFilename(filename)
            val (ok, pathOrErr, _) = savePngToGallery(bytes, cleanName)
            if (!ok) {
                return JSONObject().put("ok", false).put("error", pathOrErr).toString()
            }
            showToast(if (isZhLocale()) "已保存图片：$cleanName" else "Saved image: $cleanName")
            return JSONObject().apply {
                put("ok", true)
                put("path", pathOrErr)
            }.toString()
        }

        @JavascriptInterface
        fun imageCopyPng(dataUrl: String?): String {
            val (bytes, err) = decodePngDataUrl(dataUrl.orEmpty())
            if (bytes == null) {
                return JSONObject().put("ok", false).put("error", err ?: "Invalid PNG").toString()
            }
            val cleanName = "KuroCat-Clip-${System.currentTimeMillis()}.png"
            val (ok, pathOrErr, mediaUri) = savePngToGallery(bytes, cleanName)
            if (!ok) {
                return JSONObject().put("ok", false).put("error", pathOrErr).toString()
            }
            if (mediaUri != null) {
                mainHandler.post {
                    runCatching {
                        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                        cm?.setPrimaryClip(ClipData.newUri(contentResolver, "KuroCat Image", mediaUri))
                    }
                }
                showToast(
                    if (isZhLocale()) "已复制图片到剪贴板（同时保存至相册）" else "Image copied (saved to Pictures/KuroCat)",
                )
            } else {
                showToast(
                    if (isZhLocale()) "图片已保存至：$cleanName" else "Saved image: $cleanName",
                )
            }
            return JSONObject().put("ok", true).put("path", pathOrErr).toString()
        }

        @JavascriptInterface
        fun fileSaveText(defaultName: String?, content: String?): String {
            val bytes = content.orEmpty().toByteArray(Charsets.UTF_8)
            if (bytes.size > MAX_TEXT_FILE_BYTES) {
                return JSONObject().apply {
                    put("ok", false)
                    put("cancelled", false)
                    put("error", "导出的文本体积超过 2 MB 安全上限")
                }.toString()
            }
            val cleanName = sanitizeTextFilename(defaultName)
            val ext = cleanName.substringAfterLast('.', "txt").lowercase(Locale.ROOT)
            val mime = when (ext) {
                "json" -> "application/json"
                "csv" -> "text/csv"
                "md" -> "text/markdown"
                else -> "text/plain"
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val resolver = contentResolver
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, cleanName)
                    put(MediaStore.Downloads.MIME_TYPE, mime)
                    put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/KuroCat")
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val uri = runCatching {
                    resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                }.getOrNull()
                if (uri != null) {
                    val wrote = runCatching {
                        resolver.openOutputStream(uri)?.use { os ->
                            os.write(bytes)
                            os.flush()
                        } ?: throw IllegalStateException("openOutputStream returned null")
                        val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
                        resolver.update(uri, done, null, null)
                        true
                    }.getOrElse {
                        runCatching { resolver.delete(uri, null, null) }
                        false
                    }
                    if (wrote) {
                        showToast(if (isZhLocale()) "已导出文件：$cleanName" else "Saved file: $cleanName")
                        return JSONObject().apply {
                            put("ok", true)
                            put("cancelled", false)
                            put("name", cleanName)
                            put("bytes", bytes.size)
                        }.toString()
                    }
                }
            }

            return try {
                val dir = File(getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS) ?: filesDir, "KuroCat")
                if (!dir.exists()) dir.mkdirs()
                val dest = uniqueFile(dir, cleanName, ".$ext")
                FileOutputStream(dest).use { it.write(bytes) }
                showToast(if (isZhLocale()) "已导出文件：${dest.name}" else "Saved file: ${dest.name}")
                JSONObject().apply {
                    put("ok", true)
                    put("cancelled", false)
                    put("name", dest.name)
                    put("bytes", bytes.size)
                }.toString()
            } catch (t: Throwable) {
                JSONObject().apply {
                    put("ok", false)
                    put("cancelled", false)
                    put("error", t.message ?: "保存文件失败")
                }.toString()
            }
        }

        @JavascriptInterface
        fun openSourceUrl(skillId: String?): Boolean {
            val meta = KuroSkillsStore.getInstalled(applicationContext, skillId.orEmpty()) ?: return false
            val url = meta.sourceUrl.trim()
            val allowed = url.startsWith("https://github.com/qianyiai/KuroCat") ||
                url.startsWith("https://cnb.cool/kurocat/")
            if (!allowed) return false
            mainHandler.post {
                runCatching {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                }
            }
            return true
        }

        @JavascriptInterface
        fun closeWindow() {
            mainHandler.post {
                if (!isFinishing && !isDestroyed) {
                    finish()
                }
            }
        }

        @JavascriptInterface
        fun visitGetRoom(): String {
            val enriched = buildEnrichedVisitRoomJson(KuroVisitManager.getActiveRoomJson())
            return enriched?.toString() ?: "null"
        }

        @JavascriptInterface
        fun visitSendPacket(packetJson: String?): Boolean {
            val raw = packetJson ?: return false
            if (!KuroVisitManager.isInRoom()) return false
            val bytes = raw.toByteArray(Charsets.UTF_8)
            if (bytes.isEmpty() || bytes.size > MAX_PLUGIN_PACKET_BYTES) return false
            val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return false
            val t = obj.optString("t", "")
            if (!t.startsWith("v_plugin_")) return false
            return KuroVisitManager.sendRelayJson(raw)
        }

        @JavascriptInterface
        fun visitSendBubble(optsJson: String?): Boolean {
            val rawRoom = KuroVisitManager.getActiveRoomJson() ?: return false
            val room = runCatching { JSONObject(rawRoom) }.getOrNull() ?: return false
            val opts = runCatching { JSONObject(optsJson ?: "{}") }.getOrNull() ?: return false
            val presetId = opts.optString("presetId", "").trim()
            if (presetId.isNotEmpty()) {
                val preset = KuroVisitManager.STRANGER_PRESETS.firstOrNull { it.first == presetId }
                    ?: return false
                KuroVisitManager.sendBubble(preset.third, preset.first)
                return true
            }
            val text = opts.optString("text", "").trim().replace(Regex("\\s+"), " ").take(32)
            if (text.isEmpty()) return false
            if (!room.optBoolean("freeChatUnlocked", false)) return false
            KuroVisitManager.sendBubble(text, null)
            return true
        }

        @JavascriptInterface
        fun visitFriendAction(action: String?): Boolean {
            if (!KuroVisitManager.isInRoom()) return false
            return when (action.orEmpty().trim().lowercase(Locale.ROOT)) {
                "request", "request-friend" -> {
                    KuroVisitManager.sendInRoomFriendRequest()
                    true
                }
                "accept", "accept-friend" -> {
                    KuroVisitManager.replyInRoomFriendRequest(true)
                    true
                }
                "decline", "decline-friend" -> {
                    KuroVisitManager.replyInRoomFriendRequest(false)
                    true
                }
                else -> false
            }
        }
    }
}
