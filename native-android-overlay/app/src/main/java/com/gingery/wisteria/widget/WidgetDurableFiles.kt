package com.gingery.wisteria.widget

import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * File-backed widget state. Clicks, progress, and per-widget config share one
 * directory so JVM tests can reload after a simulated crash.
 */
class WidgetDurableFiles(rootDir: File) {
    val root: File = rootDir.also { it.mkdirs() }
    private val clicksFile = File(root, "clicks.json")
    private val progressFile = File(root, "progress.json")
    private val widgetsFile = File(root, "widgets.json")
    private val lock = Any()

    fun enqueue(widgetId: Int, action: String): PendingClick = synchronized(lock) {
        val state = readClicks()
        val seq = state.seq + 1L
        val click = PendingClick(id = "$seq", seq = seq, widgetId = widgetId, action = action)
        val items = state.items.toMutableList()
        if (items.size >= 32) items.removeAt(0)
        items.add(click)
        writeClicks(ClickFile(seq, state.applied, items))
        click
    }

    fun peek(): PendingClick? = synchronized(lock) { readClicks().items.firstOrNull() }

    fun save(updated: PendingClick) = synchronized(lock) {
        val state = readClicks()
        val items = state.items.map { if (it.seq == updated.seq) updated else it }
        writeClicks(state.copy(items = items))
    }

    fun ack(seq: Long) = synchronized(lock) {
        val state = readClicks()
        val applied = maxOf(state.applied, seq)
        writeClicks(ClickFile(state.seq, applied, state.items.filter { it.seq > applied }))
    }

    fun snapshot(): List<PendingClick> = synchronized(lock) { readClicks().items }

    fun lastAppliedSeq(): Long = synchronized(lock) { readClicks().applied }

    fun progress(bookId: String): BookProgress? = synchronized(lock) { readProgress()[bookId] }

    fun progressMap(): MutableMap<String, BookProgress> = synchronized(lock) { readProgress() }

    fun putProgress(incoming: BookProgress): BookProgress = synchronized(lock) {
        val map = readProgress()
        val merged = ProgressMerge.merge(map[incoming.bookId], incoming)
        map[incoming.bookId] = merged
        writeProgress(map)
        merged
    }

    fun saveProgressMap(map: Map<String, BookProgress>) = synchronized(lock) { writeProgress(map) }

    fun widget(widgetId: Int): WidgetConfig? = synchronized(lock) { readWidgets()[widgetId] }

    fun widgets(): Map<Int, WidgetConfig> = synchronized(lock) { readWidgets() }

    fun saveWidget(config: WidgetConfig) = synchronized(lock) {
        val map = readWidgets().toMutableMap()
        val previous = map[config.widgetId]
        val generation = when {
            previous == null -> maxOf(1L, config.bindingGeneration)
            previous.bookId != config.bookId -> previous.bindingGeneration + 1L
            else -> previous.bindingGeneration.coerceAtLeast(config.bindingGeneration)
        }
        map[config.widgetId] = config.copy(
            fontSize = config.fontSize.coerceIn(12, 28),
            textStart = config.textStart.coerceAtLeast(0),
            pdfSegment = config.pdfSegment.coerceAtLeast(0),
            bindingGeneration = generation,
        )
        writeWidgets(map)
    }

    fun deleteWidget(widgetId: Int) = synchronized(lock) {
        val map = readWidgets().toMutableMap()
        map.remove(widgetId)
        writeWidgets(map)
    }

    fun dropMissingBooks(live: Set<String>) = synchronized(lock) {
        val widgets = readWidgets().mapValues { (_, config) ->
            if (config.bookId != null && config.bookId !in live) config.copy(bookId = null) else config
        }
        writeWidgets(widgets)
        writeProgress(readProgress().filterKeys { it in live })
    }

    /**
     * Write progress and widget config, then ack. Returns false if any durable
     * write fails so the caller can leave the click queued.
     */
    fun commitClickState(
        seq: Long,
        progress: BookProgress?,
        configs: List<WidgetConfig>,
    ): Boolean = synchronized(lock) {
        try {
            if (progress != null) {
                val map = readProgress()
                map[progress.bookId] = ProgressMerge.merge(map[progress.bookId], progress)
                writeProgress(map)
            }
            if (configs.isNotEmpty()) {
                val map = readWidgets().toMutableMap()
                for (config in configs) {
                    val previous = map[config.widgetId]
                    val generation = previous?.bindingGeneration ?: config.bindingGeneration
                    map[config.widgetId] = config.copy(
                        fontSize = config.fontSize.coerceIn(12, 28),
                        textStart = config.textStart.coerceAtLeast(0),
                        pdfSegment = config.pdfSegment.coerceAtLeast(0),
                        bindingGeneration = generation,
                    )
                }
                writeWidgets(map)
            }
            val state = readClicks()
            val applied = maxOf(state.applied, seq)
            writeClicks(ClickFile(state.seq, applied, state.items.filter { it.seq > applied }))
            true
        } catch (_: Exception) {
            false
        }
    }

    /** Persist applied progress/config without acking, to simulate a crash. */
    fun applyWithoutAck(progress: BookProgress?, configs: List<WidgetConfig>) = synchronized(lock) {
        if (progress != null) {
            val map = readProgress()
            map[progress.bookId] = ProgressMerge.merge(map[progress.bookId], progress)
            writeProgress(map)
        }
        if (configs.isNotEmpty()) {
            val map = readWidgets().toMutableMap()
            for (config in configs) map[config.widgetId] = config
            writeWidgets(map)
        }
    }

