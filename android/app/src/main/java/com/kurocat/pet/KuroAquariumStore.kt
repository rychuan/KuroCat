package com.kurocat.pet

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.time.LocalDateTime
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.roundToInt
import kotlin.random.Random

/**
 * Persistent Desktop-Parity Aquarium Store for KuroCat Android v5.2.7.
 * Persists `AquariumState` JSON atomically (with `.bak` recovery) in
 * `File(ctx.filesDir, "kurocat_aquarium.json")`, matching `src/aquariumTypes.ts` 100%.
 */
object KuroAquariumStore {
    const val AQUARIUM_MAX_SLOTS = 24
    private const val FILE_NAME = "kurocat_aquarium.json"

    private val lock = Any()
    private val writeSeq = AtomicInteger(0)

    /** All 21 live aquarium species (12 classic + 9 co-op exclusive) with `(minCm, maxCm)` from `aquariumTypes.ts` / `coopFishMeta.ts`. */
    private val SPECIES_CM_RANGE: Map<String, Pair<Int, Int>> = mapOf(
        // Classic 12
        "oarfish" to (180 to 360),
        "angler" to (24 to 46),
        "narwhal" to (95 to 175),
        "manta" to (110 to 220),
        "arowana" to (58 to 108),
        "lobster" to (24 to 46),
        "crab" to (16 to 28),
        "turtle" to (18 to 34),
        "koi" to (22 to 48),
        "octopus" to (14 to 28),
        "salmon" to (32 to 68),
        "puffer" to (14 to 24),
        // Co-op Exclusive 9
        "yin_yang_koi" to (26 to 42),
        "kissing_gourami" to (18 to 30),
        "twin_jellyfish" to (24 to 40),
        "sunfish" to (120 to 210),
        "sushi_boat" to (32 to 48),
        "twin_electric_eel" to (95 to 155),
        "duplex_hermit_crab" to (28 to 46),
        "starlight_whale" to (240 to 380),
        "twin_seadragon" to (55 to 92),
    )

    private fun stateFile(ctx: Context): File = File(ctx.applicationContext.filesDir, FILE_NAME)

    private fun backupFile(ctx: Context): File = File(ctx.applicationContext.filesDir, "$FILE_NAME.bak")

    fun isLiveSpeciesId(speciesId: String?): Boolean =
        speciesId != null && SPECIES_CM_RANGE.containsKey(speciesId.trim())

    private fun defaultCmFor(speciesId: String): Int {
        val range = SPECIES_CM_RANGE[speciesId] ?: return 30
        return ((range.first + range.second) * 0.5).roundToInt()
    }

    private fun createDefaultState(): JSONObject = JSONObject().apply {
        put("version", 1)
        put("enabled", true)
        put("maxSlots", AQUARIUM_MAX_SLOTS)
        put("showLabels", true)
        put("showCrownDecor", true)
        put("autoExchangeDuplicates", false)
        put("docked", true)
        put("dockSide", "right")
        put("userScale", 1.0)
        put("tankFish", JSONArray())
        put("seededLegacy", false)
        put("resetGen", 0)
    }

