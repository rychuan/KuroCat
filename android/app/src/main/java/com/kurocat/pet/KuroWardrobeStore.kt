package com.kurocat.pet

import android.content.Context
import android.webkit.WebResourceResponse
import androidx.webkit.WebViewAssetLoader
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.Locale

data class KuroImportedSkinSummary(
    val id: String,
    val shortCode: String,
    val name: String,
    val author: String,
    val characterKind: String,
    val characterType: String?,
    val preferredMode: String,
    val dimensions: List<String>,
    val furColor: String,
    val packageUrl: String,
    val importedAt: Long,
)

data class KuroImportedAccessoryEntry(
    val id: String,
    val slot: String,
    val accessoryId: String,
    val name: String,
    val shortCode: String?,
    val color: String?,
    val accent: String?,
    val dimensions: List<String>,
    val communitySpecUrl: String?,
    val importedAt: Long,
)

object KuroWardrobeStore {
    const val PLAZA_ORIGIN = "https://appassets.androidplatform.net/plaza"
    private const val ROOT_DIR_NAME = "kurocat_wardrobe"
    private const val INDEX_FILE_NAME = "index.json"
    private const val SKINS_DIR_NAME = "skins"
    private const val ACC_DIR_NAME = "accessories"

    private val lock = Any()

    fun getRootDir(ctx: Context): File {
        val dir = File(ctx.applicationContext.filesDir, ROOT_DIR_NAME)
        if (!dir.exists()) {
            dir.mkdirs()
        }
        return dir
    }

    fun getSkinDir(ctx: Context, safeId: String): File {
        val dir = File(File(getRootDir(ctx), SKINS_DIR_NAME), sanitizeId(safeId))
        if (!dir.exists()) {
            dir.mkdirs()
        }
        return dir
    }

    fun getAccessoryDir(ctx: Context, safeId: String): File {
        val dir = File(File(getRootDir(ctx), ACC_DIR_NAME), sanitizeId(safeId))
        if (!dir.exists()) {
            dir.mkdirs()
        }
        return dir
    }

    fun sanitizeId(raw: String): String {
        val clean = raw.trim().replace(Regex("[^a-zA-Z0-9_-]"), "-").take(64).trim('-')
        return clean.ifEmpty { "skin-${System.currentTimeMillis()}" }
    }

    /**
     * Wraps AndroidX `InternalStoragePathHandler` so path-traversal protection is guaranteed
     * while ensuring `.glb`, `.webp`, `.png`, and `.json` return accurate MIME types offline.
     */
    fun createPathHandler(ctx: Context): WebViewAssetLoader.PathHandler {
        val delegate = WebViewAssetLoader.InternalStoragePathHandler(ctx, getRootDir(ctx))
        return WebViewAssetLoader.PathHandler { path ->
            val resp = delegate.handle(path) ?: return@PathHandler null
            val lower = path.lowercase(Locale.ROOT)
            val mime = when {
                lower.endsWith(".glb") -> "model/gltf-binary"
                lower.endsWith(".json") -> "application/json"
                lower.endsWith(".webp") -> "image/webp"
                lower.endsWith(".png") -> "image/png"
                lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> "image/jpeg"
                else -> resp.mimeType ?: "application/octet-stream"
            }
            val headers = HashMap<String, String>()
            resp.responseHeaders?.let { headers.putAll(it) }
            headers["Access-Control-Allow-Origin"] = "*"
            headers["Cache-Control"] = "no-store"
            WebResourceResponse(
                mime,
                if (mime == "application/json") "utf-8" else resp.encoding,
                200,
                "OK",
                headers,
                resp.data
            )
        }
    }

    private fun indexFile(ctx: Context): File = File(getRootDir(ctx), INDEX_FILE_NAME)