    private fun readClicks(): ClickFile {
        val raw = FileAtomic.read(clicksFile) ?: return ClickFile(0, 0, emptyList())
        return try {
            val trimmed = raw.trim()
            if (trimmed.startsWith("[")) {
                val items = parseClickArray(JSONArray(trimmed))
                ClickFile(items.maxOfOrNull { it.seq } ?: 0L, 0, items)
            } else {
                val obj = JSONObject(trimmed)
                ClickFile(
                    seq = obj.optLong("seq", 0L),
                    applied = obj.optLong("applied", 0L),
                    items = parseClickArray(obj.optJSONArray("items") ?: JSONArray()),
                )
            }
        } catch (_: Exception) {
            ClickFile(0, 0, emptyList())
        }
    }

    private fun parseClickArray(arr: JSONArray): List<PendingClick> = buildList {
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            val seq = o.optLong("seq", (i + 1).toLong())
            add(
                PendingClick(
                    id = o.optString("id", "$seq"),
                    seq = seq,
                    widgetId = o.getInt("widgetId"),
                    action = o.getString("action"),
                    targetPosition = if (o.has("targetPosition")) o.getInt("targetPosition") else null,
                    targetSegment = if (o.has("targetSegment")) o.getInt("targetSegment") else null,
                    targetFont = if (o.has("targetFont")) o.getInt("targetFont") else null,
                    targetBookId = if (o.has("targetBookId")) o.getString("targetBookId") else null,
                    bindingGeneration = if (o.has("bindingGeneration")) o.getLong("bindingGeneration") else null,
                    targetTimestamp = if (o.has("targetTimestamp")) o.getLong("targetTimestamp") else null,
                    retries = o.optInt("retries", 0),
                ),
            )
        }
    }

    private fun writeClicks(state: ClickFile) {
        val arr = JSONArray()
        for (click in state.items.takeLast(32)) {
            val row = JSONObject()
                .put("id", click.id)
                .put("seq", click.seq)
                .put("widgetId", click.widgetId)
                .put("action", click.action)
                .put("retries", click.retries)
            if (click.targetPosition != null) row.put("targetPosition", click.targetPosition)
            if (click.targetSegment != null) row.put("targetSegment", click.targetSegment)
            if (click.targetFont != null) row.put("targetFont", click.targetFont)
            if (click.targetBookId != null) row.put("targetBookId", click.targetBookId)
            if (click.bindingGeneration != null) row.put("bindingGeneration", click.bindingGeneration)
            if (click.targetTimestamp != null) row.put("targetTimestamp", click.targetTimestamp)
            arr.put(row)
        }
        FileAtomic.write(
            clicksFile,
            JSONObject()
                .put("seq", state.seq)
                .put("applied", state.applied)
                .put("items", arr)
                .toString(),
        )
    }

    private fun readProgress(): MutableMap<String, BookProgress> {
        val raw = FileAtomic.read(progressFile) ?: return mutableMapOf()
        return try {
            val obj = JSONObject(raw)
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

    private fun writeProgress(map: Map<String, BookProgress>) {
        val obj = JSONObject()
        for ((id, row) in map) {
            obj.put(id, JSONObject().put("position", row.position).put("updatedAt", row.updatedAt))
        }
        FileAtomic.write(progressFile, obj.toString())
    }

    private fun readWidgets(): Map<Int, WidgetConfig> {
        val raw = FileAtomic.read(widgetsFile) ?: return emptyMap()
        return try {
            val obj = JSONObject(raw)
            val out = mutableMapOf<Int, WidgetConfig>()
            val keys = obj.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val id = key.toIntOrNull() ?: continue
                val row = obj.getJSONObject(key)
                out[id] = WidgetConfig(
                    widgetId = id,
                    bookId = if (row.has("bookId") && !row.isNull("bookId")) row.getString("bookId") else null,
                    fontSize = row.optInt("fontSize", 16).coerceIn(12, 28),
                    pdfSegmented = row.optBoolean("pdfSegmented", false),
                    cropMargins = row.optBoolean("cropMargins", false),
                    textStart = row.optInt("textStart", 0),
                    pdfSegment = row.optInt("pdfSegment", 0),
                    bindingGeneration = row.optLong("bindingGeneration", 0L),
                )
            }
            out
        } catch (_: Exception) {
            emptyMap()
        }
    }

    private fun writeWidgets(map: Map<Int, WidgetConfig>) {
        val obj = JSONObject()
        for ((id, config) in map) {
            obj.put(
                id.toString(),
                JSONObject()
                    .put("bookId", config.bookId)
                    .put("fontSize", config.fontSize)
                    .put("pdfSegmented", config.pdfSegmented)
                    .put("cropMargins", config.cropMargins)
                    .put("textStart", config.textStart)
                    .put("pdfSegment", config.pdfSegment)
                    .put("bindingGeneration", config.bindingGeneration),
            )
        }
        FileAtomic.write(widgetsFile, obj.toString())
    }

    private data class ClickFile(
        val seq: Long,
        val applied: Long,
        val items: List<PendingClick>,
    )
}
