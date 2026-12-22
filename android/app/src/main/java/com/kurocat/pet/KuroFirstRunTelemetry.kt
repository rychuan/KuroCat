package com.kurocat.pet

import android.content.Context
import android.content.pm.PackageInfo
import android.os.Build
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs

/**
 * Privacy-preserving, one-shot first-run activation ping for genuine fresh Android installs.
 *
 * Mirrors desktop `updater.rs` (`?first=1` + `X-KuroCat-First-Run: 1` + anonymous `X-KuroCat-Uid`):
 * - Must be called in `MainActivity.onCreate()` BEFORE `KuroSkillsStore.init` / `KuroVisitManager.init`
 *   so we can inspect whether `kurocat_prefs` was previously empty.
 * - Existing Android users upgrading from an older APK are excluded via three independent checks:
 *   (1) existing keys in `kurocat_prefs`, (2) existing app data folders under `filesDir`,
 *   (3) `PackageInfo.lastUpdateTime > firstInstallTime + 60_000`.
 * - Fires at most once on a genuine fresh install (retried on next launch if offline/captive portal),
 *   then permanently marks itself done with zero ongoing polling or device identifiers.
 */
object KuroFirstRunTelemetry {
    private const val TELEMETRY_PREFS = "kurocat_first_run_v1"
    private const val LEGACY_PREFS = "kurocat_prefs"
    private const val KEY_STATE = "state"
    private const val STATE_PENDING = "pending"
    private const val STATE_DONE = "done"

    private const val OFFICIAL_LATEST_FIRST_URL = "https://kurocat.org/releases/latest.json?first=1"
    private const val INITIAL_DELAY_MS = 2_500L
    private const val UPGRADE_WINDOW_MS = 60_000L

    private val EXISTING_DATA_DIRS = arrayOf(
        "kurocat_progress",
        "kurocat_wardrobe",
        "kurocat_skills",
        "kurocat_aquarium",
    )

    private val inFlight = AtomicBoolean(false)

    private val httpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(4, TimeUnit.SECONDS)
            .readTimeout(6, TimeUnit.SECONDS)
            .callTimeout(8, TimeUnit.SECONDS)
            .retryOnConnectionFailure(false)
            .build()
    }

    fun initAndMaybeReport(ctx: Context) {
        val appCtx = ctx.applicationContext
        val telSp = appCtx.getSharedPreferences(TELEMETRY_PREFS, Context.MODE_PRIVATE)
        val curState = telSp.getString(KEY_STATE, null)
        if (curState == STATE_DONE) return

        val stateToRun = if (curState == STATE_PENDING) {
            STATE_PENDING
        } else {
            val isFresh = detectFreshInstall(appCtx)
            val next = if (isFresh) STATE_PENDING else STATE_DONE
            telSp.edit().putString(KEY_STATE, next).apply()
            next
        }

        if (stateToRun != STATE_PENDING) return
        if (!inFlight.compareAndSet(false, true)) return

        Thread({
            try {
                Thread.sleep(INITIAL_DELAY_MS)
                val ver = resolveAppVersion(appCtx)
                val uid = runCatching { KuroPrefs.getOrCreateVisitUid(appCtx) }.getOrNull().orEmpty().trim()
                val reqBuilder = Request.Builder()
                    .url(OFFICIAL_LATEST_FIRST_URL)
                    .header("User-Agent", "KuroCat-Android/$ver")
                    .header("Accept", "application/json")
                    .header("Cache-Control", "no-cache")
                    .header("X-KuroCat-First-Run", "1")
                if (uid.isNotEmpty()) {
                    reqBuilder.header("X-KuroCat-Uid", uid)
                }
                httpClient.newCall(reqBuilder.build()).execute().use { resp ->
                    if (resp.isSuccessful) {
                        val body = resp.body?.string().orEmpty()
                        val validJson = runCatching {
                            JSONObject(body).optString("tag_name", "").isNotBlank()
                        }.getOrDefault(false)
                        if (validJson) {
                            telSp.edit().putString(KEY_STATE, STATE_DONE).apply()
                        }
                    }
                }
            } catch (_: Throwable) {
                // Keep STATE_PENDING so the next online launch retries once.
            } finally {
                inFlight.set(false)
            }
        }, "kuro-first-run-ping").apply {
            isDaemon = true
            start()
        }
    }

    private fun detectFreshInstall(appCtx: Context): Boolean {
        val legacySp = appCtx.getSharedPreferences(LEGACY_PREFS, Context.MODE_PRIVATE)
        if (legacySp.all.isNotEmpty()) return false

        val filesRoot = appCtx.filesDir
        for (dirName in EXISTING_DATA_DIRS) {
            val f = File(filesRoot, dirName)
            if (f.exists()) return false
        }

        val pkgInfo = getPackageInfoSafe(appCtx)
        if (pkgInfo != null && pkgInfo.firstInstallTime > 0L && pkgInfo.lastUpdateTime > 0L) {
            if (abs(pkgInfo.lastUpdateTime - pkgInfo.firstInstallTime) > UPGRADE_WINDOW_MS) {
                return false
            }
        }
        return true
    }

    private fun resolveAppVersion(appCtx: Context): String {
        val raw = getPackageInfoSafe(appCtx)?.versionName?.trim().orEmpty().removePrefix("v").removePrefix("V")
        val m = Regex("""^(\d+\.\d+\.\d+)""").find(raw)
        return m?.groupValues?.getOrNull(1) ?: "5.2.7"
    }

    @Suppress("DEPRECATION")
    private fun getPackageInfoSafe(appCtx: Context): PackageInfo? = runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            appCtx.packageManager.getPackageInfo(
                appCtx.packageName,
                android.content.pm.PackageManager.PackageInfoFlags.of(0L),
            )
        } else {
            appCtx.packageManager.getPackageInfo(appCtx.packageName, 0)
        }
    }.getOrNull()
}