    private fun normalizeStateObj(raw: JSONObject?): JSONObject {
        if (raw == null) return createDefaultState()
        val seen = HashSet<String>()
        val cleanFish = JSONArray()
        val rawArr = raw.optJSONArray("tankFish") ?: raw.optJSONArray("fish")
        if (rawArr != null) {
            for (i in 0 until rawArr.length()) {
                val rec = rawArr.optJSONObject(i) ?: continue
                val sid = rec.optString("speciesId", "").trim()
                if (!isLiveSpeciesId(sid) || !seen.add(sid)) continue
                val rawCm = rec.optDouble("cm", Double.NaN).let {
                    if (it.isFinite() && it > 0.0) it else rec.optDouble("weight", Double.NaN)
                }
                val cm = if (rawCm.isFinite() && rawCm > 0.0) rawCm.roundToInt() else defaultCmFor(sid)
                val quality = rec.optInt("quality", 0).coerceIn(0, 3)
                val extraCount = rec.optInt("extraCount", 0).coerceAtLeast(0)
                val uid = rec.optString("uid", "").trim().ifEmpty { "aq-$sid-${cleanFish.length() + 1}" }
                val caughtAt = rec.optString("caughtAt", "").trim()
                val entry = JSONObject().apply {
                    put("uid", uid)
                    put("speciesId", sid)
                    put("cm", cm)
                    put("quality", quality)
                    put("caughtAt", caughtAt)
                    put("extraCount", extraCount)
                    if (rec.optBoolean("isCoop", false)) put("isCoop", true)
                    val partnerNick = rec.optString("partnerNick", "").trim()
                    if (partnerNick.isNotEmpty()) put("partnerNick", partnerNick.take(24))
                }
                cleanFish.put(entry)
                if (cleanFish.length() >= AQUARIUM_MAX_SLOTS) break
            }
        }
        val rawScale = raw.optDouble("userScale", 1.0)
        val userScale = if (rawScale.isFinite() && rawScale > 0.0) {
            ((rawScale.coerceIn(0.62, 1.65) * 1000.0).roundToInt() / 1000.0)
        } else {
            1.0
        }
        return JSONObject().apply {
            put("version", 1)
            put("enabled", if (raw.has("enabled")) raw.optBoolean("enabled", true) else true)
            put("maxSlots", AQUARIUM_MAX_SLOTS)
            put("showLabels", if (raw.has("showLabels")) raw.optBoolean("showLabels", true) else true)
            put("showCrownDecor", if (raw.has("showCrownDecor")) raw.optBoolean("showCrownDecor", true) else true)
            put("autoExchangeDuplicates", raw.optBoolean("autoExchangeDuplicates", false))
            put("docked", if (raw.has("docked")) raw.optBoolean("docked", true) else true)
            put("dockSide", if (raw.optString("dockSide", "right") == "left") "left" else "right")
            put("userScale", userScale)
            put("tankFish", cleanFish)
            put("seededLegacy", raw.optBoolean("seededLegacy", false))
            put("resetGen", raw.optInt("resetGen", 0).coerceAtLeast(0))
        }
    }

    private fun readStateLocked(ctx: Context): JSONObject {
        for (candidate in listOf(stateFile(ctx), backupFile(ctx))) {
            if (!candidate.isFile) continue
            val parsed = runCatching { JSONObject(candidate.readText(Charsets.UTF_8)) }.getOrNull()
            if (parsed != null) return normalizeStateObj(parsed)
        }
        return createDefaultState()
    }

