package com.gingery.wisteria.widget

data class PendingClick(
    val id: String,
    val seq: Long,
    val widgetId: Int,
    val action: String,
    val targetPosition: Int? = null,
    val targetSegment: Int? = null,
    val targetFont: Int? = null,
    val targetBookId: String? = null,
    val bindingGeneration: Long? = null,
    val targetTimestamp: Long? = null,
    val retries: Int = 0,
) {
    val hasTarget: Boolean
        get() = targetPosition != null || targetFont != null
}

/**
 * Durable click log. A click records an absolute target before progress
 * changes, so crash recovery can re-apply the same target instead of
 * turning the page again.
 */
class ClickQueue(private val maxSize: Int = 32) {
    private val items = ArrayDeque<PendingClick>()
    var lastAppliedSeq: Long = 0
        private set

    @Synchronized
    fun offer(widgetId: Int, action: String, seq: Long, id: String = "$seq"): Boolean {
        if (items.size >= maxSize) items.removeFirst()
        items.addLast(PendingClick(id, seq, widgetId, action))
        return true
    }

    @Synchronized
    fun peek(): PendingClick? = items.firstOrNull()

    @Synchronized
    fun replace(updated: PendingClick) {
        val index = items.indexOfFirst { it.seq == updated.seq }
        if (index >= 0) items[index] = updated
    }

    @Synchronized
    fun ack(seq: Long) {
        if (seq > lastAppliedSeq) lastAppliedSeq = seq
        items.removeAll { it.seq <= lastAppliedSeq }
    }

    @Synchronized
    fun size(): Int = items.size

    @Synchronized
    fun snapshot(): List<PendingClick> = items.toList()

    @Synchronized
    fun restore(saved: List<PendingClick>, appliedSeq: Long) {
        items.clear()
        lastAppliedSeq = appliedSeq
        for (item in saved.takeLast(maxSize)) {
            if (item.seq > lastAppliedSeq) items.addLast(item)
        }
    }
}

object RetryPolicy {
    const val MAX_ATTEMPTS = 3

    fun delayMs(attempt: Int): Long = 400L * attempt.coerceAtLeast(1)

    fun shouldRetry(attempt: Int): Boolean = attempt < MAX_ATTEMPTS
}

/** Decide whether a planned click may still mutate widget/book state. */
object ClickReplay {
    fun stillBound(click: PendingClick, config: WidgetConfig): Boolean {
        if (click.targetBookId != null && click.targetBookId != config.bookId) return false
        if (click.bindingGeneration != null && click.bindingGeneration != config.bindingGeneration) return false
        return true
    }

    fun progressFor(click: PendingClick): BookProgress? {
        val bookId = click.targetBookId ?: return null
        val timestamp = click.targetTimestamp ?: return null
        val position = click.targetPosition ?: return null
        return BookProgress(bookId, position, timestamp)
    }
}

object ClickCommit {
    fun apply(
        planned: PendingClick,
        config: WidgetConfig,
        bookFormat: String?,
        commitState: (seq: Long, progress: BookProgress?, configs: List<WidgetConfig>) -> Boolean,
    ): String? {
        if (!ClickReplay.stillBound(planned, config)) {
            if (!commitState(planned.seq, null, emptyList())) {
                throw IllegalStateException("click ack failed")
            }
            return null
        }
        val bookId = planned.targetBookId ?: config.bookId
        val configs = mutableListOf<WidgetConfig>()
        var progress: BookProgress? = null
        if (planned.targetFont != null) {
            configs.add(config.copy(fontSize = planned.targetFont))
        } else if (!bookId.isNullOrBlank() && planned.targetPosition != null) {
            progress = ClickReplay.progressFor(planned)
            if (bookFormat == "pdf") {
                configs.add(config.copy(pdfSegment = planned.targetSegment ?: 0))
            } else {
                configs.add(config.copy(textStart = planned.targetPosition))
            }
        }
        if (!commitState(planned.seq, progress, configs)) {
            throw IllegalStateException("click commit failed")
        }
        return bookId
    }
}
