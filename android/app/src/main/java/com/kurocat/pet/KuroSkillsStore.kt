package com.kurocat.pet

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.SystemClock
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.File
import java.io.FileOutputStream
import java.net.URI
import java.security.MessageDigest
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.temporal.ChronoUnit
import java.util.Locale
import java.util.TreeMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

data class SkillWindowSpec(
    val width: Double = 500.0,
    val height: Double = 790.0,
    val resizable: Boolean = true,
    val minWidth: Double = 420.0,
    val minHeight: Double = 580.0,
    val mode: String = "panel",
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("width", width)
        put("height", height)
        put("resizable", resizable)
        put("minWidth", minWidth)
        put("minHeight", minHeight)
        put("mode", mode)
    }

    companion object {
        fun fromJson(obj: JSONObject?): SkillWindowSpec {
            if (obj == null) return SkillWindowSpec()
            return SkillWindowSpec(
                width = obj.optDouble("width", 500.0).takeIf { it.isFinite() && it > 0.0 } ?: 500.0,
                height = obj.optDouble("height", 790.0).takeIf { it.isFinite() && it > 0.0 } ?: 790.0,
                resizable = obj.optBoolean("resizable", true),
                minWidth = obj.optDouble("minWidth", 420.0).takeIf { it.isFinite() && it > 0.0 } ?: 420.0,
                minHeight = obj.optDouble("minHeight", 580.0).takeIf { it.isFinite() && it > 0.0 } ?: 580.0,
                mode = obj.optString("mode", "panel").trim().ifEmpty { "panel" },
            )
        }
    }
}

data class InstalledSkillMeta(
    val id: String,
    val code: String,
    val version: String,
    val apiVersion: Int = 1,
    val minClientVersion: String = "5.2.3",
    val author: String = "",
    val official: Boolean = false,
    val enabled: Boolean = true,
    val permissions: List<String> = emptyList(),
    val name: Map<String, String> = emptyMap(),
    val tagline: Map<String, String> = emptyMap(),
    val sourceUrl: String = "",
    val iconSvg: String = "",
    val packSha256: String = "",
    val installedSource: String = "",
    val installedAt: Long = 0L,
    val window: SkillWindowSpec = SkillWindowSpec(),
) {
    val builtin: Boolean
        get() = installedSource == "builtin" || id == KuroSkillsStore.BUILTIN_CAT_PIANO_ID

    fun localizedName(locale: String): String =
        name[locale]?.takeIf { it.isNotBlank() }
            ?: name[locale.substringBefore('-')]?.takeIf { it.isNotBlank() }
            ?: name["zh-CN"]?.takeIf { it.isNotBlank() }
            ?: name["en-US"]?.takeIf { it.isNotBlank() }
            ?: name["en"]?.takeIf { it.isNotBlank() }
            ?: name.values.firstOrNull { it.isNotBlank() }
            ?: id

    fun localizedTagline(locale: String): String =
        tagline[locale]?.takeIf { it.isNotBlank() }
            ?: tagline[locale.substringBefore('-')]?.takeIf { it.isNotBlank() }
            ?: tagline["zh-CN"]?.takeIf { it.isNotBlank() }
            ?: tagline["en-US"]?.takeIf { it.isNotBlank() }
            ?: tagline["en"]?.takeIf { it.isNotBlank() }
            ?: tagline.values.firstOrNull { it.isNotBlank() }
            ?: ""

    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("code", code)
        put("version", version)
        put("apiVersion", apiVersion)
        put("minClientVersion", minClientVersion)
        put("author", author)
        put("official", official)
        put("enabled", enabled)
        put("permissions", JSONArray(permissions))
        put("name", JSONObject().apply { name.forEach { (k, v) -> put(k, v) } })
        put("tagline", JSONObject().apply { tagline.forEach { (k, v) -> put(k, v) } })
        put("sourceUrl", sourceUrl)
        put("iconSvg", iconSvg)
        put("packSha256", packSha256)
        put("installedSource", installedSource)
        put("installedAt", installedAt)
        put("window", window.toJson())
    }
}

data class SkillInstallResult(
    val ok: Boolean,
    val skill: InstalledSkillMeta? = null,
    val updated: Boolean = false,
    val mirrorUsed: String = "",
    val installed: List<InstalledSkillMeta> = emptyList(),
    val error: String? = null,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("ok", ok)
        if (skill != null) put("skill", skill.toJson()) else put("skill", JSONObject.NULL)
        put("updated", updated)
        put("mirrorUsed", mirrorUsed)
        put("installed", JSONArray().apply { installed.forEach { put(it.toJson()) } })
        if (error != null) put("error", error)
    }
}

data class SkillUpdateItem(
    val id: String,
    val code: String,
    val currentVersion: String,
    val latestVersion: String,
    val hasUpdate: Boolean = true,
    val compatible: Boolean = true,
    val minClientVersion: String = "5.2.3",
    val apiVersion: Int = 1,
    val incompatReason: String? = null,
    val changelog: Map<String, String> = emptyMap(),
    val packBytes: Int = 0,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("code", code)
        put("currentVersion", currentVersion)
        put("latestVersion", latestVersion)
        put("hasUpdate", hasUpdate)
        put("compatible", compatible)
        put("minClientVersion", minClientVersion)
        put("apiVersion", apiVersion)
        if (incompatReason != null) put("incompatReason", incompatReason) else put("incompatReason", JSONObject.NULL)
        put("changelog", JSONObject().apply { changelog.forEach { (k, v) -> put(k, v) } })
        put("packBytes", packBytes)
    }
}

data class SkillUpdateCheckResult(
    val ok: Boolean = true,
    val checkedAt: Long = 0L,
    val mirrorUsed: String = "none",
    val updates: List<SkillUpdateItem> = emptyList(),
    val availableCount: Int = updates.size,
    val compatibleCount: Int = updates.count { it.compatible },
    val error: String? = null,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("ok", ok)
        put("checkedAt", checkedAt)
        put("mirrorUsed", mirrorUsed)
        put("updates", JSONArray().apply { updates.forEach { put(it.toJson()) } })
        put("availableCount", availableCount)
        put("compatibleCount", compatibleCount)
        if (error != null) put("error", error)
    }
}

/**
 * Full offline-first Skill Engine store for KuroCat Android v5.2.7, 100% schema-compatible
 * with desktop `src-tauri/src/skills.rs` and `src-tauri/src/activity_stats.rs`.
 *
 * Storage layout under `File(ctx.filesDir, "kurocat_skills")`:
 * - `installed.json`
 * - `packs/<id>.kcskill.json`
 * - `storage/<id>.json`
 * - `reminders/<id>.json`
 * - `activity.json` (+ `.bak`)
 * - `workday.json`
 */
object KuroSkillsStore {
    const val SUPPORTED_SKILL_API_VERSION = 3
    const val APP_VERSION = "5.2.7"
    const val BUILTIN_CAT_PIANO_ID = "cat-piano"
    const val BUILTIN_CAT_PIANO_CODE = "KCS-CAT-PIANO"

    private const val ROOT_DIR_NAME = "kurocat_skills"
    private const val INSTALLED_FILE_NAME = "installed.json"
    private const val PACKS_DIR_NAME = "packs"
    private const val STORAGE_DIR_NAME = "storage"
    private const val REMINDERS_DIR_NAME = "reminders"
    private const val ACTIVITY_FILE_NAME = "activity.json"
    private const val WORKDAY_FILE_NAME = "workday.json"

    private const val MAX_SKILL_PACK_BYTES = 2 * 1024 * 1024
    private const val MAX_SKILL_STORAGE_BYTES = 512 * 1024
    private const val MAX_REMINDERS_PER_SKILL = 8
    private const val MAX_STORED_DAYS = 120
    private const val SKILL_UPDATE_CACHE_TTL_SECS = 30L * 60L
    private const val ACTIVITY_FLUSH_INTERVAL_MS = 30_000L
    private const val LIVE_WINDOW_MS = 60_000L
    private const val LIVE_BURST_WINDOW_MS = 10_000L
    private const val FOCUS_BREAK_IDLE_MS = 5L * 60_000L
    private const val MAX_LIVE_SAMPLES = 4096

    /**
     * Multi-source skill registry & package mirrors:
     * 1. Official kurocat.org CDN
     * 2. Tencent Cloud CNB mainland mirror (skills repo + desktop skills-mirror branch)
     * 3. GitHub raw fallback (`qianyiai/KuroCat-Skills`)
     */
    private val SKILL_MIRRORS: List<Pair<String, String>> = listOf(
        "kurocat.org" to "https://kurocat.org/skills-cdn",
        "cnb.cool" to "https://cnb.cool/kurocat/KuroCat-Skills/-/git/raw/main/dist",
        "cnb.cool-mirror" to "https://cnb.cool/kurocat/KuroCat/-/git/raw/skills-mirror/dist",
        "github" to "https://raw.githubusercontent.com/qianyiai/KuroCat-Skills/main/dist",
    )

    private val ALLOWED_PERMISSIONS: Set<String> = setOf(
        "activity.daily_stats",
        "pet.snapshot",
        "pet.meta",
        "pet.memory",
        "pet.react",
        "pet.stage",
        "pet.pose",
        "pet.overlay",
        "pet.events",
        "pet.rhythm",
        "visit.coop",
        "storage.local",
        "image.export",
        "pet.reminder",
        "system.status",
        "file.local",
    )

    private val ALLOWED_PET_REACTIONS: Set<String> = setOf(
        "happy", "cheer", "wave", "curious", "doze", "yawn", "stretch",
        "groom", "knead", "slow_blink", "chin_scratch", "tail_pat", "purr", "wake",
    )

    private val ALLOWED_PET_SFX: Set<String> = setOf(
        "chime", "notice", "alert", "sneeze", "meow", "purr", "land", "click",
    )

    private val BUILTIN_DEFAULT_SKILL_IDS: Set<String> = setOf(BUILTIN_CAT_PIANO_ID)

    private val skillsLock = Any()
    private val activityLock = Any()
    private val updateCacheLock = Any()
    private val initialized = AtomicBoolean(false)
    private val writeSeq = AtomicInteger(0)

