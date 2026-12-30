package com.gingery.wisteria.widget

data class PendingClick(
    val id: String,
    val seq: Long,
    val widgetId: Int,
    val action: String,
)

/**
 * Bounded durable click log. Clicks stay until [ack] so a process death
 * between dequeue and apply can replay them. [lastAppliedSeq] makes replay
 * skip operations that already landed.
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
    fun peek(): PendingClick? = items.firstOrNull { it.seq > lastAppliedSeq }

    @Synchronized
    fun ack(seq: Long) {
        if (seq > lastAppliedSeq) lastAppliedSeq = seq
        while (items.isNotEmpty() && items.first().seq <= lastAppliedSeq) {
            items.removeFirst()
        }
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

    /** Simulate a crash after dequeue/apply started but before ack. */
    @Synchronized
    fun crashAfterPeek(): PendingClick? = peek()
}