    private fun readIndexLocked(ctx: Context): JSONObject {
        val f = indexFile(ctx)
        if (!f.isFile) {
            return createEmptyIndex()
        }
        return try {
            val obj = JSONObject(f.readText(Charsets.UTF_8))
            if (!obj.has("importedSkins")) obj.put("importedSkins", JSONArray())
            if (!obj.has("importedAccessories")) obj.put("importedAccessories", JSONArray())
            if (!obj.has("activeAccessories")) obj.put("activeAccessories", createEmptyActiveAccessories())
            obj
        } catch (_: Throwable) {
            createEmptyIndex()
        }
    }

    private fun createEmptyActiveAccessories(): JSONObject = JSONObject().apply {
        put("headTop", JSONObject.NULL)
        put("face", JSONObject.NULL)
        put("neck", JSONObject.NULL)
        put("headset", false)
    }

    private fun createEmptyIndex(): JSONObject = JSONObject().apply {
        put("version", 1)
        put("importedSkins", JSONArray())
        put("importedAccessories", JSONArray())
        put("activeAccessories", createEmptyActiveAccessories())
    }

    private fun writeIndexLocked(ctx: Context, obj: JSONObject) {
        val target = indexFile(ctx)
        val tmp = File(target.parentFile, "$INDEX_FILE_NAME.tmp")
        val bytes = obj.toString().toByteArray(Charsets.UTF_8)
        try {
            FileOutputStream(tmp).use { fos ->
                fos.write(bytes)
                runCatching { fos.fd.sync() }
            }
            if (!tmp.renameTo(target)) {
                if (target.exists()) target.delete()
                if (!tmp.renameTo(target)) {
                    FileOutputStream(target).use { fos ->
                        fos.write(bytes)
                        runCatching { fos.fd.sync() }
                    }
                }
            }
        } finally {
            if (tmp.exists()) runCatching { tmp.delete() }
        }
    }

    private fun parseSkinSummary(obj: JSONObject): KuroImportedSkinSummary? {
        val id = obj.optString("id", "").trim()
        if (id.isEmpty()) return null
        val dimsArr = obj.optJSONArray("dimensions")
        val dims = mutableListOf<String>()
        if (dimsArr != null) {
            for (i in 0 until dimsArr.length()) {
                val d = dimsArr.optString(i, "")
                if (d == "2d" || d == "3d") dims.add(d)
            }
        }
        val charType = obj.optString("characterType", "").trim().takeIf { it.isNotEmpty() }
        return KuroImportedSkinSummary(
            id = id,
            shortCode = obj.optString("shortCode", "KC-CUSTOM").trim(),
            name = obj.optString("name", id).trim().ifEmpty { id },
            author = obj.optString("author", "").trim(),
            characterKind = obj.optString("characterKind", "parametric_cat").trim().ifEmpty { "parametric_cat" },
            characterType = charType,
            preferredMode = obj.optString("preferredMode", "3d").let { if (it == "2d") "2d" else "3d" },
            dimensions = if (dims.isNotEmpty()) dims else listOf("3d", "2d"),
            furColor = obj.optString("furColor", "#1f2430").trim().ifEmpty { "#1f2430" },
            packageUrl = obj.optString("packageUrl", "$PLAZA_ORIGIN/$SKINS_DIR_NAME/${sanitizeId(id)}/package.json"),
            importedAt = obj.optLong("importedAt", 0L),
        )
    }

    private fun parseAccessoryEntry(obj: JSONObject): KuroImportedAccessoryEntry? {
        val id = obj.optString("id", "").trim()
        val slot = obj.optString("slot", "").trim()
        val accId = obj.optString("accessoryId", "").trim()
        if (id.isEmpty() || slot.isEmpty() || accId.isEmpty()) return null
        val dimsArr = obj.optJSONArray("dimensions")
        val dims = mutableListOf<String>()
        if (dimsArr != null) {
            for (i in 0 until dimsArr.length()) {
                val d = dimsArr.optString(i, "")
                if (d == "2d" || d == "3d") dims.add(d)
            }
        }
        return KuroImportedAccessoryEntry(
            id = id,
            slot = slot,
            accessoryId = accId,
            name = obj.optString("name", accId).trim().ifEmpty { accId },
            shortCode = obj.optString("shortCode", "").trim().takeIf { it.isNotEmpty() },
            color = obj.optString("color", "").trim().takeIf { it.isNotEmpty() },
            accent = obj.optString("accent", "").trim().takeIf { it.isNotEmpty() },
            dimensions = if (dims.isNotEmpty()) dims else listOf("3d", "2d"),
            communitySpecUrl = obj.optString("communitySpecUrl", "").trim().takeIf { it.isNotEmpty() },
            importedAt = obj.optLong("importedAt", 0L),
        )
    }