    private val ioExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "kuro-skills-io").apply { isDaemon = true }
    }

    private val httpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(10, TimeUnit.SECONDS)
        .writeTimeout(5, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

    private var cachedUpdateCheck: SkillUpdateCheckResult? = null

    // ---- Activity Runtime State ----

    private data class DayRecord(
        val hourlyKeys: IntArray = IntArray(24),
        val hourlyClicks: IntArray = IntArray(24),
        var clockOutAt: String? = null,
        var autoReminded: Boolean = false,
        var activeMinutes: Int = 0,
        var lastActiveMinuteOfDay: Int = -1,
        var currentDayStreakMinutes: Int = 0,
        var longestStreakMinutes: Int = 0,
        var firstActiveTs: Long = 0L,
        var lastActiveTs: Long = 0L,
    ) {
        fun totalKeys(): Long {
            var sum = 0L
            for (v in hourlyKeys) sum += v.coerceAtLeast(0)
            return sum
        }

        fun totalClicks(): Long {
            var sum = 0L
            for (v in hourlyClicks) sum += v.coerceAtLeast(0)
            return sum
        }

        fun peakHour(): Int {
            var bestH = 0
            var bestV = 0
            for (h in 0 until 24) {
                if (hourlyKeys[h] > bestV) {
                    bestV = hourlyKeys[h]
                    bestH = h
                }
            }
            return bestH
        }
    }

    private data class WorkdayConfig(
        val enabled: Boolean = false,
        val clockOutTime: String = "18:00",
        val autoOpen: Boolean = false,
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("enabled", enabled)
            put("clockOutTime", clockOutTime)
            put("autoOpen", autoOpen)
        }
    }

    private data class RhythmSample(val monoMs: Long, val count: Int)

    private var activityLoaded = false
    private var firstMetDate: String = ""
    private val activityDays = TreeMap<String, DayRecord>()
    private var workdayConfig = WorkdayConfig()
    private var activityDirty = false
    private var lastActivityFlushMonoMs = 0L

    private val keySamples = ArrayDeque<RhythmSample>()
    private val clickSamples = ArrayDeque<RhythmSample>()
    private var sessionStartMonoMs: Long? = null
    private var lastInputMonoMs: Long? = null

    // ---- Registry Entry ----

    private data class RegistryEntry(
        val id: String,
        val code: String,
        val version: String,
        val apiVersion: Int,
        val minClientVersion: String,
        val author: String,
        val official: Boolean,
        val platforms: List<String>,
        val permissions: List<String>,
        val name: Map<String, String>,
        val tagline: Map<String, String>,
        val sourceUrl: String,
        val packFile: String,
        val packSha256: String,
        val packBytes: Int,
        val iconSvg: String,
        val window: SkillWindowSpec,
        val changelog: Map<String, String>,
    )

    // ---- Initialization ----

    fun init(ctx: Context) {
        val appCtx = ctx.applicationContext
        synchronized(activityLock) {
            ensureActivityLoadedLocked(appCtx)
        }
        synchronized(skillsLock) {
            val (skills, changed) = loadInstalledLocked(appCtx)
            if (changed) {
                saveInstalledLocked(appCtx, skills)
            }
        }
        KuroEventBus.activityRecorder = { count, kind ->
            recordActivity(appCtx, count, kind)
        }
        initialized.set(true)
    }

    // ---- Directories & Atomic File IO ----

    private fun rootDir(ctx: Context): File {
        val dir = File(ctx.applicationContext.filesDir, ROOT_DIR_NAME)
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    private fun installedFile(ctx: Context): File = File(rootDir(ctx), INSTALLED_FILE_NAME)

    private fun packFile(ctx: Context, skillId: String): File =
        File(File(rootDir(ctx), PACKS_DIR_NAME), "${sanitizeSkillId(skillId)}.kcskill.json")

    private fun storageFile(ctx: Context, skillId: String): File =
        File(File(rootDir(ctx), STORAGE_DIR_NAME), "${sanitizeSkillId(skillId)}.json")

    private fun reminderFile(ctx: Context, skillId: String): File =
        File(File(rootDir(ctx), REMINDERS_DIR_NAME), "${sanitizeSkillId(skillId)}.json")

    private fun activityFile(ctx: Context): File = File(rootDir(ctx), ACTIVITY_FILE_NAME)

    private fun workdayFile(ctx: Context): File = File(rootDir(ctx), WORKDAY_FILE_NAME)

    private fun atomicWriteBytes(target: File, bytes: ByteArray, keepBackup: Boolean = false): Boolean {
        val parent = target.parentFile
        if (parent != null && !parent.exists()) {
            parent.mkdirs()
        }
        if (keepBackup && target.isFile) {
            val prev = runCatching { target.readBytes() }.getOrNull()
            if (prev != null && prev.isNotEmpty() && !prev.contentEquals(bytes)) {
                val bak = File(parent, "${target.name}.bak")
                runCatching { atomicWriteRaw(bak, prev) }
            }
        }
        val ok = atomicWriteRaw(target, bytes)
        if (ok && keepBackup) {
            val bak = File(parent, "${target.name}.bak")
            if (!bak.isFile) {
                runCatching { atomicWriteRaw(bak, bytes) }
            }
        }
        return ok
    }

    private fun atomicWriteRaw(target: File, bytes: ByteArray): Boolean {
        val parent = target.parentFile
        if (parent != null && !parent.exists()) {
            parent.mkdirs()
        }
        val seq = writeSeq.incrementAndGet()
        val tmp = File(parent, "${target.name}.$seq.tmp")
        return try {
            FileOutputStream(tmp).use { fos ->
                fos.write(bytes)
                runCatching { fos.fd.sync() }
            }
            if (tmp.renameTo(target)) {
                true
            } else {
                if (target.exists()) target.delete()
                if (tmp.renameTo(target)) {
                    true
                } else {
                    FileOutputStream(target).use { fos ->
                        fos.write(bytes)
                        runCatching { fos.fd.sync() }
                    }
                    true
                }
            }
        } catch (_: Throwable) {
            false
        } finally {
            if (tmp.exists()) runCatching { tmp.delete() }
        }
    }

    // ---- Sanitization, Semver & SHA-256 ----

    fun sanitizeSkillId(raw: String): String {
        val sb = StringBuilder(minOf(raw.length, 64))
        for (ch in raw.trim()) {
            if (ch in 'a'..'z' || ch in 'A'..'Z' || ch in '0'..'9' || ch == '-' || ch == '_') {
                sb.append(ch.lowercaseChar())
                if (sb.length >= 64) break
            }
        }
        return sb.toString()
    }

    private fun sanitizeRuleId(raw: String): String {
        val sb = StringBuilder(minOf(raw.length, 48))
        for (ch in raw.trim()) {
            if (ch in 'a'..'z' || ch in 'A'..'Z' || ch in '0'..'9' || ch == '-' || ch == '_') {
                sb.append(ch.lowercaseChar())
                if (sb.length >= 48) break
            }
        }
        return sb.toString()
    }

    private fun clampCleanText(raw: String, maxChars: Int): String =
        raw.trim().replace(Regex("\\s+"), " ").take(maxChars)

    private fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        val sb = StringBuilder(digest.size * 2)
        for (b in digest) {
            sb.append(String.format(Locale.ROOT, "%02x", b))
        }
        return sb.toString()
    }

    private fun parseSemver(raw: String): Triple<Int, Int, Int> {
        val clean = raw.trim().removePrefix("v").removePrefix("V").substringBefore('-').substringBefore('+')
        val parts = clean.split('.')
        val maj = parts.getOrNull(0)?.toIntOrNull() ?: 0
        val min = parts.getOrNull(1)?.toIntOrNull() ?: 0
        val pat = parts.getOrNull(2)?.toIntOrNull() ?: 0
        return Triple(maj, min, pat)
    }

    private fun compareSemver(a: String, b: String): Int {
        val va = parseSemver(a)
        val vb = parseSemver(b)
        if (va.first != vb.first) return va.first.compareTo(vb.first)
        if (va.second != vb.second) return va.second.compareTo(vb.second)
        return va.third.compareTo(vb.third)
    }

    private fun nowUnixSecs(): Long = System.currentTimeMillis() / 1000L

    private fun currentAppVersion(ctx: Context): String = try {
        @Suppress("DEPRECATION")
        val vn = ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName
        if (!vn.isNullOrBlank()) vn.removePrefix("v").removePrefix("V") else APP_VERSION
    } catch (_: Throwable) {
        APP_VERSION
    }

    /**
     * Normalizes either a `KCS-...` skill code (plain, wrapped in brackets, or inside a skills URL)
     * OR a bare skill id (`daily-typing-report`).
     */
    private fun normalizeCodeOrId(raw: String): String? {
        val trimmed = raw.trim().trim { ch ->
            ch == '`' || ch == '"' || ch == '\'' || ch == '「' || ch == '」' || ch == '【' || ch == '】' || ch.isWhitespace()
        }
        if (trimmed.isEmpty()) return null

        val upperAll = trimmed.uppercase(Locale.ROOT)
        val kcsPos = upperAll.indexOf("KCS-")
        if (kcsPos >= 0) {
            val slice = upperAll.substring(kcsPos)
            val end = slice.indexOfFirst { c -> !(c in 'A'..'Z' || c in '0'..'9' || c == '-' || c == '_') }
                .let { if (it < 0) slice.length else it }
            val code = slice.substring(0, end)
            if (code.startsWith("KCS-") && code.length in 7..40) {
                return code
            }
            return null
        }

        // URL query fallback (?code=... or ?id=...)
        if (trimmed.startsWith("http://", ignoreCase = true) || trimmed.startsWith("https://", ignoreCase = true)) {
            val query = runCatching { URI(trimmed).rawQuery }.getOrNull().orEmpty()
            for (pair in query.split('&')) {
                val kv = pair.split('=', limit = 2)
                if (kv.size == 2 && (kv[0].equals("code", ignoreCase = true) || kv[0].equals("id", ignoreCase = true))) {
                    val v = kv[1].trim()
                    if (v.isNotEmpty()) {
                        return if (v.uppercase(Locale.ROOT).startsWith("KCS-")) {
                            v.uppercase(Locale.ROOT)
                        } else {
                            sanitizeSkillId(v).takeIf { it.length >= 2 }
                        }
                    }
                }
            }
            return null
        }

        val cleanId = sanitizeSkillId(trimmed)
        return if (cleanId.length in 2..64) cleanId else null
    }

    // ---- Built-in Cat Piano Skill (matches desktop skills.rs) ----

    private const val BUILTIN_CAT_PIANO_ICON_SVG =
        """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5" fill="rgba(245,206,128,0.18)"/><path d="M7.5 4v9.5M12 4v9.5M16.5 4v9.5"/><rect x="6.1" y="4" width="2.8" height="8.2" rx="0.7" fill="currentColor" stroke="none"/><rect x="10.6" y="4" width="2.8" height="8.2" rx="0.7" fill="currentColor" stroke="none"/><rect x="15.1" y="4" width="2.8" height="8.2" rx="0.7" fill="currentColor" stroke="none"/><path d="M9.7 13.5V20M14.3 13.5V20"/></svg>"""

    private const val BUILTIN_CAT_PIANO_HTML = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1.0" />