    private fun atomicWriteRaw(target: File, bytes: ByteArray): Boolean {
        val parent = target.parentFile
        if (parent != null && !parent.exists()) parent.mkdirs()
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

    private fun writeStateLocked(ctx: Context, state: JSONObject): Boolean {
        val target = stateFile(ctx)
        val bak = backupFile(ctx)
        val bytes = state.toString().toByteArray(Charsets.UTF_8)
        if (target.isFile) {
            val prev = runCatching { target.readBytes() }.getOrNull()
            if (prev != null && prev.isNotEmpty() && !prev.contentEquals(bytes)) {
                runCatching { atomicWriteRaw(bak, prev) }
            }
        }
        val ok = atomicWriteRaw(target, bytes)
        if (ok && !bak.isFile) {
            runCatching { atomicWriteRaw(bak, bytes) }
        }
        return ok
    }

    fun getStateJson(ctx: Context): String = synchronized(lock) {
        readStateLocked(ctx).toString()
    }

    fun saveStateJson(ctx: Context, rawJson: String): Boolean {
        val parsed = runCatching { JSONObject(rawJson.trimStart('\uFEFF').trim()) }.getOrNull() ?: return false
        val saved = synchronized(lock) {
            val cur = readStateLocked(ctx)
            val next = normalizeStateObj(parsed)
            val curGen = cur.optInt("resetGen", 0)
            val nextGen = next.optInt("resetGen", 0)
            if (nextGen < curGen) {
                next.put("resetGen", curGen)
            }
            writeStateLocked(ctx, next)
        }
        if (saved) {
            KuroEventBus.postAquariumChanged()
        }
        return saved
    }

    fun getFishCount(ctx: Context): Int = synchronized(lock) {
        readStateLocked(ctx).optJSONArray("tankFish")?.length() ?: 0
    }

    /**
     * Records a newly caught fish into the aquarium matching `addCaughtFishToAquarium()` in `src/aquariumTypes.ts`:
     * - Parses `{ speciesId, quality, cm | weight, isCoop, partnerNick }`.
     * - If the species is already in `tankFish`: upgrades `cm` / `quality` if higher and increments `extraCount`.
     * - Else if `tankFish.length < AQUARIUM_MAX_SLOTS`: prepends a new `AquariumFishEntry`.
     * - Persists atomically and posts `KuroEventBus.postAquariumChanged()`.
     * Returns the resulting distinct species count in `tankFish`.
     */
    fun recordFishCatch(ctx: Context, catchJson: String): Int {
        val input = runCatching { JSONObject(catchJson.trimStart('\uFEFF').trim()) }.getOrNull()
            ?: return getFishCount(ctx)
        val speciesId = input.optString("speciesId", input.optString("id", "")).trim()
        if (!isLiveSpeciesId(speciesId)) {
            return getFishCount(ctx)
        }

        val rawCm = input.optDouble("cm", Double.NaN).let {
            if (it.isFinite() && it > 0.0) it else input.optDouble("weight", Double.NaN)
        }
        val cm = if (rawCm.isFinite() && rawCm > 0.0) rawCm.roundToInt() else defaultCmFor(speciesId)
        val quality = input.optInt("quality", 0).coerceIn(0, 3)
        val isCoop = input.optBoolean("isCoop", false)
        val partnerNick = input.optString("partnerNick", "").trim().take(24)

        var changed = false
        val count = synchronized(lock) {
            val state = readStateLocked(ctx)
            val arr = state.optJSONArray("tankFish") ?: JSONArray().also { state.put("tankFish", it) }

            var existing: JSONObject? = null
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                if (item.optString("speciesId") == speciesId) {
                    existing = item
                    break
                }
            }

            if (existing != null) {
                if (cm > existing.optInt("cm", 0)) {
                    existing.put("cm", cm)
                }
                if (quality > existing.optInt("quality", 0)) {
                    existing.put("quality", quality)
                }
                existing.put("extraCount", existing.optInt("extraCount", 0).coerceAtLeast(0) + 1)
                if (isCoop) existing.put("isCoop", true)
                if (partnerNick.isNotEmpty()) existing.put("partnerNick", partnerNick)
                changed = writeStateLocked(ctx, state)
                return@synchronized arr.length()
            }

            val maxSlots = state.optInt("maxSlots", AQUARIUM_MAX_SLOTS).coerceIn(1, AQUARIUM_MAX_SLOTS)
            if (arr.length() >= maxSlots) {
                return@synchronized arr.length()
            }

            val now = LocalDateTime.now()
            val caughtAt = String.format(Locale.ROOT, "%02d:%02d", now.hour, now.minute)
            val entry = JSONObject().apply {
                put("uid", "aq-$speciesId-${System.currentTimeMillis()}-${Random.nextInt(1000)}")
                put("speciesId", speciesId)
                put("cm", cm)
                put("quality", quality)
                put("caughtAt", caughtAt)
                put("extraCount", 0)
                if (isCoop) put("isCoop", true)
                if (partnerNick.isNotEmpty()) put("partnerNick", partnerNick)
            }

            // Prepend (matches `next.tankFish.unshift(entry)` in aquariumTypes.ts)
            val nextArr = JSONArray()
            nextArr.put(entry)
            for (i in 0 until arr.length()) {
                nextArr.put(arr.get(i))
            }
            state.put("tankFish", nextArr)
            changed = writeStateLocked(ctx, state)
            nextArr.length()
        }

        if (changed) {
            KuroEventBus.postAquariumChanged()
        }
        return count
    }
}
