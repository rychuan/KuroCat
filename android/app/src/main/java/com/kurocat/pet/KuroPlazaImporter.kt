package com.kurocat.pet

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Base64
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.URLEncoder
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.zip.Inflater

sealed class KuroPlazaImportResult {
    data class SkinSuccess(val summary: KuroImportedSkinSummary) : KuroPlazaImportResult()
    data class AccessorySuccess(val entry: KuroImportedAccessoryEntry) : KuroPlazaImportResult()
    data class Error(val message: String) : KuroPlazaImportResult()
}

/**
 * Full offline-first Skins Plaza & Accessory importer for KuroCat Android:
 * - Supports `KC3D-`, `KC2D-`, `KC-`, `KCAT1-` (raw deflate), `KCAT0-` (base64url), `KCA-` / `KCA1-`, and raw JSON!
 * - Downloads remote GLB / sprite / custom-part / sticker binaries via OkHttp and stores them under
 *   `filesDir/kurocat_wardrobe/skins/<id>/` (or `accessories/<id>/`) with URLs rewritten to
 *   `https://appassets.androidplatform.net/plaza/...` so WebView renders 100% offline with zero Base64 bloat!
 */
object KuroPlazaImporter {
    private const val PLAZA_ORIGIN_HTTPS = "https://kurocat.org"
    private const val PLAZA_BASE_HTTPS = "https://kurocat.org/skins"

    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "kuro-plaza-import").apply { isDaemon = true }
    }
    private val httpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    private data class BuiltinAccMeta(
        val slot: String,
        val accessoryId: String,
        val name: String,
        val color: String,
        val accent: String,
        val dimensions: List<String>,
    )

    private val BUILTIN_ACCESSORIES: Map<String, BuiltinAccMeta> = mapOf(
        "KCA-WITCH" to BuiltinAccMeta("headTop", "witch-hat", "星夜小巫师帽", "#2d214a", "#f5c842", listOf("3d", "2d")),
        "KCA-BERET" to BuiltinAccMeta("headTop", "beret", "法式奶油贝雷帽", "#c44552", "#f5d27a", listOf("3d", "2d")),
        "KCA-SPROUT" to BuiltinAccMeta("headTop", "sprout", "幸运小发芽", "#66cc52", "#b4f06c", listOf("3d", "2d")),
        "KCA-HALO" to BuiltinAccMeta("headTop", "halo", "浮空天使光环", "#ffe066", "#fff6c2", listOf("3d")),
        "KCA-STRAW" to BuiltinAccMeta("headTop", "straw-hat", "夏日海风草帽", "#e9c87b", "#d9483b", listOf("3d", "2d")),
        "KCA-FISH" to BuiltinAccMeta("headTop", "fish-clip", "招财小鱼发卡", "#48b8e8", "#ffe27a", listOf("2d")),
        "KCA-CHEF" to BuiltinAccMeta("headTop", "chef-hat", "小主厨高帽", "#f8f9fc", "#e2e6f0", listOf("3d", "2d")),
        "KCA-BUCKET" to BuiltinAccMeta("headTop", "bucket-hat", "软萌奶酪渔夫帽", "#f0d89c", "#c45b47", listOf("3d", "2d")),
        "KCA-SHADES" to BuiltinAccMeta("face", "pixel-shades", "大佬像素黑超墨镜", "#111218", "#ffffff", listOf("3d", "2d")),
        "KCA-GLASSES" to BuiltinAccMeta("face", "round-glasses", "学霸金丝圆框眼镜", "#e6be5a", "#9fdcff", listOf("3d", "2d")),
        "KCA-BLUSH" to BuiltinAccMeta("face", "heart-blush", "星光爱心腮红贴", "#ff7fa8", "#ffe27a", listOf("2d")),
        "KCA-BOWTIE" to BuiltinAccMeta("neck", "red-bowtie", "绅士丝绒蝴蝶领结", "#d93b48", "#f5c842", listOf("3d", "2d")),
    )

    fun importAsync(
        ctx: Context,
        rawInput: String,
        callback: (KuroPlazaImportResult) -> Unit
    ) {
        val appCtx = ctx.applicationContext
        val trimmed = rawInput.trim()
        if (trimmed.isEmpty()) {
            mainHandler.post { callback(KuroPlazaImportResult.Error(KuroI18n.t(appCtx, "toast_plaza_empty"))) }
            return
        }
        ioExecutor.execute {
            val res = try {
                importBlocking(appCtx, trimmed)
            } catch (t: Throwable) {
                KuroPlazaImportResult.Error(t.message ?: "Import failed")
            }
            mainHandler.post { callback(res) }
        }
    }

    private fun importBlocking(ctx: Context, rawInput: String): KuroPlazaImportResult {
        val upper = rawInput.uppercase(Locale.ROOT)
        // 1) Standalone Accessory Codes (`KCA1-...` or `KCA-...`)
        if (upper.startsWith("KCA1-") || upper.startsWith("KCA-")) {
            return importAccessoryBlocking(ctx, rawInput, upper)
        }

        // 2) Offline Skin Codes (`KCAT1-...`, `KCAT0-...`) or Raw JSON (`{...}`)
        val pkgObj: JSONObject = when {
            rawInput.startsWith("KCAT1-") -> {
                val compressed = decodeBase64Url(rawInput.substring(6))
                    ?: return KuroPlazaImportResult.Error("KCAT1 离线码解码失败")
                val inflated = inflateRaw(compressed)
                    ?: return KuroPlazaImportResult.Error("KCAT1 离线码解压失败")
                parseJsonObj(String(inflated, Charsets.UTF_8))
                    ?: return KuroPlazaImportResult.Error("KCAT1 离线码 JSON 无效")
            }
            rawInput.startsWith("KCAT0-") -> {
                val rawBytes = decodeBase64Url(rawInput.substring(6))
                    ?: return KuroPlazaImportResult.Error("KCAT0 离线码解码失败")
                parseJsonObj(String(rawBytes, Charsets.UTF_8))
                    ?: return KuroPlazaImportResult.Error("KCAT0 离线码 JSON 无效")
            }
            rawInput.startsWith("{") -> {
                parseJsonObj(rawInput)
                    ?: return KuroPlazaImportResult.Error("皮肤 JSON 格式无效")
            }
            else -> {
                // 3) Online Plaza Short Code (`KC3D-...`, `KC2D-...`, `KC-...`)
                fetchPlazaSkinJson(upper)
                    ?: return KuroPlazaImportResult.Error("未找到导出码「${upper.take(18)}」，请检查拼写或网络")
            }
        }

        return materializeAndSaveSkin(ctx, pkgObj, if (rawInput.startsWith("{") || rawInput.startsWith("KCAT")) null else upper)
    }

    private fun importAccessoryBlocking(
        ctx: Context,
        rawInput: String,
        upper: String
    ): KuroPlazaImportResult {
        val now = System.currentTimeMillis()

        // KCA1-<base64url-json>
        if (upper.startsWith("KCA1-")) {
            val bytes = decodeBase64Url(rawInput.substring(5))
                ?: return KuroPlazaImportResult.Error("KCA1 饰品码解码失败")
            val obj = parseJsonObj(String(bytes, Charsets.UTF_8))
                ?: return KuroPlazaImportResult.Error("KCA1 饰品码 JSON 无效")
            val slot = obj.optString("slot", "").trim()
            val accId = obj.optString("accessoryId", obj.optString("id", "")).trim()
            if (slot !in setOf("headTop", "face", "neck", "headset") || accId.isEmpty()) {
                return KuroPlazaImportResult.Error("KCA1 饰品码字段无效")
            }
            val dims = parseDimensions(obj.optJSONArray("dimensions"), listOf("3d", "2d"))
            val entry = KuroImportedAccessoryEntry(
                id = "acc-${KuroWardrobeStore.sanitizeId("$slot-$accId")}",
                slot = slot,
                accessoryId = accId,
                name = obj.optString("name", accId).trim().ifEmpty { accId },
                shortCode = null,
                color = obj.optString("color", "").trim().takeIf { it.isNotEmpty() },
                accent = obj.optString("accent", "").trim().takeIf { it.isNotEmpty() },
                dimensions = dims,
                communitySpecUrl = null,
                importedAt = now,
            )
            KuroWardrobeStore.saveAndEquipAccessory(ctx, entry)
            return KuroPlazaImportResult.AccessorySuccess(entry)
        }

        // Built-in KCA-* lookup
        val builtin = BUILTIN_ACCESSORIES[upper]
            ?: BUILTIN_ACCESSORIES.values.firstOrNull { it.accessoryId.equals(rawInput.substring(4).trim(), ignoreCase = true) }
        if (builtin != null) {
            val entry = KuroImportedAccessoryEntry(
                id = "acc-${KuroWardrobeStore.sanitizeId(builtin.accessoryId)}",
                slot = builtin.slot,
                accessoryId = builtin.accessoryId,
                name = builtin.name,
                shortCode = upper,
                color = builtin.color,
                accent = builtin.accent,
                dimensions = builtin.dimensions,
                communitySpecUrl = null,
                importedAt = now,
            )
            KuroWardrobeStore.saveAndEquipAccessory(ctx, entry)
            return KuroPlazaImportResult.AccessorySuccess(entry)
        }

        // Community accessory API lookup: `/api/v1/accessories/code/:code` (fallback `/skins/api/skins/code/:code`)
        val encoded = URLEncoder.encode(upper, "UTF-8")
        val endpoints = listOf(
            "$PLAZA_ORIGIN_HTTPS/api/v1/accessories/code/$encoded",
            "$PLAZA_BASE_HTTPS/api/skins/code/$encoded"
        )
        var itemObj: JSONObject? = null
        for (url in endpoints) {
            val text = httpGetString(url) ?: continue
            val root = parseJsonObj(text) ?: continue
            val candidate = root.optJSONObject("item") ?: if (root.has("accessory")) root else null
            if (candidate != null && candidate.optJSONObject("accessory") != null) {
                itemObj = candidate
                break
            }
        }
        val item = itemObj ?: return KuroPlazaImportResult.Error("未找到饰品码「${upper.take(18)}」")
        val spec = item.optJSONObject("accessory")
            ?: return KuroPlazaImportResult.Error("饰品数据无效")
        val slot = spec.optString("slot", "").trim()
        val mode = spec.optString("mode", "").trim()
        if (slot !in setOf("headTop", "face", "neck") || mode !in setOf("procedural_3d", "sticker_2d", "glb_3d")) {
            return KuroPlazaImportResult.Error("不支持的社区饰品格式")
        }

        val shortCode = item.optString("shortCode", upper).trim().uppercase(Locale.ROOT)
        val rawId = item.optString("id", shortCode.lowercase(Locale.ROOT)).trim()
        val safeId = KuroWardrobeStore.sanitizeId(rawId.ifEmpty { shortCode.lowercase(Locale.ROOT) })
        val accEntryId = "comm-$safeId"
        val accDir = KuroWardrobeStore.getAccessoryDir(ctx, accEntryId)
        val localBaseUrl = "${KuroWardrobeStore.PLAZA_ORIGIN}/accessories/${KuroWardrobeStore.sanitizeId(accEntryId)}"

        val specCopy = JSONObject(spec.toString())
        if (mode == "sticker_2d") {
            specCopy.optJSONObject("sticker")?.let { st ->
                val localUrl = downloadOrExtractAsset(
                    targetDir = accDir,
                    baseUrl = localBaseUrl,
                    filePrefix = "sticker",
                    rawUrl = st.optString("url", ""),
                    assetId = st.optString("assetId", ""),
                    dataUrl = st.optString("dataUrl", ""),
                    defaultExt = "webp"
                )
                if (localUrl != null) {
                    st.put("url", localUrl)
                    st.remove("dataUrl")
                }
            }
        } else if (mode == "glb_3d") {
            specCopy.optJSONObject("glb")?.let { glb ->
                val localUrl = downloadOrExtractAsset(
                    targetDir = accDir,
                    baseUrl = localBaseUrl,
                    filePrefix = "model",
                    rawUrl = glb.optString("url", ""),
                    assetId = glb.optString("assetId", ""),
                    dataUrl = glb.optString("dataUrl", ""),
                    defaultExt = "glb"
                )
                if (localUrl != null) {
                    glb.put("url", localUrl)
                    glb.remove("dataUrl")
                }
            }
        }

        val entry = KuroImportedAccessoryEntry(
            id = accEntryId,
            slot = slot,
            accessoryId = "community:$safeId",
            name = item.optString("title", item.optString("name", shortCode)).trim().take(32).ifEmpty { shortCode },
            shortCode = shortCode,
            color = specCopy.optString("defaultColor", "").trim().takeIf { it.isNotEmpty() },
            accent = specCopy.optString("defaultAccent", "").trim().takeIf { it.isNotEmpty() },
            dimensions = if (mode == "sticker_2d") listOf("3d", "2d") else listOf("3d"),
            communitySpecUrl = "$localBaseUrl/spec.json",
            importedAt = now,
        )
        KuroWardrobeStore.saveAndEquipAccessory(ctx, entry, specCopy)
        return KuroPlazaImportResult.AccessorySuccess(entry)
    }

    private fun fetchPlazaSkinJson(code: String): JSONObject? {
        val encoded = URLEncoder.encode(code, "UTF-8")
        val endpoints = listOf(
            "$PLAZA_BASE_HTTPS/api/skins/code/$encoded",
            "$PLAZA_ORIGIN_HTTPS/api/v1/skins/code/$encoded"
        )
        for (url in endpoints) {
            val body = httpGetString(url) ?: continue
            val root = parseJsonObj(body) ?: continue
            if (root.optBoolean("ok", false)) {
                val item = root.optJSONObject("item")
                if (item != null) return item
            } else if (root.has("skin")) {
                return root
            }
        }
        return null
    }

    private fun materializeAndSaveSkin(
        ctx: Context,
        rawObj: JSONObject,
        overrideCode: String?
    ): KuroPlazaImportResult {
        val pkg = JSONObject(rawObj.toString())
        val skinObj = pkg.optJSONObject("skin")
            ?: return KuroPlazaImportResult.Error("皮肤包缺少 skin 配置")
        if (skinObj.optString("furColor", "").isBlank()) {
            skinObj.put("furColor", "#17161c")
        }

        val meta = pkg.optJSONObject("meta")
        val shortCode = (overrideCode
            ?: pkg.optString("shortCode", meta?.optString("shortCode", "") ?: ""))
            .trim()
            .uppercase(Locale.ROOT)
            .ifEmpty { "KC-CUSTOM" }
        val title = pkg.optString("title", meta?.optString("title", skinObj.optString("name", "导入小猫")) ?: "导入小猫")
            .trim()
            .take(32)
            .ifEmpty { shortCode }
        val author = pkg.optString("author", meta?.optString("author", "社区创作者") ?: "社区创作者")
            .trim()
            .take(24)
        val rawId = pkg.optString("id", meta?.optString("id", skinObj.optString("id", "")) ?: "").trim()
        val safeId = KuroWardrobeStore.sanitizeId(
            rawId.ifEmpty { "plaza-${shortCode.lowercase(Locale.ROOT)}" }
        )

        val skinDir = KuroWardrobeStore.getSkinDir(ctx, safeId)
        val localBaseUrl = "${KuroWardrobeStore.PLAZA_ORIGIN}/skins/$safeId"

        // 1) Download / extract GLB 3D model
        pkg.optJSONObject("glb3d")?.let { glb ->
            val localUrl = downloadOrExtractAsset(
                targetDir = skinDir,
                baseUrl = localBaseUrl,
                filePrefix = "model",
                rawUrl = glb.optString("url", ""),
                assetId = glb.optString("assetId", ""),
                dataUrl = glb.optString("dataUrl", ""),
                defaultExt = "glb"
            )
            if (localUrl != null) {
                glb.put("url", localUrl)
                glb.remove("dataUrl")
            }
        }

        // 2) Download / extract Sprite 2D layers
        pkg.optJSONObject("sprite2d")?.optJSONObject("layers")?.let { layers ->
            val keys = layers.keys()
            while (keys.hasNext()) {
                val layerKey = keys.next()
                val ref = layers.optJSONObject(layerKey) ?: continue
                val localUrl = downloadOrExtractAsset(
                    targetDir = skinDir,
                    baseUrl = localBaseUrl,
                    filePrefix = "sprite_${KuroWardrobeStore.sanitizeId(layerKey)}",
                    rawUrl = ref.optString("url", ""),
                    assetId = ref.optString("assetId", ""),
                    dataUrl = ref.optString("dataUrl", ""),
                    defaultExt = "webp"
                )
                if (localUrl != null) {
                    ref.put("url", localUrl)
                    ref.remove("dataUrl")
                }
            }
        }

        // 3) Download / extract customParts3D & customParts2D
        rewriteCustomPartsMap(pkg.optJSONObject("customParts3D"), skinDir, localBaseUrl, "p3d")
        rewriteCustomPartsMap(pkg.optJSONObject("customParts2D"), skinDir, localBaseUrl, "p2d")

        // 4) Download / extract bundled skin accessories (custom slots, sticker, community slots)
        pkg.optJSONObject("accessories")?.let { acc ->
            acc.optJSONObject("customSlotAccessories")?.let { slots ->
                val keys = slots.keys()
                while (keys.hasNext()) {
                    val slotKey = keys.next()
                    val entry = slots.optJSONObject(slotKey) ?: continue
                    val localUrl = downloadOrExtractAsset(
                        targetDir = skinDir,
                        baseUrl = localBaseUrl,
                        filePrefix = "slot_${KuroWardrobeStore.sanitizeId(slotKey)}",
                        rawUrl = entry.optString("url", ""),
                        assetId = entry.optString("assetId", ""),
                        dataUrl = entry.optString("dataUrl", ""),
                        defaultExt = "webp"
                    )
                    if (localUrl != null) {
                        entry.put("dataUrl", localUrl)
                        entry.put("url", localUrl)
                    }
                }
            }
            acc.optJSONObject("customSticker")?.let { st ->
                val localUrl = downloadOrExtractAsset(
                    targetDir = skinDir,
                    baseUrl = localBaseUrl,
                    filePrefix = "sticker",
                    rawUrl = st.optString("url", ""),
                    assetId = st.optString("assetId", ""),
                    dataUrl = st.optString("dataUrl", ""),
                    defaultExt = "webp"
                )
                if (localUrl != null) {
                    st.put("dataUrl", localUrl)
                    st.put("url", localUrl)
                }
            }
            acc.optJSONObject("communitySlotAccessories")?.let { comm ->
                val keys = comm.keys()
                while (keys.hasNext()) {
                    val slotKey = keys.next()
                    val entry = comm.optJSONObject(slotKey) ?: continue
                    val spec = entry.optJSONObject("spec") ?: continue
                    val mode = spec.optString("mode", "")
                    if (mode == "sticker_2d") {
                        spec.optJSONObject("sticker")?.let { st ->
                            val localUrl = downloadOrExtractAsset(
                                targetDir = skinDir,
                                baseUrl = localBaseUrl,
                                filePrefix = "comm_${KuroWardrobeStore.sanitizeId(slotKey)}_st",
                                rawUrl = st.optString("url", ""),
                                assetId = st.optString("assetId", ""),
                                dataUrl = st.optString("dataUrl", ""),
                                defaultExt = "webp"
                            )
                            if (localUrl != null) {
                                st.put("url", localUrl)
                                st.remove("dataUrl")
                            }
                        }
                    } else if (mode == "glb_3d") {
                        spec.optJSONObject("glb")?.let { glb ->
                            val localUrl = downloadOrExtractAsset(
                                targetDir = skinDir,
                                baseUrl = localBaseUrl,
                                filePrefix = "comm_${KuroWardrobeStore.sanitizeId(slotKey)}_glb",
                                rawUrl = glb.optString("url", ""),
                                assetId = glb.optString("assetId", ""),
                                dataUrl = glb.optString("dataUrl", ""),
                                defaultExt = "glb"
                            )
                            if (localUrl != null) {
                                glb.put("url", localUrl)
                                glb.remove("dataUrl")
                            }
                        }
                    }
                }
            }
        }

        // Determine canonical characterKind & preferredMode
        val hasSprite2d = pkg.optJSONObject("sprite2d")?.optJSONObject("layers")?.let { it.length() > 0 } == true
        val hasProc3d = pkg.optJSONObject("procedural3d")?.optJSONArray("primitives")?.let { it.length() > 0 } == true
        val hasGlb3d = pkg.optJSONObject("glb3d")?.let {
            it.optString("url", "").isNotBlank() || it.optString("dataUrl", "").isNotBlank()
        } == true
        val rawKind = pkg.optString("characterKind", "").trim()
        val characterKind = when {
            rawKind == "sprite_2d" || hasSprite2d -> "sprite_2d"
            rawKind == "procedural_3d" || hasProc3d -> "procedural_3d"
            rawKind == "glb_3d" || hasGlb3d -> "glb_3d"
            else -> "parametric_cat"
        }
        val charType = pkg.optString("characterType", "").trim().lowercase(Locale.ROOT).takeIf {
            it in setOf("cat", "animal", "anime", "mascot", "meme")
        }
        val hasParts2d = pkg.optJSONObject("customParts2D")?.let { it.length() > 0 } == true
        val hasParts3d = pkg.optJSONObject("customParts3D")?.let { it.length() > 0 } == true
        val preferredMode = when {
            characterKind == "sprite_2d" -> "2d"
            characterKind == "procedural_3d" || characterKind == "glb_3d" -> "3d"
            pkg.optString("preferredMode", "") == "2d" -> "2d"
            pkg.optString("preferredMode", "") == "3d" -> "3d"
            shortCode.startsWith("KC2D-") -> "2d"
            shortCode.startsWith("KC3D-") -> "3d"
            hasParts2d && !hasParts3d -> "2d"
            else -> "3d"
        }
        val dimensions = when (characterKind) {
            "sprite_2d" -> listOf("2d")
            "procedural_3d", "glb_3d" -> listOf("3d")
            else -> parseDimensions(pkg.optJSONArray("dimensions"), listOf("3d", "2d"))
        }

        // Normalize skin fields inside package.json
        skinObj.put("id", safeId)
        skinObj.put("name", title)
        skinObj.put("builtin", false)
        pkg.put("id", safeId)
        pkg.put("shortCode", shortCode)
        pkg.put("title", title)
        pkg.put("author", author)
        pkg.put("characterKind", characterKind)
        if (charType != null) pkg.put("characterType", charType)
        pkg.put("preferredMode", preferredMode)
        pkg.put("dimensions", JSONArray(dimensions))
        pkg.put("skin", skinObj)

        val summary = KuroImportedSkinSummary(
            id = safeId,
            shortCode = shortCode,
            name = title,
            author = author,
            characterKind = characterKind,
            characterType = charType,
            preferredMode = preferredMode,
            dimensions = dimensions,
            furColor = skinObj.optString("furColor", "#1f2430"),
            packageUrl = "$localBaseUrl/package.json",
            importedAt = System.currentTimeMillis(),
        )
        KuroWardrobeStore.saveImportedSkin(ctx, summary, pkg)

        // Immediately equip the newly imported skin & match render dimension if required!
        KuroPrefs.setBreed(ctx, safeId)
        val curRender = KuroPrefs.getRenderMode(ctx)
        if (characterKind == "sprite_2d" && curRender != "2d") {
            KuroPrefs.setRenderMode(ctx, "2d")
        } else if ((characterKind == "procedural_3d" || characterKind == "glb_3d") && curRender == "2d") {
            KuroPrefs.setRenderMode(ctx, "3d")
        } else if (preferredMode == "3d" && !dimensions.contains("2d") && curRender == "2d") {
            KuroPrefs.setRenderMode(ctx, "3d")
        } else if (preferredMode == "2d" && !dimensions.contains("3d") && curRender != "2d") {
            KuroPrefs.setRenderMode(ctx, "2d")
        }
        KuroEventBus.postWardrobeChanged()
        KuroEventBus.postSettingsChanged()

        return KuroPlazaImportResult.SkinSuccess(summary)
    }

    private fun rewriteCustomPartsMap(
        partsObj: JSONObject?,
        skinDir: File,
        localBaseUrl: String,
        prefix: String
    ) {
        if (partsObj == null) return
        val keys = partsObj.keys()
        while (keys.hasNext()) {
            val partKey = keys.next()
            val entry = partsObj.optJSONObject(partKey) ?: continue
            // Strip heavy studio editor blobs not needed at runtime
            entry.remove("sourceDataUrl")
            entry.remove("paintDataUrl")
            val crop = entry.optString("croppedDataUrl", "")
            val rawUrl = entry.optString("url", "")
            val assetId = entry.optString("assetId", "")
            val localUrl = downloadOrExtractAsset(
                targetDir = skinDir,
                baseUrl = localBaseUrl,
                filePrefix = "${prefix}_${KuroWardrobeStore.sanitizeId(partKey)}",
                rawUrl = if (rawUrl.isNotBlank()) rawUrl else if (!crop.startsWith("data:")) crop else "",
                assetId = assetId,
                dataUrl = if (crop.startsWith("data:")) crop else "",
                defaultExt = "webp"
            )
            if (localUrl != null) {
                entry.put("croppedDataUrl", localUrl)
                entry.put("url", localUrl)
            }
        }
    }

    private fun resolveRemoteAssetUrl(rawUrl: String, assetId: String): String? {
        val clean = rawUrl.trim()
        if (clean.startsWith("https://") || clean.startsWith("http://")) return clean
        if (clean.startsWith("/")) return "$PLAZA_ORIGIN_HTTPS$clean"
        val aid = assetId.trim()
        if (aid.isNotEmpty()) {
            return "$PLAZA_ORIGIN_HTTPS/api/v1/assets/${URLEncoder.encode(aid, "UTF-8")}"
        }
        return null
    }

    private fun downloadOrExtractAsset(
        targetDir: File,
        baseUrl: String,
        filePrefix: String,
        rawUrl: String,
        assetId: String,
        dataUrl: String,
        defaultExt: String
    ): String? {
        // Already rewritten to local /plaza/ URL
        if (rawUrl.startsWith(KuroWardrobeStore.PLAZA_ORIGIN)) return rawUrl

        // Extract inline data: URL directly to disk file (zero Base64 bloat!)
        if (dataUrl.startsWith("data:")) {
            val comma = dataUrl.indexOf(',')
            if (comma > 5) {
                val meta = dataUrl.substring(5, comma).lowercase(Locale.ROOT)
                val b64 = dataUrl.substring(comma + 1)
                val bytes = runCatching { Base64.decode(b64, Base64.DEFAULT) }.getOrNull()
                if (bytes != null && bytes.isNotEmpty()) {
                    val ext = inferExt(meta, bytes, defaultExt)
                    val fileName = "$filePrefix.$ext"
                    writeFileBytes(File(targetDir, fileName), bytes)
                    return "$baseUrl/$fileName"
                }
            }
        }

        val remoteUrl = resolveRemoteAssetUrl(rawUrl, assetId) ?: return null
        val (bytes, contentType) = httpGetBytes(remoteUrl) ?: return null
        if (bytes.isEmpty()) return null
        val ext = inferExt(contentType ?: remoteUrl, bytes, defaultExt)
        val fileName = "$filePrefix.$ext"
        writeFileBytes(File(targetDir, fileName), bytes)
        return "$baseUrl/$fileName"
    }

    private fun inferExt(hint: String, bytes: ByteArray, defaultExt: String): String {
        if (bytes.size >= 4 &&
            bytes[0] == 'g'.code.toByte() &&
            bytes[1] == 'l'.code.toByte() &&
            bytes[2] == 'T'.code.toByte() &&
            bytes[3] == 'F'.code.toByte()
        ) {
            return "glb"
        }
        if (bytes.size >= 12 &&
            bytes[0] == 'R'.code.toByte() &&
            bytes[1] == 'I'.code.toByte() &&
            bytes[2] == 'F'.code.toByte() &&
            bytes[3] == 'F'.code.toByte() &&
            bytes[8] == 'W'.code.toByte() &&
            bytes[9] == 'E'.code.toByte()
        ) {
            return "webp"
        }
        if (bytes.size >= 4 &&
            bytes[0] == 0x89.toByte() &&
            bytes[1] == 'P'.code.toByte() &&
            bytes[2] == 'N'.code.toByte() &&
            bytes[3] == 'G'.code.toByte()
        ) {
            return "png"
        }
        if (bytes.size >= 2 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte()) {
            return "jpg"
        }
        val lower = hint.lowercase(Locale.ROOT)
        return when {
            lower.contains("glb") || lower.contains("gltf") -> "glb"
            lower.contains("webp") -> "webp"
            lower.contains("png") -> "png"
            lower.contains("jpeg") || lower.contains("jpg") -> "jpg"
            else -> defaultExt
        }
    }

    private fun writeFileBytes(target: File, bytes: ByteArray) {
        target.parentFile?.mkdirs()
        FileOutputStream(target).use { it.write(bytes) }
    }

    private fun httpGetString(url: String): String? {
        return try {
            val req = Request.Builder().url(url).get().build()
            httpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return null
                resp.body?.string()
            }
        } catch (_: Throwable) {
            null
        }
    }

    private fun httpGetBytes(url: String): Pair<ByteArray, String?>? {
        return try {
            val req = Request.Builder().url(url).get().build()
            httpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return null
                val bytes = resp.body?.bytes() ?: return null
                bytes to resp.header("Content-Type")
            }
        } catch (_: Throwable) {
            null
        }
    }

    private fun parseJsonObj(raw: String): JSONObject? = try {
        JSONObject(raw.trimStart('\uFEFF').trim())
    } catch (_: Throwable) {
        null
    }

    private fun parseDimensions(arr: JSONArray?, fallback: List<String>): List<String> {
        if (arr == null) return fallback
        val out = mutableListOf<String>()
        for (i in 0 until arr.length()) {
            val v = arr.optString(i, "")
            if (v == "2d" || v == "3d") out.add(v)
        }
        return if (out.isNotEmpty()) out else fallback
    }

    private fun decodeBase64Url(str: String): ByteArray? = try {
        val clean = str.trim().replace('-', '+').replace('_', '/')
        val pad = when (clean.length % 4) {
            2 -> "=="
            3 -> "="
            else -> ""
        }
        Base64.decode(clean + pad, Base64.DEFAULT)
    } catch (_: Throwable) {
        null
    }

    private fun inflateRaw(input: ByteArray): ByteArray? {
        val inflater = Inflater(true) // deflate-raw (nowrap = true)
        return try {
            inflater.setInput(input)
            val out = ByteArrayOutputStream()
            val buf = ByteArray(4096)
            while (!inflater.finished()) {
                val n = inflater.inflate(buf)
                if (n > 0) {
                    out.write(buf, 0, n)
                } else if (inflater.needsInput() || inflater.needsDictionary()) {
                    break
                }
            }
            out.toByteArray()
        } catch (_: Throwable) {
            null
        } finally {
            inflater.end()
        }
    }
}
