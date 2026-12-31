package com.gingery.wisteria.widget

import android.content.Context
import android.content.SharedPreferences
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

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
    val bindingGeneration: Long = 0,
)

data class CacheState(
    val bookId: String,
    val revision: String,
    val bytes: Long,
    val tooLarge: Boolean,
)

class ReaderWidgetStore(context: Context) {
    private val app = context.applicationContext
    private val prefs: SharedPreferences =
        app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val rootDir: File = File(app.filesDir, "reader-widget").also { it.mkdirs() }
    val booksDir: File = File(rootDir, "books").also { it.mkdirs() }
    private val catalogFile = File(rootDir, "catalog.json")
    private val writesDir = File(rootDir, "writes").also { it.mkdirs() }
    private val durable = WidgetDurableFiles(rootDir)

    fun enqueueClick(widgetId: Int, action: String): Boolean = locked {
        durable.enqueue(widgetId, action)
        true
    }

    fun peekClick(): PendingClick? = locked { durable.peek() }

    fun saveClick(updated: PendingClick) = locked { durable.save(updated) }

    fun ackClick(seq: Long) = locked { durable.ack(seq) }

    fun commitClickState(
        seq: Long,
        progress: BookProgress?,
        configs: List<WidgetConfig>,
    ): Boolean = locked {
        val committed = durable.commitClickState(seq, progress, configs)
        if (!committed) return@locked false
        val editor = prefs.edit()
        for (config in configs) {
            val stored = durable.widget(config.widgetId) ?: config
            editor
                .putString("book_${stored.widgetId}", stored.bookId)
                .putInt("font_${stored.widgetId}", stored.fontSize.coerceIn(12, 28))
                .putBoolean("pdfseg_${stored.widgetId}", stored.pdfSegmented)
                .putBoolean("crop_${stored.widgetId}", stored.cropMargins)
                .putInt("textstart_${stored.widgetId}", stored.textStart.coerceAtLeast(0))
                .putInt("pdfsegidx_${stored.widgetId}", stored.pdfSegment.coerceAtLeast(0))
                .putLong("bindgen_${stored.widgetId}", stored.bindingGeneration)
        }
        editor.commit()
        true
    }

    fun catalog(): List<CatalogBook> = locked { readCatalog() }

