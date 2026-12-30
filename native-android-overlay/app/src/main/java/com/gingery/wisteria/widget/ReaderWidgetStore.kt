package com.gingery.wisteria.widget

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

data class CatalogBook(
    val id: String,
    val title: String,
    val author: String,
    val format: String,
    val lastPosition: Int,
    val totalChars: Int,
    val updatedAt: Long,
)

data class WidgetConfig(
    val widgetId: Int,
    val bookId: String?,
    val fontSize: Int,
    val pdfSegmented: Boolean,
    val cropMargins: Boolean,
    val textStart: Int,
    val pdfSegment: Int,
)

class ReaderWidgetStore(context: Context) {
    private val app = context.applicationContext
    private val prefs: SharedPreferences =
        app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val rootDir: File = File(app.filesDir, "reader-widget").also { it.mkdirs() }
    val booksDir: File = File(rootDir, "books").also { it.mkdirs() }
    private val catalogFile = File(rootDir, "catalog.json")
    private val progressFile = File(rootDir, "progress.json")
    private val writesDir = File(rootDir, "writes").also { it.mkdirs() }

    @Synchronized
    fun catalog(): List<CatalogBook> {
        if (!catalogFile.exists()) return emptyList()
        return try {
            val arr = JSONArray(catalogFile.readText())
            buildList {
                for (i in 0 until arr.length()) {
                    val o = arr.getJSONObject(i)
                    add(
                        CatalogBook(
                            id = o.getString("id"),
                            title = o.optString("title", "未命名"),
                            author = o.optString("author", ""),
                            format = o.optString("format", "txt"),
                            lastPosition = o.optInt("lastPosition", 0),
                            totalChars = o.optInt("totalChars", 0),
                            updatedAt = o.optLong("updatedAt", 0L),
                        ),
                    )
                }
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    @Synchronized
    fun saveCatalog(books: List<CatalogBook>) {
        val arr = JSONArray()
        for (book in books) {
            arr.put(
                JSONObject()
                    .put("id", book.id)
                    .put("title", book.title)
                    .put("author", book.author)
                    .put("format", book.format)
                    .put("lastPosition", book.lastPosition)
                    .put("totalChars", book.totalChars)
                    .put("updatedAt", book.updatedAt),
            )
        }
        atomicWrite(catalogFile, arr.toString())
        val live = books.map { it.id }.toSet()
        booksDir.listFiles()?.forEach { file ->
            val id = file.name.substringBeforeLast('.')
            if (id !in live) file.delete()
        }
        val progress = progressMap().filterKeys { it in live }
        saveProgressMap(progress)
        val widgetIds = prefs.all.keys.mapNotNull { key ->
            if (key.startsWith("book_")) key.removePrefix("book_").toIntOrNull() else null
        }
        for (id in widgetIds) {
            val bound = prefs.getString("book_$id", null)
            if (bound != null && bound !in live) {
                prefs.edit().remove("book_$id").apply()
            }
        }
    }

    fun book(bookId: String): CatalogBook? = catalog().firstOrNull { it.id == bookId }

    fun widgetConfig(widgetId: Int): WidgetConfig {
        return WidgetConfig(
            widgetId = widgetId,
            bookId = prefs.getString("book_$widgetId", null),
            fontSize = prefs.getInt("font_$widgetId", 16).coerceIn(12, 28),
            pdfSegmented = prefs.getBoolean("pdfseg_$widgetId", false),
            cropMargins = prefs.getBoolean("crop_$widgetId", false),
            textStart = prefs.getInt("textstart_$widgetId", 0),
            pdfSegment = prefs.getInt("pdfsegidx_$widgetId", 0),
        )
    }

    fun saveWidgetConfig(config: WidgetConfig) {
        prefs.edit()
            .putString("book_${config.widgetId}", config.bookId)
            .putInt("font_${config.widgetId}", config.fontSize.coerceIn(12, 28))
            .putBoolean("pdfseg_${config.widgetId}", config.pdfSegmented)
            .putBoolean("crop_${config.widgetId}", config.cropMargins)
            .putInt("textstart_${config.widgetId}", config.textStart.coerceAtLeast(0))
            .putInt("pdfsegidx_${config.widgetId}", config.pdfSegment.coerceAtLeast(0))
            .apply()
    }

    fun deleteWidget(widgetId: Int) {
        prefs.edit()
            .remove("book_$widgetId")
            .remove("font_$widgetId")
            .remove("pdfseg_$widgetId")
            .remove("crop_$widgetId")
            .remove("textstart_$widgetId")
            .remove("pdfsegidx_$widgetId")
            .apply()
    }

    fun boundBookIds(): Set<String> {
        return prefs.all.keys.mapNotNull { key ->
            if (key.startsWith("book_")) prefs.getString(key, null) else null
        }.toSet()
    }

    fun widgetIdsForBook(bookId: String): List<Int> {
        return prefs.all.keys.mapNotNull { key ->
            if (!key.startsWith("book_")) return@mapNotNull null
            val id = key.removePrefix("book_").toIntOrNull() ?: return@mapNotNull null
            if (prefs.getString(key, null) == bookId) id else null
        }
    }

    @Synchronized
    fun progressMap(): MutableMap<String, BookProgress> {
        if (!progressFile.exists()) return mutableMapOf()
        return try {
            val obj = JSONObject(progressFile.readText())
            val out = mutableMapOf<String, BookProgress>()
            val keys = obj.keys()
            while (keys.hasNext()) {
                val id = keys.next()
                val row = obj.getJSONObject(id)
                out[id] = BookProgress(id, row.optInt("position", 0), row.optLong("updatedAt", 0L))
            }
            out
        } catch (_: Exception) {
            mutableMapOf()
        }
    }

    @Synchronized
    fun progress(bookId: String): BookProgress? = progressMap()[bookId]

    @Synchronized
    fun putProgress(incoming: BookProgress): BookProgress {
        val map = progressMap()
        val merged = ProgressMerge.merge(map[incoming.bookId], incoming)
        map[incoming.bookId] = merged
        saveProgressMap(map)
        return merged
    }

    @Synchronized
    fun saveProgressMap(map: Map<String, BookProgress>) {
        val obj = JSONObject()
        for ((id, row) in map) {
            obj.put(
                id,
                JSONObject().put("position", row.position).put("updatedAt", row.updatedAt),
            )
        }
        atomicWrite(progressFile, obj.toString())
    }

    fun bookFile(book: CatalogBook): File = BookCache.fileFor(booksDir, book.id, book.format)

    fun hasBookFile(book: CatalogBook): Boolean {
        val file = bookFile(book)
        return file.exists() && file.length() > 0L
    }

    fun readText(book: CatalogBook): String? {
        val file = bookFile(book)
        if (!file.exists()) return null
        return try {
            file.readText(Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    fun touch(book: CatalogBook) {
        val file = bookFile(book)
        if (file.exists()) file.setLastModified(System.currentTimeMillis())
    }

    fun beginWrite(bookId: String, format: String) {
        val tmp = File(writesDir, "$bookId.${if (format == "pdf") "pdf" else "txt"}.part")
        if (tmp.exists()) tmp.delete()
        tmp.parentFile?.mkdirs()
        tmp.writeBytes(ByteArray(0))
    }

    fun appendWrite(bookId: String, format: String, bytes: ByteArray) {
        val tmp = File(writesDir, "$bookId.${if (format == "pdf") "pdf" else "txt"}.part")
        tmp.appendBytes(bytes)
    }

    fun finishWrite(bookId: String, format: String): File {
        val ext = if (format == "pdf") "pdf" else "txt"
        val tmp = File(writesDir, "$bookId.$ext.part")
        val dest = File(booksDir, "$bookId.$ext")
        if (dest.exists()) dest.delete()
        if (!tmp.renameTo(dest)) {
            tmp.copyTo(dest, overwrite = true)
            tmp.delete()
        }
        enforceCacheLimit()
        return dest
    }

    fun dropBook(bookId: String) {
        booksDir.listFiles()?.forEach { file ->
            if (file.name.startsWith("$bookId.")) file.delete()
        }
        val map = progressMap()
        map.remove(bookId)
        saveProgressMap(map)
    }

    fun cacheEntries(): List<CacheEntry> {
        val bound = boundBookIds()
        return booksDir.listFiles()?.mapNotNull { file ->
            val id = file.name.substringBeforeLast('.')
            if (id.isBlank()) null
            else CacheEntry(id, file.length(), file.lastModified(), id in bound)
        } ?: emptyList()
    }

    fun enforceCacheLimit(maxBytes: Long = BookCache.DEFAULT_MAX_BYTES) {
        val victims = BookCache.evict(cacheEntries(), maxBytes)
        for (id in victims) {
            booksDir.listFiles()?.forEach { file ->
                if (file.name.startsWith("$id.")) file.delete()
            }
        }
    }

    fun writeBytes(bookId: String, format: String, bytes: ByteArray) {
        beginWrite(bookId, format)
        appendWrite(bookId, format, bytes)
        finishWrite(bookId, format)
    }

    private fun atomicWrite(file: File, text: String) {
        val tmp = File(file.parentFile, file.name + ".tmp")
        tmp.writeText(text)
        if (file.exists()) file.delete()
        if (!tmp.renameTo(file)) {
            file.writeText(text)
            tmp.delete()
        }
    }

    companion object {
        const val PREFS = "reader_widget"
    }
}