<title>KuroCat · 猫猫钢琴厅</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif;
    background: radial-gradient(circle at 20% 0%, #241b13 0%, #100e14 62%, #09090d 100%);
    color: #f6efe2; min-height: 100vh; padding: 18px;
  }
  .card { max-width: 440px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; }
  .head {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 14px 16px; border-radius: 16px;
    background: rgba(255, 240, 212, 0.06); border: 1px solid rgba(245, 206, 128, 0.28);
  }
  .pill {
    display: inline-block; font-size: 11px; font-weight: 700; color: #f5d388;
    background: rgba(245, 206, 128, 0.14); border: 1px solid rgba(245, 206, 128, 0.32);
    padding: 2px 9px; border-radius: 999px; margin-bottom: 6px;
  }
  h1 { font-size: 18px; font-weight: 800; letter-spacing: 0.4px; }
  .sub { font-size: 12px; color: rgba(246, 239, 226, 0.72); margin-top: 4px; line-height: 1.45; }
  .avatar {
    width: 66px; height: 66px; flex-shrink: 0; border-radius: 14px;
    background: rgba(12, 12, 18, 0.7); border: 1px solid rgba(245, 206, 128, 0.26);
    display: flex; align-items: center; justify-content: center; overflow: hidden; font-size: 28px;
  }
  .avatar img { width: 100%; height: 100%; object-fit: contain; }
  .box {
    padding: 13px 15px; border-radius: 14px;
    background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08);
    display: flex; flex-direction: column; gap: 9px;
  }
  .box h2 { font-size: 13px; color: #f5d388; font-weight: 800; letter-spacing: 0.5px; }
  .row { font-size: 12.5px; line-height: 1.55; color: rgba(246, 239, 226, 0.88); }
  .row b { color: #fff6e4; }
  .tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 2px; }
  .tag {
    font-size: 11px; padding: 3px 9px; border-radius: 999px;
    background: rgba(245, 206, 128, 0.12); color: #f8e3b0;
    border: 1px solid rgba(245, 206, 128, 0.22);
  }
  .foot { font-size: 11px; color: rgba(246, 239, 226, 0.52); text-align: center; padding-top: 4px; }
</style>
</head>
<body>
<main class="card">
  <header class="head">
    <div>
      <span class="pill">KCS-CAT-PIANO · 内置默认技能</span>
      <h1>猫猫钢琴厅</h1>
      <p class="sub">开启猫猫钢琴厅，在 3D 音乐厅三角钢琴舞台享受打字成曲、自动联弹、桌面音游与自由弹奏。</p>
    </div>
    <div class="avatar">
      <img id="cat-snap" alt="KuroCat" hidden />
      <span id="cat-fb">🎹</span>
    </div>
  </header>
  <section class="box">
    <h2>四种演奏玩法</h2>
    <div class="row"><b>⌨️ 打字成曲：</b>日常敲键盘打字，每次按键都会顺畅弹出下一个和弦与旋律。</div>
    <div class="row"><b>🎵 自动联弹：</b>小猫穿上燕尾服自动演奏整首曲目，与你四手联弹。</div>
    <div class="row"><b>🎮 桌面音游：</b>内置 2K 蓝金卷轴 / 4K / 6K 瀑布流节奏模式。</div>
    <div class="row"><b>🎹 自由弹奏：</b>点击琴键滑奏或即兴创作，支持 70+ 内置名曲与热曲。</div>
  </section>
  <section class="box">
    <h2>舞台特性</h2>
    <div class="tags">
      <span class="tag">Yamaha C5 采样</span>
      <span class="tag">70+ 曲库</span>
      <span class="tag">3 视角 + 4 礼服</span>
      <span class="tag">100% 离线隐私安全</span>
    </div>
  </section>
  <div class="foot">输密码自动静音保护隐私</div>
</main>
<script>
(async function () {
  try {
    if (!window.KuroSkill) return;
    await window.KuroSkill.ready();
    var snap = await window.KuroSkill.pet.captureSnapshot({ pose: 'current' });
    if (snap && snap.dataUrl) {
      var img = document.getElementById('cat-snap');
      var fb = document.getElementById('cat-fb');
      img.src = snap.dataUrl;
      img.hidden = false;
      if (fb) fb.style.display = 'none';
    }
  } catch (e) {}
})();
</script>
</body>
</html>"""

    private fun buildBuiltinCatPianoMeta(): InstalledSkillMeta = InstalledSkillMeta(
        id = BUILTIN_CAT_PIANO_ID,
        code = BUILTIN_CAT_PIANO_CODE,
        version = "1.0.0",
        apiVersion = 1,
        minClientVersion = "5.2.4",
        author = "谦一",
        official = true,
        enabled = true,
        permissions = listOf("pet.meta", "pet.snapshot", "storage.local"),
        name = mapOf(
            "zh-CN" to "猫猫钢琴厅",
            "zh-TW" to "貓貓鋼琴廳",
            "en-US" to "Cat Concert Piano",
            "ja-JP" to "ねこコンサートピアノ",
            "ko-KR" to "고양이 콘서트 피아노",
            "es-ES" to "Piano de Concierto",
            "pt-BR" to "Piano de Concerto",
            "ru-RU" to "Кото-Рояль",
            "de-DE" to "Katzen-Konzertflügel",
            "fr-FR" to "Piano de concert des chats",
            "it-IT" to "Pianoforte da concerto dei gatti",
            "ar-EG" to "بيانو حفلات القطط",
        ),
        tagline = mapOf(
            "zh-CN" to "3D 透明三角钢琴舞台：打字成曲、自动联弹、桌面音游、70+ 曲库与 MIDI 导入",
            "zh-TW" to "3D 透明三角鋼琴舞台：打字成曲、自動聯彈、桌面音遊、70+ 曲庫與 MIDI 匯入",
            "en-US" to "3D concert grand: type-to-play, auto duet, 2K/4K/6K rhythm game, 70+ pieces & MIDI import",
            "ja-JP" to "3D透過グランドピアノ：タイピング演奏・自動連弾・リズムゲーム・70曲以上",
            "ko-KR" to "3D 투명 그랜드 피아노: 타이핑 연주·자동 듀엣·리듬게임·70곡+",
            "es-ES" to "Piano de cola 3D: toca al escribir, dúo automático, juego rítmico y MIDI",
            "pt-BR" to "Piano de cauda 3D: toque digitando, dueto automático, ritmo e MIDI",
            "ru-RU" to "3D-рояль: музыка от печати, авто-дуэт, ритм-игра и импорт MIDI",
            "de-DE" to "3D-Konzertflügel: Tippen-als-Musik, Auto-Duett, Rhythmusspiel & MIDI",
            "fr-FR" to "Piano à queue 3D : joue en tapant, duo auto, jeu de rythme et MIDI",
            "it-IT" to "Pianoforte a coda 3D: suona digitando, duetto automatico, gioco ritmico e MIDI",
            "ar-EG" to "بيانو حفلات ثلاثي الأبعاد: اعزف بالكتابة، وعزف ثنائي تلقائي، ولعبة إيقاع",
        ),
        sourceUrl = "https://github.com/qianyiai/KuroCat",
        iconSvg = BUILTIN_CAT_PIANO_ICON_SVG,
        packSha256 = sha256Hex(BUILTIN_CAT_PIANO_HTML.toByteArray(Charsets.UTF_8)),
        installedSource = "builtin",
        installedAt = nowUnixSecs(),
        window = SkillWindowSpec(width = 460.0, height = 620.0, resizable = true, minWidth = 380.0, minHeight = 500.0, mode = "panel"),
    )

    private fun buildBuiltinCatPianoPackageJson(): String {
        val meta = buildBuiltinCatPianoMeta()
        return JSONObject().apply {
            put("schemaVersion", 1)
            put("id", meta.id)
            put("code", meta.code)
            put("version", meta.version)
            put("apiVersion", meta.apiVersion)
            put("minClientVersion", meta.minClientVersion)
            put("manifest", JSONObject().apply {
                put("id", meta.id)
                put("code", meta.code)
                put("name", JSONObject().apply { meta.name.forEach { (k, v) -> put(k, v) } })
                put("permissions", JSONArray(meta.permissions))
                put("sourceUrl", meta.sourceUrl)
                put("window", meta.window.toJson())
            })
            put("bundleHtml", BUILTIN_CAT_PIANO_HTML)
        }.toString()
    }

    // ---- Installed Index Persistence ----

    private fun parseStringMap(obj: JSONObject?): Map<String, String> {
        if (obj == null) return emptyMap()
        val out = LinkedHashMap<String, String>()
        val keys = obj.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val v = obj.optString(k, "").trim()
            if (v.isNotEmpty()) out[k] = v
        }
        return out
    }

    private fun parseLocalizedOrString(raw: Any?): Map<String, String> = when (raw) {
        is String -> {
            val t = raw.trim()
            if (t.isEmpty()) emptyMap() else mapOf("zh-CN" to t, "en-US" to t)
        }
        is JSONObject -> parseStringMap(raw)
        else -> emptyMap()
    }

    private fun parseStringList(arr: JSONArray?): List<String> {
        if (arr == null) return emptyList()
        val out = ArrayList<String>(arr.length())
        for (i in 0 until arr.length()) {
            val s = arr.optString(i, "").trim()
            if (s.isNotEmpty()) out.add(s)
        }
        return out
    }

    private fun parseInstalledMeta(obj: JSONObject): InstalledSkillMeta? {
        val id = sanitizeSkillId(obj.optString("id", ""))
        if (id.isEmpty()) return null
        return InstalledSkillMeta(
            id = id,
            code = obj.optString("code", "").trim().uppercase(Locale.ROOT),
            version = obj.optString("version", "1.0.0").trim().ifEmpty { "1.0.0" },
            apiVersion = obj.optInt("apiVersion", 1).coerceAtLeast(1),
            minClientVersion = obj.optString("minClientVersion", "5.2.3").trim().ifEmpty { "5.2.3" },
            author = obj.optString("author", "").trim(),
            official = obj.optBoolean("official", false),
            enabled = obj.optBoolean("enabled", true),
            permissions = parseStringList(obj.optJSONArray("permissions")),
            name = parseStringMap(obj.optJSONObject("name")),
            tagline = parseStringMap(obj.optJSONObject("tagline")),
            sourceUrl = obj.optString("sourceUrl", "").trim(),
            iconSvg = obj.optString("iconSvg", ""),
            packSha256 = obj.optString("packSha256", "").trim().lowercase(Locale.ROOT),
            installedSource = obj.optString("installedSource", "").trim(),
            installedAt = obj.optLong("installedAt", 0L),
            window = SkillWindowSpec.fromJson(obj.optJSONObject("window")),
        )
    }

    private fun loadInstalledLocked(ctx: Context): Pair<MutableList<InstalledSkillMeta>, Boolean> {
        val list = ArrayList<InstalledSkillMeta>()
        val f = installedFile(ctx)
        if (f.isFile) {
            runCatching {
                val root = JSONObject(f.readText(Charsets.UTF_8))
                val arr = root.optJSONArray("skills")
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        arr.optJSONObject(i)?.let { parseInstalledMeta(it)?.let(list::add) }
                    }
                }
            }
        }
        var changed = false
        val builtinIdx = list.indexOfFirst { it.id == BUILTIN_CAT_PIANO_ID }
        if (builtinIdx < 0) {
            list.add(0, buildBuiltinCatPianoMeta())
            changed = true
        } else if (!list[builtinIdx].enabled) {
            list[builtinIdx] = list[builtinIdx].copy(enabled = true)
            changed = true
        }
        return list to changed
    }

    private fun saveInstalledLocked(ctx: Context, skills: List<InstalledSkillMeta>) {
        val root = JSONObject().apply {
            put("schemaVersion", 1)
            put("skills", JSONArray().apply { skills.forEach { put(it.toJson()) } })
        }
        atomicWriteBytes(installedFile(ctx), root.toString(2).toByteArray(Charsets.UTF_8))
    }

    private fun isUpdatableSkill(meta: InstalledSkillMeta): Boolean =
        meta.installedSource != "builtin" && meta.id !in BUILTIN_DEFAULT_SKILL_IDS

    // ---- Public Skill Management API ----

    fun listInstalled(ctx: Context): List<InstalledSkillMeta> = synchronized(skillsLock) {
        val (list, changed) = loadInstalledLocked(ctx)
        if (changed) saveInstalledLocked(ctx, list)
        list.toList()
    }

    fun listInstalledJson(ctx: Context): String {
        val arr = JSONArray()
        for (item in listInstalled(ctx)) {
            arr.put(item.toJson())
        }
        return arr.toString()
    }

    fun getInstalled(ctx: Context, skillId: String): InstalledSkillMeta? {
        val clean = sanitizeSkillId(skillId)
        if (clean.isEmpty()) return null
        return listInstalled(ctx).firstOrNull { it.id == clean }
    }

    fun setEnabled(ctx: Context, skillId: String, enabled: Boolean): List<InstalledSkillMeta> {
        val clean = sanitizeSkillId(skillId)
        val result = synchronized(skillsLock) {
            val (list, _) = loadInstalledLocked(ctx)
            if (clean in BUILTIN_DEFAULT_SKILL_IDS && !enabled) {
                return@synchronized list.toList()
            }
            val idx = list.indexOfFirst { it.id == clean }
            if (idx >= 0) {
                list[idx] = list[idx].copy(enabled = enabled)
                saveInstalledLocked(ctx, list)
            }
            list.toList()
        }
        pruneCachedUpdates(result)
        KuroEventBus.postSkillsChanged()
        return result
    }

    fun uninstall(ctx: Context, skillId: String): List<InstalledSkillMeta> {
        val clean = sanitizeSkillId(skillId)
        val result = synchronized(skillsLock) {
            val (list, _) = loadInstalledLocked(ctx)
            if (clean.isEmpty() || clean in BUILTIN_DEFAULT_SKILL_IDS) {
                return@synchronized list.toList()
            }
            val removed = list.removeAll { it.id == clean }
            if (removed) {
                saveInstalledLocked(ctx, list)
                runCatching { packFile(ctx, clean).delete() }
                runCatching { storageFile(ctx, clean).delete() }
                runCatching { reminderFile(ctx, clean).delete() }
            }
            list.toList()
        }
        pruneCachedUpdates(result)
        KuroEventBus.postSkillsChanged()
        return result
    }

    fun loadPackageJson(ctx: Context, skillId: String): String? {
        val clean = sanitizeSkillId(skillId)
        if (clean.isEmpty()) return null
        return synchronized(skillsLock) {
            val (list, changed) = loadInstalledLocked(ctx)
            if (changed) saveInstalledLocked(ctx, list)
            val meta = list.firstOrNull { it.id == clean } ?: return@synchronized null
            if (clean == BUILTIN_CAT_PIANO_ID && meta.installedSource == "builtin") {
                return@synchronized buildBuiltinCatPianoPackageJson()
            }
            val file = packFile(ctx, clean)
            if (!file.isFile) return@synchronized null
            val bytes = runCatching { file.readBytes() }.getOrNull() ?: return@synchronized null
            if (bytes.size > MAX_SKILL_PACK_BYTES) return@synchronized null
            if (meta.packSha256.length == 64) {
                val actualSha = sha256Hex(bytes)
                if (!actualSha.equals(meta.packSha256, ignoreCase = true)) {
                    return@synchronized null
                }
            }
            String(bytes, Charsets.UTF_8)
        }
    }

    // ---- Registry Fetch, Verification & Install/Update ----

    private fun parseRegistryEntry(obj: JSONObject): RegistryEntry? {
        val id = sanitizeSkillId(obj.optString("id", ""))
        val code = obj.optString("code", "").trim().uppercase(Locale.ROOT)
        val version = obj.optString("version", "").trim()
        val packFile = obj.optString("packFile", "").trim()
        val packSha = obj.optString("packSha256", "").trim().lowercase(Locale.ROOT)
        if (id.isEmpty() || code.isEmpty() || version.isEmpty() || packFile.isEmpty()) return null
        return RegistryEntry(
            id = id,
            code = code,
            version = version,
            apiVersion = obj.optInt("apiVersion", 1).coerceAtLeast(1),
            minClientVersion = obj.optString("minClientVersion", "5.2.3").trim().ifEmpty { "5.2.3" },
            author = obj.optString("author", "").trim(),
            official = obj.optBoolean("official", false),
            platforms = parseStringList(obj.optJSONArray("platforms")),
            permissions = parseStringList(obj.optJSONArray("permissions")),
            name = parseStringMap(obj.optJSONObject("name")),
            tagline = parseStringMap(obj.optJSONObject("tagline")),
            sourceUrl = obj.optString("sourceUrl", "").trim(),
            packFile = packFile,
            packSha256 = packSha,
            packBytes = obj.optInt("packBytes", 0).coerceAtLeast(0),
            iconSvg = obj.optString("iconSvg", ""),
            window = SkillWindowSpec.fromJson(obj.optJSONObject("window")),
            changelog = parseLocalizedOrString(obj.opt("changelog")),
        )
    }

    private fun validateEntryCompatibility(entry: RegistryEntry, clientVersion: String): String? {
        if (entry.apiVersion > SUPPORTED_SKILL_API_VERSION) {
            return "该技能需要新版技能引擎（API v${entry.apiVersion}），请更新 KuroCat 至 v${entry.minClientVersion}+"
        }
        if (compareSemver(clientVersion, entry.minClientVersion) < 0) {
            return "该技能需要 KuroCat v${entry.minClientVersion} 及以上版本（当前 v$clientVersion）"
        }
        for (perm in entry.permissions) {
            if (perm !in ALLOWED_PERMISSIONS) {
                return "技能声明了不受支持的权限: $perm"
            }
        }
        val cleanPack = entry.packFile.trim()
        if (cleanPack.isEmpty() || cleanPack.contains("..") || cleanPack.startsWith("/") || cleanPack.contains("\\")) {
            return "技能包路径不合法"
        }
        val sha = entry.packSha256.trim().lowercase(Locale.ROOT)
        if (sha.length != 64 || !sha.all { it in '0'..'9' || it in 'a'..'f' }) {
            return "技能清单缺少有效的 SHA-256 校验值"
        }
        return null
    }

    private fun verifyAndParsePack(rawBytes: ByteArray, entry: RegistryEntry): String? {
        if (rawBytes.size > MAX_SKILL_PACK_BYTES) {
            return "技能包超过 2 MB 安全体积限制"
        }
        val actualSha = sha256Hex(rawBytes)
        val expectedSha = entry.packSha256.trim().lowercase(Locale.ROOT)
        if (actualSha != expectedSha) {
            return "技能包完整性校验失败（SHA-256 不匹配：期望 ${expectedSha.take(12)}…，实际 ${actualSha.take(12)}…）"
        }
        val pkg = try {
            JSONObject(String(rawBytes, Charsets.UTF_8))
        } catch (t: Throwable) {
            return "技能包 JSON 解析失败: ${t.message}"
        }
        if (pkg.optInt("schemaVersion", 0) != 1) {
            return "不支持的技能包格式版本"
        }
        val pkgId = sanitizeSkillId(pkg.optString("id", ""))
        val pkgCode = pkg.optString("code", "").trim()
        if (pkgId != entry.id || !pkgCode.equals(entry.code, ignoreCase = true)) {
            return "技能包内部 ID/技能码与清单不一致"
        }
        if (pkg.optString("bundleHtml", "").isBlank()) {
            return "技能包内容为空"
        }
        return null
    }

    private fun httpGetBytes(url: String): Pair<ByteArray?, String?> {
        return try {
            val req = Request.Builder()
                .url(url)
                .header("User-Agent", "KuroCat-Android/$APP_VERSION")
                .get()
                .build()
            httpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) {
                    return null to "HTTP ${resp.code}"
                }
                val bytes = resp.body?.bytes()
                if (bytes == null || bytes.isEmpty()) {
                    null to "empty body"
                } else {
                    bytes to null
                }
            }
        } catch (t: Throwable) {
            null to (t.message ?: t.javaClass.simpleName)
        }
    }

    private data class RegistryFetchOutcome(
        val entries: List<RegistryEntry>?,
        val winnerIdx: Int,
        val mirrorLabel: String,
        val error: String?,
    )

    private fun fetchRegistryWithFallback(): RegistryFetchOutcome {
        val errs = ArrayList<String>()
        for (idx in SKILL_MIRRORS.indices) {
            val (label, base) = SKILL_MIRRORS[idx]
            val url = "${base.trimEnd('/')}/registry.json"
            val (bytes, netErr) = httpGetBytes(url)
            if (bytes == null) {
                errs.add("$label: $netErr")
                continue
            }
            try {
                val root = JSONObject(String(bytes, Charsets.UTF_8).trimStart('\uFEFF'))
                if (root.optInt("schemaVersion", 0) != 1) {
                    errs.add("$label: 索引版本不兼容")
                    continue
                }
                val arr = root.optJSONArray("skills") ?: JSONArray()
                val entries = ArrayList<RegistryEntry>(arr.length())
                for (i in 0 until arr.length()) {
                    arr.optJSONObject(i)?.let { parseRegistryEntry(it)?.let(entries::add) }
                }
                return RegistryFetchOutcome(entries, idx, label, null)
            } catch (t: Throwable) {
                errs.add("$label: 索引解析失败(${t.message})")
            }
        }
        return RegistryFetchOutcome(
            entries = null,
            winnerIdx = 0,
            mirrorLabel = "",
            error = "无法连接技能仓库（已尝试官方与 CNB/GitHub 兜底：${errs.joinToString("；")}）",
        )
    }

    private fun fetchPackWithFallback(
        preferredIdx: Int,
        entry: RegistryEntry,
    ): Triple<ByteArray?, String, String?> {
        val order = ArrayList<Int>(SKILL_MIRRORS.size)
        if (preferredIdx in SKILL_MIRRORS.indices) order.add(preferredIdx)
        for (i in SKILL_MIRRORS.indices) {
            if (i !in order) order.add(i)
        }
        val errs = ArrayList<String>()
        for (idx in order) {
            val (label, base) = SKILL_MIRRORS[idx]
            val url = "${base.trimEnd('/')}/${entry.packFile.trimStart('/')}"
            val (bytes, netErr) = httpGetBytes(url)
            if (bytes == null) {
                errs.add("$label: $netErr")
                continue
            }
            val verifyErr = verifyAndParsePack(bytes, entry)
            if (verifyErr != null) {
                errs.add("$label: $verifyErr")
                continue
            }
            return Triple(bytes, label, null)
        }
        return Triple(
            null,
            "",
            "下载技能包失败（已尝试官方与 CNB/GitHub 兜底：${errs.joinToString("；")}）",
        )
    }

    private fun commitVerifiedPack(
        ctx: Context,
        entry: RegistryEntry,
        packBytes: ByteArray,
        mirrorUsed: String,
    ): Triple<InstalledSkillMeta, Boolean, List<InstalledSkillMeta>> {
        val cleanId = sanitizeSkillId(entry.id)
        return synchronized(skillsLock) {
            val written = atomicWriteBytes(packFile(ctx, cleanId), packBytes)
            if (!written) {
                throw IllegalStateException("写入技能包文件失败")
            }
            val (list, _) = loadInstalledLocked(ctx)
            val existingPos = list.indexOfFirst { it.id == cleanId }
            val prevEnabled = if (existingPos >= 0) list[existingPos].enabled else true
            val updated = existingPos >= 0

            val meta = InstalledSkillMeta(
                id = cleanId,
                code = entry.code.uppercase(Locale.ROOT),
                version = entry.version,
                apiVersion = entry.apiVersion,
                minClientVersion = entry.minClientVersion,
                author = entry.author,
                official = entry.official,
                enabled = prevEnabled,
                permissions = entry.permissions,
                name = entry.name,
                tagline = entry.tagline,
                sourceUrl = entry.sourceUrl,
                iconSvg = entry.iconSvg,
                packSha256 = entry.packSha256.lowercase(Locale.ROOT),
                installedSource = mirrorUsed,
                installedAt = nowUnixSecs(),
                window = entry.window,
            )
            if (existingPos >= 0) {
                list[existingPos] = meta
            } else {
                list.add(meta)
            }
            saveInstalledLocked(ctx, list)
            Triple(meta, updated, list.toList())
        }
    }

    private fun sendAdoptPingFireAndForget(skillId: String, skillCode: String) {
        ioExecutor.execute {
            runCatching {
                val payload = JSONObject().apply {
                    put("targetType", "skill")
                    put("targetId", skillId)
                    put("id", skillId)
                    put("shortCode", skillCode)
                }.toString()
                val req = Request.Builder()
                    .url("https://kurocat.org/api/v1/adopts")
                    .header("User-Agent", "KuroCat-Android/$APP_VERSION")
                    .post(payload.toRequestBody(JSON_MEDIA_TYPE))
                    .build()
                httpClient.newCall(req).execute().use { }
            }
        }
    }

    fun installByCode(ctx: Context, rawCode: String): SkillInstallResult {
        val appCtx = ctx.applicationContext
        val query = normalizeCodeOrId(rawCode)
            ?: return SkillInstallResult(
                ok = false,
                error = "无效的技能码或技能 ID，请粘贴以 KCS- 开头的技能码（例如 KCS-DAILY-STATS）",
            )

        // Built-in default skill (`KCS-CAT-PIANO` / `cat-piano`)
        if (query.equals(BUILTIN_CAT_PIANO_CODE, ignoreCase = true) || query == BUILTIN_CAT_PIANO_ID) {
            val (meta, updated, list) = synchronized(skillsLock) {
                val (skills, _) = loadInstalledLocked(appCtx)
                val pos = skills.indexOfFirst { it.id == BUILTIN_CAT_PIANO_ID }
                val m = buildBuiltinCatPianoMeta()
                if (pos >= 0) skills[pos] = m else skills.add(0, m)
                saveInstalledLocked(appCtx, skills)
                Triple(m, pos >= 0, skills.toList())
            }
            KuroEventBus.postSkillsChanged()
            return SkillInstallResult(
                ok = true,
                skill = meta,
                updated = updated,
                mirrorUsed = "builtin",
                installed = list,
            )
        }

        val reg = fetchRegistryWithFallback()
        val entries = reg.entries ?: return SkillInstallResult(ok = false, error = reg.error ?: "技能仓库拉取失败")
        val cleanQueryId = sanitizeSkillId(query)
        val entry = entries.firstOrNull {
            it.code.equals(query, ignoreCase = true) ||
                it.id.equals(query, ignoreCase = true) ||
                it.id == cleanQueryId
        } ?: return SkillInstallResult(
            ok = false,
            error = "未找到技能 $query，请确认已复制完整官方技能码或技能 ID",
        )

        val compatErr = validateEntryCompatibility(entry, currentAppVersion(appCtx))
        if (compatErr != null) {
            return SkillInstallResult(ok = false, error = compatErr)
        }

        val (packBytes, mirrorUsed, packErr) = fetchPackWithFallback(reg.winnerIdx, entry)
        if (packBytes == null) {
            return SkillInstallResult(ok = false, error = packErr ?: "下载技能包失败")
        }

        val (meta, updated, installed) = try {
            commitVerifiedPack(appCtx, entry, packBytes, mirrorUsed)
        } catch (t: Throwable) {
            return SkillInstallResult(ok = false, error = t.message ?: "保存技能包失败")
        }

        pruneCachedUpdates(installed)
        sendAdoptPingFireAndForget(meta.id, meta.code)
        KuroEventBus.postSkillsChanged()

        return SkillInstallResult(
            ok = true,
            skill = meta,
            updated = updated,
            mirrorUsed = mirrorUsed,
            installed = installed,
        )
    }

    private fun computeUpdates(
        installed: List<InstalledSkillMeta>,
        entries: List<RegistryEntry>,
        clientVer: String,
        checkedAt: Long,
        mirrorUsed: String,
    ): SkillUpdateCheckResult {
        val updates = ArrayList<SkillUpdateItem>()
        for (skill in installed) {
            if (!isUpdatableSkill(skill)) continue
            val entry = entries.firstOrNull {
                it.id == skill.id || it.code.equals(skill.code, ignoreCase = true)
            } ?: continue
            if (compareSemver(entry.version, skill.version) <= 0) continue
            val incompatReason = validateEntryCompatibility(entry, clientVer)
            updates.add(
                SkillUpdateItem(
                    id = skill.id,
                    code = entry.code.uppercase(Locale.ROOT),
                    currentVersion = skill.version,
                    latestVersion = entry.version,
                    hasUpdate = true,
                    compatible = incompatReason == null,
                    minClientVersion = entry.minClientVersion,
                    apiVersion = entry.apiVersion,
                    incompatReason = incompatReason,
                    changelog = entry.changelog,
                    packBytes = entry.packBytes,
                )
            )
        }
        return SkillUpdateCheckResult(
            ok = true,
            checkedAt = checkedAt,
            mirrorUsed = mirrorUsed,
            updates = updates,
            availableCount = updates.size,
            compatibleCount = updates.count { it.compatible },
        )
    }

    private fun pruneCachedUpdates(installed: List<InstalledSkillMeta>): SkillUpdateCheckResult? =
        synchronized(updateCacheLock) {
            val prev = cachedUpdateCheck ?: return@synchronized null
            val kept = prev.updates.filter { item ->
                installed.any { s ->
                    isUpdatableSkill(s) && s.id == item.id && compareSemver(item.latestVersion, s.version) > 0
                }
            }
            val next = prev.copy(
                updates = kept,
                availableCount = kept.size,
                compatibleCount = kept.count { it.compatible },
            )
            cachedUpdateCheck = next
            next
        }

    fun checkUpdates(ctx: Context, force: Boolean = false): SkillUpdateCheckResult {
        val appCtx = ctx.applicationContext
        val installed = listInstalled(appCtx)
        val now = nowUnixSecs()
        if (installed.none(::isUpdatableSkill)) {
            val empty = SkillUpdateCheckResult(ok = true, checkedAt = now, mirrorUsed = "none")
            synchronized(updateCacheLock) { cachedUpdateCheck = empty }
            return empty
        }
        if (!force) {
            val cached = pruneCachedUpdates(installed)
            if (cached != null &&
                cached.checkedAt > 0L &&
                (now - cached.checkedAt) < SKILL_UPDATE_CACHE_TTL_SECS &&
                cached.mirrorUsed != "none"
            ) {
                return cached
            }
        }
        val reg = fetchRegistryWithFallback()
        val entries = reg.entries ?: return SkillUpdateCheckResult(
            ok = false,
            checkedAt = now,
            mirrorUsed = "none",
            error = reg.error ?: "检查技能更新失败",
        )
        val result = computeUpdates(installed, entries, currentAppVersion(appCtx), now, reg.mirrorLabel)
        synchronized(updateCacheLock) { cachedUpdateCheck = result }
        return result
    }

    fun updateById(ctx: Context, skillId: String): SkillInstallResult {
        val appCtx = ctx.applicationContext
        val cleanId = sanitizeSkillId(skillId)
        if (cleanId.isEmpty() || cleanId in BUILTIN_DEFAULT_SKILL_IDS) {
            return SkillInstallResult(ok = false, error = "内置默认技能随主程序一起更新")
        }
        val current = getInstalled(appCtx, cleanId)
            ?: return SkillInstallResult(ok = false, error = "技能未安装")
        if (!isUpdatableSkill(current)) {
            return SkillInstallResult(ok = false, error = "内置默认技能随主程序一起更新")
        }

        val reg = fetchRegistryWithFallback()
        val entries = reg.entries ?: return SkillInstallResult(ok = false, error = reg.error ?: "无法连接技能仓库")
        val entry = entries.firstOrNull {
            it.id == current.id || it.code.equals(current.code, ignoreCase = true)
        } ?: return SkillInstallResult(ok = false, error = "技能仓库中未找到 ${current.code}")

        val compatErr = validateEntryCompatibility(entry, currentAppVersion(appCtx))
        if (compatErr != null) {
            return SkillInstallResult(ok = false, error = compatErr)
        }

        val (packBytes, mirrorUsed, packErr) = fetchPackWithFallback(reg.winnerIdx, entry)
        if (packBytes == null) {
            return SkillInstallResult(ok = false, error = packErr ?: "下载技能包失败")
        }

        val (meta, updated, installed) = try {
            commitVerifiedPack(appCtx, entry, packBytes, mirrorUsed)
        } catch (t: Throwable) {
            return SkillInstallResult(ok = false, error = t.message ?: "写入技能包失败")
        }

        val refreshed = computeUpdates(installed, entries, currentAppVersion(appCtx), nowUnixSecs(), reg.mirrorLabel)
        synchronized(updateCacheLock) { cachedUpdateCheck = refreshed }
        KuroEventBus.postSkillsChanged()

        return SkillInstallResult(
            ok = true,
            skill = meta,
            updated = updated,
            mirrorUsed = mirrorUsed,
            installed = installed,
        )
    }

    /**
     * Updates all compatible installed skills in one pass.
     * Returns `(updatedCount, failureMessages)`.
     */
    fun updateAll(ctx: Context): Pair<Int, List<String>> {
        val appCtx = ctx.applicationContext
        val installedBefore = listInstalled(appCtx)
        val reg = fetchRegistryWithFallback()
        val entries = reg.entries ?: return 0 to listOf(reg.error ?: "无法连接技能仓库")
        val clientVer = currentAppVersion(appCtx)
        val check = computeUpdates(installedBefore, entries, clientVer, nowUnixSecs(), reg.mirrorLabel)

        var updatedCount = 0
        val errors = ArrayList<String>()
        var latestInstalled = installedBefore

        for (item in check.updates.filter { it.compatible }) {
            val entry = entries.firstOrNull {
                it.id == item.id || it.code.equals(item.code, ignoreCase = true)
            } ?: continue
            val (packBytes, mirrorUsed, packErr) = fetchPackWithFallback(reg.winnerIdx, entry)
            if (packBytes == null) {
                errors.add("${item.code}: ${packErr ?: "下载失败"}")
                continue
            }
            try {
                val (_, _, nextInstalled) = commitVerifiedPack(appCtx, entry, packBytes, mirrorUsed)
                updatedCount++
                latestInstalled = nextInstalled
            } catch (t: Throwable) {
                errors.add("${item.code}: ${t.message ?: "保存失败"}")
            }
        }

        val remaining = computeUpdates(latestInstalled, entries, clientVer, nowUnixSecs(), reg.mirrorLabel)
        synchronized(updateCacheLock) { cachedUpdateCheck = remaining }
        if (updatedCount > 0) {
            KuroEventBus.postSkillsChanged()
        }
        return updatedCount to errors
    }

    // ---- Per-Skill Isolated Local Storage (`storage/<id>.json`) ----

    fun storageGet(ctx: Context, skillId: String, key: String): String {
        val cleanId = sanitizeSkillId(skillId)
        val cleanKey = key.trim()
        if (cleanId.isEmpty() || cleanKey.isEmpty() || cleanKey.length > 64) return "null"
        return synchronized(skillsLock) {
            val f = storageFile(ctx, cleanId)
            if (!f.isFile) return@synchronized "null"
            val obj = runCatching { JSONObject(f.readText(Charsets.UTF_8)) }.getOrNull()
                ?: return@synchronized "null"
            if (!obj.has(cleanKey) || obj.isNull(cleanKey)) return@synchronized "null"
            when (val v = obj.get(cleanKey)) {
                is String -> JSONObject.quote(v)
                is JSONObject, is JSONArray, is Number, is Boolean -> v.toString()
                else -> "null"
            }
        }
    }

    fun storageSet(ctx: Context, skillId: String, key: String, valueJson: String?): Boolean {
        val cleanId = sanitizeSkillId(skillId)
        val cleanKey = key.trim()
        if (cleanId.isEmpty() || cleanKey.isEmpty() || cleanKey.length > 64) return false
        return synchronized(skillsLock) {
            val f = storageFile(ctx, cleanId)
            val obj = if (f.isFile) {
                runCatching { JSONObject(f.readText(Charsets.UTF_8)) }.getOrElse { JSONObject() }
            } else {
                JSONObject()
            }
            val raw = valueJson?.trim()
            if (raw.isNullOrEmpty() || raw == "null" || raw == "undefined") {
                obj.remove(cleanKey)
            } else {
                val parsed = try {
                    JSONTokener(raw).nextValue()
                } catch (_: Throwable) {
                    return@synchronized false
                }
                if (parsed == null || parsed === JSONObject.NULL) {
                    obj.remove(cleanKey)
                } else {
                    obj.put(cleanKey, parsed)
                }
            }
            val bytes = obj.toString().toByteArray(Charsets.UTF_8)
            if (bytes.size > MAX_SKILL_STORAGE_BYTES) {
                return@synchronized false
            }
            atomicWriteBytes(f, bytes)
        }
    }

    fun storageListKeys(ctx: Context, skillId: String): String {
        val cleanId = sanitizeSkillId(skillId)
        if (cleanId.isEmpty()) return "[]"
        return synchronized(skillsLock) {
            val f = storageFile(ctx, cleanId)
            if (!f.isFile) return@synchronized "[]"
            val obj = runCatching { JSONObject(f.readText(Charsets.UTF_8)) }.getOrNull()
                ?: return@synchronized "[]"
            val keys = ArrayList<String>()
            val it = obj.keys()
            while (it.hasNext()) keys.add(it.next())
            keys.sort()
            JSONArray(keys).toString()
        }
    }

    // ---- Activity Stats & Workday Config (`activity.json` + `workday.json`) ----

    private fun normalizeHhmm(raw: String?): String? {
        val trimmed = raw?.trim() ?: return null
        val parts = trimmed.split(':')
        if (parts.size != 2) return null
        val h = parts[0].trim().toIntOrNull() ?: return null
        val m = parts[1].trim().toIntOrNull() ?: return null
        if (h !in 0..23 || m !in 0..59) return null
        return String.format(Locale.ROOT, "%02d:%02d", h, m)
    }

    private fun parseHhmmMinutes(hhmm: String?): Int? {
        val norm = normalizeHhmm(hhmm) ?: return null
        val parts = norm.split(':')
        return parts[0].toInt() * 60 + parts[1].toInt()
    }

    private fun isValidIsoDate(raw: String): Boolean {
        if (raw.length != 10 || raw[4] != '-' || raw[7] != '-') return false
        val y = raw.substring(0, 4).toIntOrNull() ?: return false
        val m = raw.substring(5, 7).toIntOrNull() ?: return false
        val d = raw.substring(8, 10).toIntOrNull() ?: return false
        return y in 2000..2100 && m in 1..12 && d in 1..31
    }

    private fun formatIsoDate(dt: LocalDateTime): String =
        String.format(Locale.ROOT, "%04d-%02d-%02d", dt.year, dt.monthValue, dt.dayOfMonth)

    private fun formatHhmm(dt: LocalDateTime): String =
        String.format(Locale.ROOT, "%02d:%02d", dt.hour, dt.minute)

    private fun ensureActivityLoadedLocked(ctx: Context) {
        if (activityLoaded) return
        activityLoaded = true
        val primary = activityFile(ctx)
        val bak = File(primary.parentFile, "${primary.name}.bak")
        val actObj = listOf(primary, bak).firstNotNullOfOrNull { f ->
            if (!f.isFile) null else runCatching { JSONObject(f.readText(Charsets.UTF_8)) }.getOrNull()
        }
        if (actObj != null) {
            firstMetDate = actObj.optString("firstMetDate", "").trim()
            actObj.optJSONObject("workday")?.let { wd ->
                workdayConfig = WorkdayConfig(
                    enabled = wd.optBoolean("enabled", false),
                    clockOutTime = normalizeHhmm(wd.optString("clockOutTime", "18:00")) ?: "18:00",
                    autoOpen = wd.optBoolean("autoOpen", false),
                )
            }
            val daysObj = actObj.optJSONObject("days")
            if (daysObj != null) {
                val keys = daysObj.keys()
                while (keys.hasNext()) {
                    val dateKey = keys.next()
                    if (!isValidIsoDate(dateKey)) continue
                    val recObj = daysObj.optJSONObject(dateKey) ?: continue
                    val hk = IntArray(24)
                    val hc = IntArray(24)
                    val hkArr = recObj.optJSONArray("hourlyKeys")
                    val hcArr = recObj.optJSONArray("hourlyClicks")
                    for (h in 0 until 24) {
                        hk[h] = (hkArr?.optInt(h, 0) ?: 0).coerceAtLeast(0)
                        hc[h] = (hcArr?.optInt(h, 0) ?: 0).coerceAtLeast(0)
                    }
                    val clockOut = if (recObj.has("clockOutAt") && !recObj.isNull("clockOutAt")) {
                        normalizeHhmm(recObj.optString("clockOutAt", ""))
                    } else null
                    activityDays[dateKey] = DayRecord(
                        hourlyKeys = hk,
                        hourlyClicks = hc,
                        clockOutAt = clockOut,
                        autoReminded = recObj.optBoolean("autoReminded", false),
                        activeMinutes = recObj.optInt("activeMinutes", 0).coerceAtLeast(0),
                        lastActiveMinuteOfDay = recObj.optInt("lastActiveMinuteOfDay", -1),
                        currentDayStreakMinutes = recObj.optInt("currentDayStreakMinutes", 0).coerceAtLeast(0),
                        longestStreakMinutes = recObj.optInt("longestStreakMinutes", 0).coerceAtLeast(0),
                        firstActiveTs = recObj.optLong("firstActiveTs", 0L).coerceAtLeast(0L),
                        lastActiveTs = recObj.optLong("lastActiveTs", 0L).coerceAtLeast(0L),
                    )
                }
            }
        }
        val wdFile = workdayFile(ctx)
        if (wdFile.isFile) {
            runCatching {
                val wd = JSONObject(wdFile.readText(Charsets.UTF_8))
                workdayConfig = WorkdayConfig(
                    enabled = wd.optBoolean("enabled", workdayConfig.enabled),
                    clockOutTime = normalizeHhmm(wd.optString("clockOutTime", workdayConfig.clockOutTime))
                        ?: workdayConfig.clockOutTime,
                    autoOpen = wd.optBoolean("autoOpen", workdayConfig.autoOpen),
                )
            }
        }
        if (firstMetDate.isEmpty() || !isValidIsoDate(firstMetDate)) {
            firstMetDate = activityDays.keys.firstOrNull() ?: formatIsoDate(LocalDateTime.now())
        }
        pruneOldDaysLocked()
    }

    private fun pruneOldDaysLocked() {
        while (activityDays.size > MAX_STORED_DAYS) {
            val oldest = activityDays.keys.firstOrNull() ?: break
            activityDays.remove(oldest)
        }
    }

    private fun serializeActivityDiskLocked(): ByteArray {
        val daysObj = JSONObject()
        for ((date, rec) in activityDays) {
            daysObj.put(date, JSONObject().apply {
                put("hourlyKeys", JSONArray().apply { rec.hourlyKeys.forEach { put(it) } })
                put("hourlyClicks", JSONArray().apply { rec.hourlyClicks.forEach { put(it) } })
                if (rec.clockOutAt != null) put("clockOutAt", rec.clockOutAt) else put("clockOutAt", JSONObject.NULL)
                put("autoReminded", rec.autoReminded)
                put("activeMinutes", rec.activeMinutes)
                put("lastActiveMinuteOfDay", rec.lastActiveMinuteOfDay)
                put("currentDayStreakMinutes", rec.currentDayStreakMinutes)
                put("longestStreakMinutes", rec.longestStreakMinutes)
                put("firstActiveTs", rec.firstActiveTs)
                put("lastActiveTs", rec.lastActiveTs)
            })
        }
        val root = JSONObject().apply {
            put("schemaVersion", 1)
            put("firstMetDate", firstMetDate)
            put("workday", workdayConfig.toJson())
            put("days", daysObj)
        }
        return root.toString().toByteArray(Charsets.UTF_8)
    }

    private fun flushActivityLocked(ctx: Context, async: Boolean) {
        val bytes = serializeActivityDiskLocked()
        val target = activityFile(ctx)
        activityDirty = false
        lastActivityFlushMonoMs = SystemClock.elapsedRealtime()
        if (async) {
            ioExecutor.execute {
                atomicWriteBytes(target, bytes, keepBackup = true)
            }
        } else {
            atomicWriteBytes(target, bytes, keepBackup = true)
        }
    }

    private fun pruneRhythmLocked(nowMonoMs: Long) {
        val cutoff = nowMonoMs - LIVE_WINDOW_MS
        while (keySamples.isNotEmpty() && keySamples.first().monoMs < cutoff) {
            keySamples.removeFirst()
        }
        while (clickSamples.isNotEmpty() && clickSamples.first().monoMs < cutoff) {
            clickSamples.removeFirst()
        }
        val last = lastInputMonoMs
        if (last != null && nowMonoMs - last >= FOCUS_BREAK_IDLE_MS) {
            sessionStartMonoMs = null
        }
    }

    private fun touchRhythmSessionLocked(nowMonoMs: Long) {
        val last = lastInputMonoMs
        if (last != null && nowMonoMs - last < FOCUS_BREAK_IDLE_MS) {
            if (sessionStartMonoMs == null) {
                sessionStartMonoMs = last
            }
        } else {
            sessionStartMonoMs = nowMonoMs
        }
        lastInputMonoMs = nowMonoMs
    }

    fun recordActivity(ctx: Context, count: Int, kind: String) {
        val appCtx = ctx.applicationContext
        val safeCount = count.coerceIn(1, 200)
        val nowWallMs = System.currentTimeMillis()
        val nowMonoMs = SystemClock.elapsedRealtime()
        val dt = LocalDateTime.now()
        val dateIso = formatIsoDate(dt)
        val hour = dt.hour.coerceIn(0, 23)
        val minuteOfDay = hour * 60 + dt.minute.coerceIn(0, 59)
        val isMouseOrTap = kind.equals("tap", ignoreCase = true) ||
            kind.equals("click", ignoreCase = true) ||
            kind.equals("mouse", ignoreCase = true)

        synchronized(activityLock) {
            ensureActivityLoadedLocked(appCtx)
            val rec = activityDays.getOrPut(dateIso) { DayRecord() }
            if (isMouseOrTap) {
                rec.hourlyClicks[hour] = (rec.hourlyClicks[hour].toLong() + safeCount).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
            } else {
                rec.hourlyKeys[hour] = (rec.hourlyKeys[hour].toLong() + safeCount).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
            }
            if (rec.firstActiveTs == 0L) rec.firstActiveTs = nowWallMs
            rec.lastActiveTs = nowWallMs
            if (rec.lastActiveMinuteOfDay != minuteOfDay) {
                rec.activeMinutes += 1
                val gap = if (rec.lastActiveMinuteOfDay >= 0) minuteOfDay - rec.lastActiveMinuteOfDay else Int.MAX_VALUE
                rec.currentDayStreakMinutes = if (gap in 1..5) {
                    rec.currentDayStreakMinutes + 1
                } else {
                    1
                }
                if (rec.currentDayStreakMinutes > rec.longestStreakMinutes) {
                    rec.longestStreakMinutes = rec.currentDayStreakMinutes
                }
                rec.lastActiveMinuteOfDay = minuteOfDay
            }

            pruneRhythmLocked(nowMonoMs)
            touchRhythmSessionLocked(nowMonoMs)
            val queue = if (isMouseOrTap) clickSamples else keySamples
            if (queue.size >= MAX_LIVE_SAMPLES) queue.removeFirst()
            queue.addLast(RhythmSample(nowMonoMs, safeCount))

            pruneOldDaysLocked()
            activityDirty = true
            if (nowMonoMs - lastActivityFlushMonoMs >= ACTIVITY_FLUSH_INTERVAL_MS) {
                flushActivityLocked(appCtx, async = true)
            }
        }
    }

    private fun buildDaySnapshotJsonLocked(date: String): JSONObject {
        val rec = activityDays[date] ?: DayRecord()
        val targetKeys = rec.totalKeys()
        val targetClicks = rec.totalClicks()

        val ranked = ArrayList<Pair<String, Long>>()
        for ((d, r) in activityDays) {
            if (d == date || r.totalKeys() > 0L || r.totalClicks() > 0L) {
                ranked.add(d to r.totalKeys())
            }
        }
        if (ranked.none { it.first == date }) {
            ranked.add(date to targetKeys)
        }
        ranked.sortWith(compareByDescending<Pair<String, Long>> { it.second }.thenByDescending { it.first })

        val totalDays = maxOf(1, ranked.size)
        val bestKeys = ranked.firstOrNull()?.second ?: targetKeys
        val rank = (ranked.indexOfFirst { it.first == date }.takeIf { it >= 0 } ?: 0) + 1
        val isNewRecord = targetKeys > 0L && rank == 1

        var streak = 0
        for ((d, r) in activityDays.descendingMap()) {
            if (d > date) continue
            if (r.totalKeys() > 0L || r.totalClicks() > 0L) {
                streak += 1
            } else {
                break
            }
        }

        return JSONObject().apply {
            // Exact desktop DailyActivitySnapshot fields (activity_stats.rs)
            put("date", date)
            put("totalKeys", targetKeys)
            put("totalClicks", targetClicks)
            put("hourlyKeys", JSONArray().apply { rec.hourlyKeys.forEach { put(it) } })
            put("hourlyClicks", JSONArray().apply { rec.hourlyClicks.forEach { put(it) } })
            put("peakHour", rec.peakHour())
            if (rec.clockOutAt != null) put("clockOutAt", rec.clockOutAt) else put("clockOutAt", JSONObject.NULL)
            put("personalRank", rank)
            put("personalRankTotalDays", totalDays)
            put("bestKeys", bestKeys)
            put("isNewRecord", isNewRecord)
            put("streakDays", streak)
            put("trackingEnabled", true)
            // Supplementary Android/extended fields
            put("keyCount", targetKeys)
            put("mouseCount", targetClicks)
            put("totalCount", targetKeys + targetClicks)
            put("activeMinutes", rec.activeMinutes)
            put("longestStreakMinutes", rec.longestStreakMinutes)
            put("firstActiveTs", rec.firstActiveTs)
            put("lastActiveTs", rec.lastActiveTs)
        }
    }

    fun getActivityDayJson(ctx: Context, date: String?): String {
        val appCtx = ctx.applicationContext
        val cleanDate = date?.trim()?.takeIf { it.isNotEmpty() && it != "null" && it != "undefined" && isValidIsoDate(it) }
            ?: formatIsoDate(LocalDateTime.now())
        return synchronized(activityLock) {
            ensureActivityLoadedLocked(appCtx)
            buildDaySnapshotJsonLocked(cleanDate).toString()
        }
    }

    fun getActivityHistoryJson(ctx: Context, limit: Int): String {
        val appCtx = ctx.applicationContext
        val cap = limit.coerceIn(1, MAX_STORED_DAYS)
        return synchronized(activityLock) {
            ensureActivityLoadedLocked(appCtx)
            val out = JSONArray()
            var count = 0
            for ((date, rec) in activityDays.descendingMap()) {
                val tk = rec.totalKeys()
                val tc = rec.totalClicks()
                if (tk == 0L && tc == 0L && rec.clockOutAt == null) continue
                out.put(JSONObject().apply {
                    put("date", date)
                    put("totalKeys", tk)
                    put("totalClicks", tc)
                    if (rec.clockOutAt != null) put("clockOutAt", rec.clockOutAt) else put("clockOutAt", JSONObject.NULL)
                    put("keyCount", tk)
                    put("mouseCount", tc)
                    put("totalCount", tk + tc)
                    put("activeMinutes", rec.activeMinutes)
                })
                count++
                if (count >= cap) break
            }
            out.toString()
        }
    }

    private data class LiveMetrics(
        val keysLast10s: Int,
        val keysLast60s: Int,
        val clicksLast60s: Int,
        val cpm: Int,
        val activeSessionSecs: Long,
        val idleSecs: Long,
        val todayKeys: Long,
        val todayClicks: Long,
    )

    private fun computeLiveMetricsLocked(ctx: Context): LiveMetrics {
        ensureActivityLoadedLocked(ctx)
        val nowMonoMs = SystemClock.elapsedRealtime()
        pruneRhythmLocked(nowMonoMs)
        val burstCutoff = nowMonoMs - LIVE_BURST_WINDOW_MS
        var keys10s = 0
        var keys60s = 0
        for (s in keySamples) {
            keys60s += s.count
            if (s.monoMs >= burstCutoff) keys10s += s.count
        }
        var clicks60s = 0
        for (s in clickSamples) clicks60s += s.count

        val cpm = if (keys10s >= 4) maxOf(keys60s, keys10s * 6) else keys60s
        val last = lastInputMonoMs
        val idleSecs = if (last != null) ((nowMonoMs - last) / 1000L).coerceAtLeast(0L) else 0L
        val start = sessionStartMonoMs
        val activeSessionSecs = if (start != null && last != null && (nowMonoMs - last) < FOCUS_BREAK_IDLE_MS) {
            ((nowMonoMs - start) / 1000L).coerceAtLeast(0L)
        } else {
            0L
        }
        val todayRec = activityDays[formatIsoDate(LocalDateTime.now())]
        return LiveMetrics(
            keysLast10s = keys10s,
            keysLast60s = keys60s,
            clicksLast60s = clicks60s,
            cpm = cpm,
            activeSessionSecs = activeSessionSecs,
            idleSecs = idleSecs,
            todayKeys = todayRec?.totalKeys() ?: 0L,
            todayClicks = todayRec?.totalClicks() ?: 0L,
        )
    }

    fun getActivityLiveStateJson(ctx: Context): String {
        val appCtx = ctx.applicationContext
        val m = synchronized(activityLock) { computeLiveMetricsLocked(appCtx) }
        return JSONObject().apply {
            // Exact desktop LiveActivityState fields (activity_stats.rs)
            put("keysLast10s", m.keysLast10s)
            put("keysLast60s", m.keysLast60s)
            put("clicksLast60s", m.clicksLast60s)
            put("cpm", m.cpm)
            put("activeSessionSecs", m.activeSessionSecs)
            put("idleSecs", m.idleSecs)
            put("todayKeys", m.todayKeys)
            put("todayClicks", m.todayClicks)
            put("trackingEnabled", true)
            // Supplementary fields
            put("typingRpm", m.cpm)
            put("continuousActiveMinutes", (m.activeSessionSecs / 60L).toInt())
        }.toString()
    }

    fun clockOut(ctx: Context): String {
        val appCtx = ctx.applicationContext
        val dt = LocalDateTime.now()
        val date = formatIsoDate(dt)
        val hhmm = formatHhmm(dt)
        return synchronized(activityLock) {
            ensureActivityLoadedLocked(appCtx)
            val rec = activityDays.getOrPut(date) { DayRecord() }
            rec.clockOutAt = hhmm
            rec.autoReminded = true
            pruneOldDaysLocked()
            flushActivityLocked(appCtx, async = false)
            buildDaySnapshotJsonLocked(date).toString()
        }
    }

    fun clearClockOut(ctx: Context): String {
        val appCtx = ctx.applicationContext
        val date = formatIsoDate(LocalDateTime.now())
        return synchronized(activityLock) {
            ensureActivityLoadedLocked(appCtx)
            activityDays[date]?.clockOutAt = null
            flushActivityLocked(appCtx, async = false)
            buildDaySnapshotJsonLocked(date).toString()
        }
    }

    fun getWorkdayConfigJson(ctx: Context): String {
        val appCtx = ctx.applicationContext
        return synchronized(activityLock) {
            ensureActivityLoadedLocked(appCtx)
            workdayConfig.toJson().toString()
        }
    }

    fun setWorkdayConfigJson(ctx: Context, configJson: String): String {
        val appCtx = ctx.applicationContext
        val parsed = runCatching { JSONObject(configJson) }.getOrNull()
        return synchronized(activityLock) {
            ensureActivityLoadedLocked(appCtx)
            if (parsed != null) {
                val cleanTime = normalizeHhmm(parsed.optString("clockOutTime", workdayConfig.clockOutTime))
                    ?: workdayConfig.clockOutTime
                val next = WorkdayConfig(
                    enabled = parsed.optBoolean("enabled", workdayConfig.enabled),
                    clockOutTime = cleanTime,
                    autoOpen = parsed.optBoolean("autoOpen", workdayConfig.autoOpen),
                )
                val now = LocalDateTime.now()
                val nowMins = now.hour * 60 + now.minute
                val targetMins = parseHhmmMinutes(next.clockOutTime)
                if (targetMins != null && nowMins < targetMins) {
                    activityDays[formatIsoDate(now)]?.autoReminded = false
                }
                workdayConfig = next
                atomicWriteBytes(workdayFile(appCtx), next.toJson().toString(2).toByteArray(Charsets.UTF_8))
                flushActivityLocked(appCtx, async = true)
            }
            workdayConfig.toJson().toString()
        }
    }

    // ---- Companion Memory Snapshot (for `pet.getMemory`) ----

    fun getCompanionMemoryJson(ctx: Context): String {
        val appCtx = ctx.applicationContext
        val dt = LocalDateTime.now()
        val today = formatIsoDate(dt)
        return synchronized(activityLock) {
            ensureActivityLoadedLocked(appCtx)
            val firstDate = firstMetDate.takeIf { isValidIsoDate(it) } ?: today
            val daysTogether = runCatching {
                (ChronoUnit.DAYS.between(LocalDate.parse(firstDate), LocalDate.parse(today)) + 1L).coerceAtLeast(1L).toInt()
            }.getOrElse { 1 }
            var activeDayCount = 0
            var bestDayKeys = 0L
            var bestDayDate: String? = null
            for ((d, r) in activityDays) {
                val tk = r.totalKeys()
                val tc = r.totalClicks()
                if (tk > 0L || tc > 0L) activeDayCount++
                if (tk > bestDayKeys) {
                    bestDayKeys = tk
                    bestDayDate = d
                }
            }
            val todayRec = activityDays[today]
            JSONObject().apply {
                put("firstMetDate", firstDate)
                put("activeDays", activeDayCount)
                put("daysTogether", daysTogether)
                put("hoursSinceLastActive", 0)
                put("hasBaseline", activeDayCount >= 3)
                put("baselineSampleDays", activeDayCount)
                put("todayDate", today)
                put("todayKeysSoFar", todayRec?.totalKeys() ?: 0L)
                put("todayClicksSoFar", todayRec?.totalClicks() ?: 0L)
                put("baselineKeysAtCurrentHour", 0)
                put("usualEndHour", JSONObject.NULL)
                put("bestDayKeys", bestDayKeys)
                if (bestDayDate != null) put("bestDayDate", bestDayDate) else put("bestDayDate", JSONObject.NULL)
                put("prevBestDayKeys", 0)
                put("stayedUpLastNight", false)
                put("lastLateNightHour", JSONObject.NULL)
                put("prevLateNightDate", JSONObject.NULL)
                put("isAnniversaryDay", JSONObject.NULL)
                put("anniversaryGreetedToday", false)
                put("preferredPetZone", JSONObject.NULL)
                put("chinAnticipateUnlocked", false)
                put("tailGuardUnlocked", false)
                put("favoriteTreatFlavor", KuroPrefs.getTreatFlavor(appCtx))
                put("catBond", JSONObject().apply {
                    put("chinScratches", 0)
                    put("headPats", 0)
                    put("noseBoops", 0)
                    put("tailPokes", 0)
                    put("scruffDrags", 0)
                    put("treatsByFlavor", JSONObject())
                    put("worryTossed", 0)
                    put("restAccepted", 0)
                })
                put("dailyBubblesUsed", 0)
                put("lastBubbleTs", 0)
                put("giftCount", 0)
                put("recentGifts", JSONArray())
                put("cooldowns", JSONObject())
            }.toString()
        }
    }

    // ---- System Status (`system.getStatus`) ----

    private fun readBatteryInfo(ctx: Context): Triple<Int, Boolean, Boolean> {
        var percent = 100
        var charging = false
        var onAcPower = false
        runCatching {
            val intent: Intent? = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            if (intent != null) {
                val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
                val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, 100)
                val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
                val plugged = intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0)
                if (level >= 0 && scale > 0) {
                    percent = ((level * 100) / scale).coerceIn(0, 100)
                }
                charging = status == BatteryManager.BATTERY_STATUS_CHARGING
                onAcPower = charging || status == BatteryManager.BATTERY_STATUS_FULL || plugged != 0
            } else {
                val bm = ctx.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
                val cap = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
                if (cap in 0..100) percent = cap
                charging = bm?.isCharging == true
                onAcPower = charging
            }
        }
        return Triple(percent, charging, onAcPower)
    }

    fun getSystemStatusJson(ctx: Context): String {
        val appCtx = ctx.applicationContext
        val dt = LocalDateTime.now()
        val live = synchronized(activityLock) { computeLiveMetricsLocked(appCtx) }
        val (pct, charging, onAcPower) = readBatteryInfo(appCtx)
        val locale = KuroI18n.resolveLocale(appCtx)
        val appVer = currentAppVersion(appCtx)
        val tabletActive = KuroPrefs.isTabletEnabled(appCtx)
        val gamepadActive = KuroPrefs.getGamepadMode(appCtx) == "on"

        return JSONObject().apply {
            // Exact desktop SkillSystemStatus fields (`skills.rs`)
            put("gameActive", false)
            put("heavyGpuActive", false)
            put("tabletActive", tabletActive)
            put("gamepadActive", gamepadActive)
            put("idleSecs", live.idleSecs)
            put("battery", JSONObject().apply {
                put("percent", pct)
                put("charging", charging)
                put("onAcPower", onAcPower)
            })
            put("localHour", dt.hour)
            put("localMinute", dt.minute)
            put("weekday", dt.dayOfWeek.value) // ISO: 1=Mon .. 7=Sun
            put("platform", "android")
            // Supplementary Android fields
            put("hasBattery", true)
            put("batteryPercent", pct)
            put("batteryCharging", charging)
            put("appVersion", appVer)
            put("locale", locale)
            put("idleSeconds", live.idleSecs)
            put("privacyMode", KuroEventBus.privacyActive.get())
        }.toString()
    }

    // ---- Host-Managed Background Reminders (`reminders/<id>.json`) ----

    private fun isInQuietHours(nowMins: Int, start: String?, end: String?): Boolean {
        val s = parseHhmmMinutes(start) ?: return false
        val e = parseHhmmMinutes(end) ?: return false
        if (s == e) return false
        return if (s < e) {
            nowMins in s until e
        } else {
            nowMins >= s || nowMins < e
        }
    }

    private fun loadSkillRemindersLocked(ctx: Context, cleanSkillId: String): MutableList<JSONObject> {
        val f = reminderFile(ctx, cleanSkillId)
        val out = ArrayList<JSONObject>()
        if (!f.isFile) return out
        runCatching {
            val raw = f.readText(Charsets.UTF_8).trim()
            if (raw.startsWith("[")) {
                val arr = JSONArray(raw)
                for (i in 0 until arr.length()) arr.optJSONObject(i)?.let(out::add)
            } else {
                val obj = JSONObject(raw)
                val arr = obj.optJSONArray("rules")
                if (arr != null) {
                    for (i in 0 until arr.length()) arr.optJSONObject(i)?.let(out::add)
                }
            }
        }
        return out
    }

    private fun saveSkillRemindersLocked(ctx: Context, cleanSkillId: String, rules: List<JSONObject>) {
        val f = reminderFile(ctx, cleanSkillId)
        if (rules.isEmpty()) {
            runCatching { f.delete() }
            return
        }
        val root = JSONObject().apply {
            put("schemaVersion", 1)
            put("rules", JSONArray().apply { rules.forEach { put(it) } })
        }
        atomicWriteBytes(f, root.toString(2).toByteArray(Charsets.UTF_8))
    }

    fun reminderUpsert(ctx: Context, skillId: String, ruleJson: String): String {
        val appCtx = ctx.applicationContext
        val cleanSkill = sanitizeSkillId(skillId)
        val input = runCatching { JSONObject(ruleJson) }.getOrNull()
            ?: return JSONObject().put("error", "提醒规则 JSON 无效").toString()
        val cleanId = sanitizeRuleId(input.optString("id", ""))
        if (cleanSkill.isEmpty() || cleanId.isEmpty()) {
            return JSONObject().put("error", "无效的提醒 ID").toString()
        }
        val kind = input.optString("kind", "").trim().lowercase(Locale.ROOT)
        if (kind !in setOf("interval", "daily", "focus_streak", "idle")) {
            return JSONObject().put("error", "不支持的提醒类型（仅支持 interval / daily / focus_streak / idle）").toString()
        }
        val title = clampCleanText(input.optString("title", ""), 72)
        if (title.isEmpty()) {
            return JSONObject().put("error", "提醒标题不能为空").toString()
        }

        val intervalMinutes: Int? = if (kind == "interval") {
            val mins = input.optInt("intervalMinutes", 0)
            if (mins !in 1..1440) {
                return JSONObject().put("error", "间隔提醒需在 1–1440 分钟之间").toString()
            }
            mins
        } else null

        val time: String? = if (kind == "daily") {
            normalizeHhmm(input.optString("time", ""))
                ?: return JSONObject().put("error", "每日定时提醒需提供 HH:MM 格式时间").toString()
        } else null

        val weekdays = ArrayList<Int>()
        input.optJSONArray("weekdays")?.let { arr ->
            for (i in 0 until arr.length()) {
                val d = arr.optInt(i, 0)
                if (d in 1..7 && d !in weekdays) weekdays.add(d)
            }
            weekdays.sort()
        }

        val thresholdMinutes: Int? = when (kind) {
            "focus_streak" -> {
                val mins = input.optInt("thresholdMinutes", 0)
                if (mins !in 5..480) {
                    return JSONObject().put("error", "连续专注提醒需在 5–480 分钟之间").toString()
                }
                mins
            }
            "idle" -> {
                val mins = input.optInt("thresholdMinutes", 0)
                if (mins !in 2..240) {
                    return JSONObject().put("error", "空闲发呆提醒需在 2–240 分钟之间").toString()
                }
                mins
            }
            else -> null
        }

        val qs = normalizeHhmm(if (input.isNull("quietStart")) null else input.optString("quietStart", ""))
        val qe = normalizeHhmm(if (input.isNull("quietEnd")) null else input.optString("quietEnd", ""))
        val (quietStart, quietEnd) = if (qs != null && qe != null) qs to qe else null to null

        val sub = if (input.isNull("sub")) null else clampCleanText(input.optString("sub", ""), 84).takeIf { it.isNotEmpty() }
        val icon = input.optString("icon", "").trim().take(6).ifEmpty { "✨" }
        val accent = input.optString("accent", "violet").trim().let {
            if (it in setOf("violet", "sky", "amber", "lime", "rose")) it else "violet"
        }
        val actionLabel = if (input.isNull("actionLabel")) null else clampCleanText(input.optString("actionLabel", ""), 18).takeIf { it.isNotEmpty() }
        val ttlMs = input.optInt("ttlMs", 14_000).coerceIn(2_500, 60_000)
        val reaction = if (input.isNull("reaction")) null else input.optString("reaction", "").trim().lowercase(Locale.ROOT).takeIf { it in ALLOWED_PET_REACTIONS }
        val sfx = if (input.isNull("sfx")) null else input.optString("sfx", "").trim().lowercase(Locale.ROOT).takeIf { it in ALLOWED_PET_SFX }
        val enabled = input.optBoolean("enabled", true)

        return synchronized(skillsLock) {
            val rules = loadSkillRemindersLocked(appCtx, cleanSkill)
            val now = nowUnixSecs()
            val existingIdx = rules.indexOfFirst { it.optString("id") == cleanId }
            if (existingIdx < 0 && rules.size >= MAX_REMINDERS_PER_SKILL) {
                return@synchronized JSONObject().put("error", "每个技能最多注册 $MAX_REMINDERS_PER_SKILL 条后台提醒").toString()
            }

            val prev = if (existingIdx >= 0) rules[existingIdx] else null
            val prevInterval = if (prev != null && prev.has("intervalMinutes") && !prev.isNull("intervalMinutes")) prev.optInt("intervalMinutes") else null
            val prevTime = if (prev != null && prev.has("time") && !prev.isNull("time")) prev.optString("time") else null
            val prevThreshold = if (prev != null && prev.has("thresholdMinutes") && !prev.isNull("thresholdMinutes")) prev.optInt("thresholdMinutes") else null
            val scheduleChanged = prev == null ||
                prev.optString("kind") != kind ||
                prevInterval != intervalMinutes ||
                prevTime != time ||
                prevThreshold != thresholdMinutes

            val savedRule = JSONObject().apply {
                put("skillId", cleanSkill)
                put("id", cleanId)
                put("kind", kind)
                put("enabled", enabled)
                if (intervalMinutes != null) put("intervalMinutes", intervalMinutes)
                if (time != null) put("time", time)
                if (weekdays.isNotEmpty()) put("weekdays", JSONArray(weekdays))
                if (thresholdMinutes != null) put("thresholdMinutes", thresholdMinutes)
                if (quietStart != null) put("quietStart", quietStart)
                if (quietEnd != null) put("quietEnd", quietEnd)
                put("title", title)
                if (sub != null) put("sub", sub)
                put("icon", icon)
                put("accent", accent)
                if (actionLabel != null) put("actionLabel", actionLabel)
                put("ttlMs", ttlMs)
                if (reaction != null) put("reaction", reaction)
                if (sfx != null) put("sfx", sfx)
                put("createdAt", prev?.optLong("createdAt", now) ?: now)
                put("lastFiredAt", if (scheduleChanged) now else (prev?.optLong("lastFiredAt", now) ?: now))
                if (!scheduleChanged && prev != null && prev.has("lastFiredDate") && !prev.isNull("lastFiredDate")) {
                    put("lastFiredDate", prev.optString("lastFiredDate"))
                } else {
                    put("lastFiredDate", JSONObject.NULL)
                }
                put("armed", if (scheduleChanged) true else (prev?.optBoolean("armed", true) ?: true))
            }

            if (existingIdx >= 0) {
                rules[existingIdx] = savedRule
            } else {
                rules.add(savedRule)
            }
            saveSkillRemindersLocked(appCtx, cleanSkill, rules)
            savedRule.toString()
        }
    }

    fun reminderList(ctx: Context, skillId: String): String {
        val cleanSkill = sanitizeSkillId(skillId)
        if (cleanSkill.isEmpty()) return "[]"
        return synchronized(skillsLock) {
            val rules = loadSkillRemindersLocked(ctx.applicationContext, cleanSkill)
            JSONArray().apply { rules.forEach { put(it) } }.toString()
        }
    }

    fun reminderRemove(ctx: Context, skillId: String, ruleId: String): Boolean {
        val cleanSkill = sanitizeSkillId(skillId)
        val cleanRule = sanitizeRuleId(ruleId)
        if (cleanSkill.isEmpty() || cleanRule.isEmpty()) return false
        return synchronized(skillsLock) {
            val rules = loadSkillRemindersLocked(ctx.applicationContext, cleanSkill)
            val removed = rules.removeAll { it.optString("id") == cleanRule }
            if (removed) {
                saveSkillRemindersLocked(ctx.applicationContext, cleanSkill, rules)
            }
            removed
        }
    }

    fun reminderClear(ctx: Context, skillId: String): Boolean {
        val cleanSkill = sanitizeSkillId(skillId)
        if (cleanSkill.isEmpty()) return false
        return synchronized(skillsLock) {
            saveSkillRemindersLocked(ctx.applicationContext, cleanSkill, emptyList())
            true
        }
    }

    fun pollDueReminders(ctx: Context): List<JSONObject> {
        val appCtx = ctx.applicationContext
        val live = synchronized(activityLock) { computeLiveMetricsLocked(appCtx) }
        val dt = LocalDateTime.now()
        val nowMins = dt.hour * 60 + dt.minute
        val today = formatIsoDate(dt)
        val isoWeekday = dt.dayOfWeek.value
        val nowSecs = nowUnixSecs()

        return synchronized(skillsLock) {
            val (installed, _) = loadInstalledLocked(appCtx)
            val enabledReminderSkills = installed
                .filter { it.enabled && "pet.reminder" in it.permissions }
                .map { it.id }
            if (enabledReminderSkills.isEmpty()) return@synchronized emptyList()

            val dueList = ArrayList<JSONObject>()
            for (skillId in enabledReminderSkills) {
                val rules = loadSkillRemindersLocked(appCtx, skillId)
                if (rules.isEmpty()) continue
                var dirty = false
                for (rule in rules) {
                    if (!rule.optBoolean("enabled", true)) continue
                    val qStart = if (rule.isNull("quietStart")) null else rule.optString("quietStart", "").takeIf { it.isNotEmpty() }
                    val qEnd = if (rule.isNull("quietEnd")) null else rule.optString("quietEnd", "").takeIf { it.isNotEmpty() }
                    val inQuiet = isInQuietHours(nowMins, qStart, qEnd)
                    val kind = rule.optString("kind", "")
                    var fired = false

                    when (kind) {
                        "interval" -> {
                            if (!inQuiet) {
                                val intervalSecs = rule.optInt("intervalMinutes", 60).coerceAtLeast(1) * 60L
                                val lastFired = rule.optLong("lastFiredAt", 0L)
                                val anchor = if (lastFired > 0L) lastFired else rule.optLong("createdAt", nowSecs)
                                if (nowSecs - anchor >= intervalSecs) {
                                    rule.put("lastFiredAt", nowSecs)
                                    dirty = true
                                    fired = true
                                }
                            }
                        }
                        "daily" -> {
                            if (!inQuiet) {
                                val wdArr = rule.optJSONArray("weekdays")
                                var dayAllowed = true
                                if (wdArr != null && wdArr.length() > 0) {
                                    dayAllowed = false
                                    for (i in 0 until wdArr.length()) {
                                        if (wdArr.optInt(i, 0) == isoWeekday) {
                                            dayAllowed = true
                                            break
                                        }
                                    }
                                }
                                val targetMins = parseHhmmMinutes(if (rule.isNull("time")) null else rule.optString("time", ""))
                                val lastDate = if (rule.isNull("lastFiredDate")) null else rule.optString("lastFiredDate", "")
                                if (dayAllowed && targetMins != null && lastDate != today) {
                                    if (nowMins in targetMins..(targetMins + 15)) {
                                        rule.put("lastFiredDate", today)
                                        rule.put("lastFiredAt", nowSecs)
                                        dirty = true
                                        fired = true
                                    }
                                }
                            }
                        }
                        "focus_streak" -> {
                            val thresholdSecs = rule.optInt("thresholdMinutes", 45).coerceAtLeast(5) * 60L
                            val armed = rule.optBoolean("armed", true)
                            if (live.activeSessionSecs < 60L) {
                                if (!armed) {
                                    rule.put("armed", true)
                                    dirty = true
                                }
                            } else if (!inQuiet && armed && live.activeSessionSecs >= thresholdSecs) {
                                rule.put("armed", false)
                                rule.put("lastFiredAt", nowSecs)
                                dirty = true
                                fired = true
                            }
                        }
                        "idle" -> {
                            val thresholdSecs = rule.optInt("thresholdMinutes", 10).coerceAtLeast(2) * 60L
                            val armed = rule.optBoolean("armed", true)
                            if (live.idleSecs < 30L) {
                                if (!armed) {
                                    rule.put("armed", true)
                                    dirty = true
                                }
                            } else if (!inQuiet && armed && live.idleSecs >= thresholdSecs) {
                                rule.put("armed", false)
                                rule.put("lastFiredAt", nowSecs)
                                dirty = true
                                fired = true
                            }
                        }
                    }

                    if (fired) {
                        dueList.add(JSONObject().apply {
                            put("skillId", skillId)
                            put("id", rule.optString("id", ""))
                            put("kind", kind)
                            put("title", rule.optString("title", ""))
                            put("sub", if (rule.isNull("sub")) "" else rule.optString("sub", ""))
                            put("icon", rule.optString("icon", "✨"))
                            put("accent", rule.optString("accent", "violet"))
                            put("actionLabel", if (rule.isNull("actionLabel")) "" else rule.optString("actionLabel", ""))
                            put("ttlMs", rule.optInt("ttlMs", 14_000))
                            if (rule.has("reaction") && !rule.isNull("reaction")) {
                                put("reaction", rule.optString("reaction"))
                            }
                            if (rule.has("sfx") && !rule.isNull("sfx")) {
                                put("sfx", rule.optString("sfx"))
                            }
                        })
                    }
                }
                if (dirty) {
                    saveSkillRemindersLocked(appCtx, skillId, rules)
                }
            }
            dueList
        }
    }
}