    fun saveCatalog(books: List<CatalogBook>) = locked {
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
            val id = bookIdFromCacheName(file.name)
            if (id !in live) file.delete()
        }
        writesDir.listFiles()?.forEach { file ->
            val id = file.name.substringBefore('.')
            if (id !in live) file.delete()
        }
        durable.dropMissingBooks(live)
        val widgetIds = (durable.widgets().keys + prefs.all.keys.mapNotNull { key ->
            if (key.startsWith("book_")) key.removePrefix("book_").toIntOrNull() else null
        }).toSet()
        val editor = prefs.edit()
        for (id in widgetIds) {
            val bound = durable.widget(id)?.bookId ?: prefs.getString("book_$id", null)
            if (bound != null && bound !in live) {
                editor.remove("book_$id")
            }
        }
        editor.commit()
    }

    fun book(bookId: String): CatalogBook? = catalog().firstOrNull { it.id == bookId }

    fun widgetConfig(widgetId: Int): WidgetConfig = locked {
        durable.widget(widgetId) ?: migratePrefsWidget(widgetId)
    }

    fun saveWidgetConfig(config: WidgetConfig) = locked {
        durable.saveWidget(config)
        val stored = durable.widget(config.widgetId) ?: config
        prefs.edit()
            .putString("book_${stored.widgetId}", stored.bookId)
            .putInt("font_${stored.widgetId}", stored.fontSize.coerceIn(12, 28))
            .putBoolean("pdfseg_${stored.widgetId}", stored.pdfSegmented)
            .putBoolean("crop_${stored.widgetId}", stored.cropMargins)
            .putInt("textstart_${stored.widgetId}", stored.textStart.coerceAtLeast(0))
            .putInt("pdfsegidx_${stored.widgetId}", stored.pdfSegment.coerceAtLeast(0))
            .putLong("bindgen_${stored.widgetId}", stored.bindingGeneration)
            .commit()
    }

    fun deleteWidget(widgetId: Int) = locked {
        durable.deleteWidget(widgetId)
        prefs.edit()
            .remove("book_$widgetId")
            .remove("font_$widgetId")
            .remove("pdfseg_$widgetId")
            .remove("crop_$widgetId")
            .remove("textstart_$widgetId")
            .remove("pdfsegidx_$widgetId")
            .remove("bindgen_$widgetId")
            .commit()
    }

    fun boundBookIds(): Set<String> = locked {
        val fromFiles = durable.widgets().values.mapNotNull { it.bookId }.toSet()
        if (fromFiles.isNotEmpty()) return@locked fromFiles
        prefs.all.keys.mapNotNull { key ->
            if (key.startsWith("book_")) prefs.getString(key, null) else null
        }.toSet()
    }

    fun widgetIdsForBook(bookId: String): List<Int> = locked {
        val fromFiles = durable.widgets().filterValues { it.bookId == bookId }.keys.toList()
        if (fromFiles.isNotEmpty() || durable.widgets().isNotEmpty()) return@locked fromFiles
        prefs.all.keys.mapNotNull { key ->
            if (!key.startsWith("book_")) return@mapNotNull null
            val id = key.removePrefix("book_").toIntOrNull() ?: return@mapNotNull null
            if (prefs.getString(key, null) == bookId) id else null
        }
    }

    fun progressMap(): MutableMap<String, BookProgress> = locked { durable.progressMap() }

    fun progress(bookId: String): BookProgress? = locked { durable.progress(bookId) }

    fun putProgress(incoming: BookProgress): BookProgress = locked { durable.putProgress(incoming) }

    fun saveProgressMap(map: Map<String, BookProgress>) = locked { durable.saveProgressMap(map) }

    fun bookFile(book: CatalogBook): File = BookCache.fileFor(booksDir, book.id, book.format)

    fun hasBookFile(book: CatalogBook): Boolean = locked {
        val file = bookFile(book)
        file.exists() && file.length() > 0L && !tooLargeFile(book.id).exists()
    }

    fun isTooLarge(bookId: String): Boolean = locked { tooLargeFile(bookId).exists() }

    fun readText(book: CatalogBook): String? = locked {
        val file = bookFile(book)
        if (!file.exists()) return@locked null
        try {
            file.readText(Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    fun touch(book: CatalogBook) = locked {
        val file = bookFile(book)
        if (file.exists()) file.setLastModified(System.currentTimeMillis())
    }

    fun cacheState(): List<CacheState> = locked {
        val ids = (booksDir.listFiles()?.map { it.name.substringBeforeLast('.') } ?: emptyList())
            .filter { it.isNotBlank() }
            .toSet() + boundBookIdsUnlocked()
        ids.map { id ->
            val rev = revisionFile(id).takeIf { it.exists() }?.readText()?.trim().orEmpty()
            val bytes = booksDir.listFiles()?.filter { it.name.startsWith("$id.") }?.sumOf { it.length() } ?: 0L
            CacheState(id, rev, bytes, tooLargeFile(id).exists())
        }
    }

    fun beginWrite(bookId: String, format: String, revision: String, expectedBytes: Long): String = locked {
        if (expectedBytes > MAX_BOOK_BYTES) {
            markTooLarge(bookId)
            throw IllegalArgumentException("book too large")
        }
        abortSessionsFor(bookId)
        val session = UUID.randomUUID().toString()
        val tmp = sessionFile(session)
        tmp.parentFile?.mkdirs()
        tmp.writeBytes(ByteArray(0))
        sessions[session] = WriteSession(bookId, format, revision, tmp, 0L)
        session
    }

    fun appendWrite(sessionId: String, bytes: ByteArray) = locked {
        val session = sessions[sessionId] ?: throw IllegalStateException("unknown write session")
        if (session.written + bytes.size > MAX_BOOK_BYTES) {
            abortSession(sessionId)
            markTooLarge(session.bookId)
            throw IllegalArgumentException("book too large")
        }
        session.file.appendBytes(bytes)
        session.written += bytes.size
        enforceCacheLimitUnlocked()
    }

    fun finishWrite(sessionId: String): File = locked {
        val session = sessions.remove(sessionId) ?: throw IllegalStateException("unknown write session")
        val dest = File(booksDir, "${session.bookId}.${if (session.format == "pdf") "pdf" else "txt"}")
        atomicReplace(session.file, dest)
        atomicWrite(revisionFile(session.bookId), session.revision)
        tooLargeFile(session.bookId).delete()
        enforceCacheLimitUnlocked()
        dest
    }

    fun abortWrite(sessionId: String) = locked { abortSession(sessionId) }

    fun dropBook(bookId: String) = locked {
        abortSessionsFor(bookId)
        booksDir.listFiles()?.forEach { file ->
            if (file.name.startsWith("$bookId.")) file.delete()
        }
        val map = durable.progressMap()
        map.remove(bookId)
        durable.saveProgressMap(map)
    }

    fun cacheEntries(): List<CacheEntry> = locked { cacheEntriesUnlocked() }

    fun enforceCacheLimit(maxBytes: Long = BookCache.DEFAULT_MAX_BYTES) = locked {
        enforceCacheLimitUnlocked(maxBytes)
    }

    private fun readCatalog(): List<CatalogBook> {
        if (!catalogFile.exists()) return emptyList()
        return try {
            val arr = JSONArray(readAtomic(catalogFile))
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

    private fun migratePrefsWidget(widgetId: Int): WidgetConfig {
        val config = WidgetConfig(
            widgetId = widgetId,
            bookId = prefs.getString("book_$widgetId", null),
            fontSize = prefs.getInt("font_$widgetId", 16).coerceIn(12, 28),
            pdfSegmented = prefs.getBoolean("pdfseg_$widgetId", false),
            cropMargins = prefs.getBoolean("crop_$widgetId", false),
            textStart = prefs.getInt("textstart_$widgetId", 0),
            pdfSegment = prefs.getInt("pdfsegidx_$widgetId", 0),
            bindingGeneration = prefs.getLong("bindgen_$widgetId", 0L),
        )
        if (config.bookId != null || prefs.contains("font_$widgetId")) {
            durable.saveWidget(config)
            return durable.widget(widgetId) ?: config
        }
        return config
    }

    private fun boundBookIdsUnlocked(): Set<String> {
        val fromFiles = durable.widgets().values.mapNotNull { it.bookId }.toSet()
        if (fromFiles.isNotEmpty() || durable.widgets().isNotEmpty()) return fromFiles
        return prefs.all.keys.mapNotNull { key ->
            if (key.startsWith("book_")) prefs.getString(key, null) else null
        }.toSet()
    }

    private fun cacheEntriesUnlocked(): List<CacheEntry> {
        val bound = boundBookIdsUnlocked()
        val files = (booksDir.listFiles()?.toList() ?: emptyList()) +
            (writesDir.listFiles()?.toList() ?: emptyList())
        return files.mapNotNull { file ->
            val bookId = sessions.values.firstOrNull { it.file == file }?.bookId
                ?: bookIdFromCacheName(file.name)
            if (bookId.isBlank()) null
            else CacheEntry(bookId, file.length(), file.lastModified(), bookId in bound)
        }
    }

    private fun enforceCacheLimitUnlocked(maxBytes: Long = BookCache.DEFAULT_MAX_BYTES) {
        val victims = BookCache.evict(cacheEntriesUnlocked(), maxBytes)
        for (id in victims) {
            abortSessionsFor(id)
            booksDir.listFiles()?.forEach { file ->
                if (file.name.startsWith("$id.")) file.delete()
            }
        }
    }

    private fun abortSessionsFor(bookId: String) {
        sessions.filterValues { it.bookId == bookId }.keys.toList().forEach { abortSession(it) }
    }

    private fun abortSession(sessionId: String) {
        sessions.remove(sessionId)?.file?.delete()
    }

    private fun bookIdFromCacheName(name: String): String {
        return name
            .removeSuffix(".too-large")
            .removeSuffix(".rev")
            .substringBeforeLast('.')
    }

    private fun sessionFile(session: String) = File(writesDir, "$session.part")
    private fun revisionFile(bookId: String) = File(booksDir, "$bookId.rev")
    private fun tooLargeFile(bookId: String) = File(booksDir, "$bookId.too-large")

    private fun markTooLarge(bookId: String) {
        tooLargeFile(bookId).writeText("1")
        booksDir.listFiles()?.forEach { file ->
            if (file.name.startsWith("$bookId.") && !file.name.endsWith(".too-large")) file.delete()
        }
    }

    private fun atomicWrite(file: File, text: String) {
        val atomic = AtomicFile(file)
        val stream = atomic.startWrite()
        try {
            stream.write(text.toByteArray(Charsets.UTF_8))
            atomic.finishWrite(stream)
        } catch (err: Exception) {
            atomic.failWrite(stream)
            throw err
        }
    }

    private fun readAtomic(file: File): String {
        return AtomicFile(file).openRead().bufferedReader().use { it.readText() }
    }

    private fun atomicReplace(tmp: File, dest: File) {
        val atomic = AtomicFile(dest)
        val stream = atomic.startWrite()
        try {
            tmp.inputStream().use { input -> input.copyTo(stream) }
            atomic.finishWrite(stream)
        } catch (err: Exception) {
            atomic.failWrite(stream)
            throw err
        } finally {
            tmp.delete()
        }
    }

    private data class WriteSession(
        val bookId: String,
        val format: String,
        val revision: String,
        val file: File,
        var written: Long,
    )

    companion object {
        const val PREFS = "reader_widget"
        const val MAX_BOOK_BYTES = BookCache.DEFAULT_MAX_BYTES
        private val LOCK = Any()
        private val sessions = mutableMapOf<String, WriteSession>()

        private fun <T> locked(block: () -> T): T = synchronized(LOCK, block)
    }
}