    fun listSkins(ctx: Context): List<KuroImportedSkinSummary> = synchronized(lock) {
        val idx = readIndexLocked(ctx)
        val arr = idx.optJSONArray("importedSkins") ?: return@synchronized emptyList()
        val out = ArrayList<KuroImportedSkinSummary>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            parseSkinSummary(o)?.let { out.add(it) }
        }
        out
    }

    fun getSkinSummary(ctx: Context, skinId: String): KuroImportedSkinSummary? =
        listSkins(ctx).firstOrNull { it.id == skinId }

    fun saveImportedSkin(
        ctx: Context,
        summary: KuroImportedSkinSummary,
        packageJson: JSONObject
    ) = synchronized(lock) {
        val skinDir = getSkinDir(ctx, summary.id)
        val pkgFile = File(skinDir, "package.json")
        val tmp = File(skinDir, "package.json.tmp")
        val bytes = packageJson.toString().toByteArray(Charsets.UTF_8)
        FileOutputStream(tmp).use { fos ->
            fos.write(bytes)
            runCatching { fos.fd.sync() }
        }
        if (!tmp.renameTo(pkgFile)) {
            if (pkgFile.exists()) pkgFile.delete()
            if (!tmp.renameTo(pkgFile)) {
                pkgFile.writeBytes(bytes)
            }
        }

        val idx = readIndexLocked(ctx)
        val oldArr = idx.optJSONArray("importedSkins") ?: JSONArray()
        val nextArr = JSONArray()
        nextArr.put(JSONObject().apply {
            put("id", summary.id)
            put("shortCode", summary.shortCode)
            put("name", summary.name)
            put("author", summary.author)
            put("characterKind", summary.characterKind)
            if (summary.characterType != null) put("characterType", summary.characterType)
            put("preferredMode", summary.preferredMode)
            put("dimensions", JSONArray(summary.dimensions))
            put("furColor", summary.furColor)
            put("packageUrl", summary.packageUrl)
            put("importedAt", summary.importedAt)
        })
        for (i in 0 until oldArr.length()) {
            val o = oldArr.optJSONObject(i) ?: continue
            if (o.optString("id") != summary.id) {
                nextArr.put(o)
            }
        }
        idx.put("importedSkins", nextArr)
        writeIndexLocked(ctx, idx)
    }

    fun deleteSkin(ctx: Context, skinId: String): Boolean {
        var removed = false
        synchronized(lock) {
            val idx = readIndexLocked(ctx)
            val oldArr = idx.optJSONArray("importedSkins") ?: JSONArray()
            val nextArr = JSONArray()
            for (i in 0 until oldArr.length()) {
                val o = oldArr.optJSONObject(i) ?: continue
                if (o.optString("id") == skinId) {
                    removed = true
                } else {
                    nextArr.put(o)
                }
            }
            if (removed) {
                idx.put("importedSkins", nextArr)
                writeIndexLocked(ctx, idx)
                val dir = File(File(getRootDir(ctx), SKINS_DIR_NAME), sanitizeId(skinId))
                runCatching { dir.deleteRecursively() }
            }
        }
        if (removed) {
            if (KuroPrefs.getBreed(ctx) == skinId) {
                KuroPrefs.setBreed(ctx, "black")
            }
            KuroEventBus.postWardrobeChanged()
            KuroEventBus.postSettingsChanged()
        }
        return removed
    }

    fun listAccessories(ctx: Context): List<KuroImportedAccessoryEntry> = synchronized(lock) {
        val idx = readIndexLocked(ctx)
        val arr = idx.optJSONArray("importedAccessories") ?: return@synchronized emptyList()
        val out = ArrayList<KuroImportedAccessoryEntry>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            parseAccessoryEntry(o)?.let { out.add(it) }
        }
        out
    }

    fun saveAndEquipAccessory(
        ctx: Context,
        entry: KuroImportedAccessoryEntry,
        communitySpecJson: JSONObject? = null
    ) {
        synchronized(lock) {
            if (communitySpecJson != null) {
                val dir = getAccessoryDir(ctx, entry.id)
                File(dir, "spec.json").writeText(communitySpecJson.toString(), Charsets.UTF_8)
            }
            val idx = readIndexLocked(ctx)
            val oldArr = idx.optJSONArray("importedAccessories") ?: JSONArray()
            val nextArr = JSONArray()
            nextArr.put(JSONObject().apply {
                put("id", entry.id)
                put("slot", entry.slot)
                put("accessoryId", entry.accessoryId)
                put("name", entry.name)
                if (entry.shortCode != null) put("shortCode", entry.shortCode)
                if (entry.color != null) put("color", entry.color)
                if (entry.accent != null) put("accent", entry.accent)
                put("dimensions", JSONArray(entry.dimensions))
                if (entry.communitySpecUrl != null) put("communitySpecUrl", entry.communitySpecUrl)
                put("importedAt", entry.importedAt)
            })
            for (i in 0 until oldArr.length()) {
                val o = oldArr.optJSONObject(i) ?: continue
                if (o.optString("id") != entry.id) {
                    nextArr.put(o)
                }
            }
            idx.put("importedAccessories", nextArr)
            equipEntryLocked(idx, entry)
            writeIndexLocked(ctx, idx)
        }
        KuroEventBus.postWardrobeChanged()
        KuroEventBus.postSettingsChanged()
    }

    private fun equipEntryLocked(idx: JSONObject, entry: KuroImportedAccessoryEntry) {
        val active = idx.optJSONObject("activeAccessories") ?: createEmptyActiveAccessories()
        val slot = entry.slot
        val commSlots = active.optJSONObject("communitySlotEntries") ?: JSONObject()
        if (entry.communitySpecUrl != null) {
            active.put(slot, JSONObject.NULL)
            commSlots.put(slot, JSONObject().apply {
                put("id", entry.id)
                put("slot", slot)
                put("name", entry.name)
                if (entry.shortCode != null) put("shortCode", entry.shortCode)
                put("specUrl", entry.communitySpecUrl)
            })
        } else {
            commSlots.remove(slot)
            active.put(slot, entry.accessoryId)
            if (slot == "headTop") {
                if (entry.color != null) active.put("headTopColor", entry.color) else active.remove("headTopColor")
                if (entry.accent != null) active.put("headTopAccent", entry.accent) else active.remove("headTopAccent")
            } else if (slot == "neck") {
                if (entry.color != null) active.put("neckColor", entry.color) else active.remove("neckColor")
                if (entry.accent != null) active.put("neckAccent", entry.accent) else active.remove("neckAccent")
            }
        }
        active.put("communitySlotEntries", commSlots)
        idx.put("activeAccessories", active)
    }

    fun isAccessoryEquipped(ctx: Context, entry: KuroImportedAccessoryEntry): Boolean = synchronized(lock) {
        val idx = readIndexLocked(ctx)
        val active = idx.optJSONObject("activeAccessories") ?: return@synchronized false
        if (entry.communitySpecUrl != null) {
            val comm = active.optJSONObject("communitySlotEntries")?.optJSONObject(entry.slot)
            return@synchronized comm?.optString("id") == entry.id
        }
        return@synchronized active.optString(entry.slot, "") == entry.accessoryId
    }

    fun toggleAccessory(ctx: Context, entryId: String) {
        synchronized(lock) {
            val idx = readIndexLocked(ctx)
            val arr = idx.optJSONArray("importedAccessories") ?: return
            var target: KuroImportedAccessoryEntry? = null
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                if (o.optString("id") == entryId) {
                    target = parseAccessoryEntry(o)
                    break
                }
            }
            val entry = target ?: return
            val active = idx.optJSONObject("activeAccessories") ?: createEmptyActiveAccessories()
            val commSlots = active.optJSONObject("communitySlotEntries") ?: JSONObject()
            val alreadyEquipped = if (entry.communitySpecUrl != null) {
                commSlots.optJSONObject(entry.slot)?.optString("id") == entry.id
            } else {
                active.optString(entry.slot, "") == entry.accessoryId
            }
            if (alreadyEquipped) {
                active.put(entry.slot, JSONObject.NULL)
                commSlots.remove(entry.slot)
                active.put("communitySlotEntries", commSlots)
                idx.put("activeAccessories", active)
            } else {
                equipEntryLocked(idx, entry)
            }
            writeIndexLocked(ctx, idx)
        }
        KuroEventBus.postWardrobeChanged()
        KuroEventBus.postSettingsChanged()
    }

    fun deleteAccessory(ctx: Context, entryId: String) {
        synchronized(lock) {
            val idx = readIndexLocked(ctx)
            val oldArr = idx.optJSONArray("importedAccessories") ?: JSONArray()
            val nextArr = JSONArray()
            var removed: KuroImportedAccessoryEntry? = null
            for (i in 0 until oldArr.length()) {
                val o = oldArr.optJSONObject(i) ?: continue
                if (o.optString("id") == entryId) {
                    removed = parseAccessoryEntry(o)
                } else {
                    nextArr.put(o)
                }
            }
            if (removed != null) {
                idx.put("importedAccessories", nextArr)
                val active = idx.optJSONObject("activeAccessories") ?: createEmptyActiveAccessories()
                val commSlots = active.optJSONObject("communitySlotEntries") ?: JSONObject()
                if (removed.communitySpecUrl != null) {
                    if (commSlots.optJSONObject(removed.slot)?.optString("id") == removed.id) {
                        commSlots.remove(removed.slot)
                    }
                    runCatching { File(File(getRootDir(ctx), ACC_DIR_NAME), sanitizeId(removed.id)).deleteRecursively() }
                } else if (active.optString(removed.slot, "") == removed.accessoryId) {
                    active.put(removed.slot, JSONObject.NULL)
                }
                active.put("communitySlotEntries", commSlots)
                idx.put("activeAccessories", active)
                writeIndexLocked(ctx, idx)
            }
        }
        KuroEventBus.postWardrobeChanged()
        KuroEventBus.postSettingsChanged()
    }

    fun clearActiveAccessories(ctx: Context) {
        synchronized(lock) {
            val idx = readIndexLocked(ctx)
            idx.put("activeAccessories", createEmptyActiveAccessories())
            writeIndexLocked(ctx, idx)
        }
        KuroEventBus.postWardrobeChanged()
        KuroEventBus.postSettingsChanged()
    }

    fun getBridgeJson(ctx: Context, activeBreedId: String): JSONObject = synchronized(lock) {
        val idx = readIndexLocked(ctx)
        val skinsArr = idx.optJSONArray("importedSkins") ?: JSONArray()
        var activeSkinMeta: JSONObject? = null
        for (i in 0 until skinsArr.length()) {
            val o = skinsArr.optJSONObject(i) ?: continue
            if (o.optString("id") == activeBreedId) {
                activeSkinMeta = JSONObject(o.toString())
                break
            }
        }
        val activeAcc = idx.optJSONObject("activeAccessories")?.let { JSONObject(it.toString()) }
            ?: createEmptyActiveAccessories()
        JSONObject().apply {
            if (activeSkinMeta != null) {
                put("activeSkinMeta", activeSkinMeta)
                put("activeSkinPackageUrl", activeSkinMeta.optString("packageUrl", ""))
            } else {
                put("activeSkinMeta", JSONObject.NULL)
                put("activeSkinPackageUrl", JSONObject.NULL)
            }
            put("activeAccessories", activeAcc)
        }
    }
}
