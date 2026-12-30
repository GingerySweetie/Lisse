package com.gingery.wisteria.widget

data class PendingClick(
    val id: String,
    val seq: Long,
    val widgetId: Int,
    val action: String,
    val targetPosition: Int? = null,
    val targetSegment: Int? = null,
    val targetFont: Int? = null,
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
