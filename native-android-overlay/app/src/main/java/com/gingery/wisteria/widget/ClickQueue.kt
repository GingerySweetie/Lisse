package com.gingery.wisteria.widget

data class PendingClick(
    val widgetId: Int,
    val action: String,
)

/** Bounded durable click log. Rapid taps stay ordered; overflow drops the oldest. */
class ClickQueue(private val maxSize: Int = 32) {
    private val items = ArrayDeque<PendingClick>()

    @Synchronized
    fun offer(widgetId: Int, action: String): Boolean {
        if (items.size >= maxSize) items.removeFirst()
        items.addLast(PendingClick(widgetId, action))
        return true
    }

    @Synchronized
    fun drain(): List<PendingClick> {
        val out = items.toList()
        items.clear()
        return out
    }

    @Synchronized
    fun size(): Int = items.size

    @Synchronized
    fun snapshot(): List<PendingClick> = items.toList()

    @Synchronized
    fun restore(saved: List<PendingClick>) {
        items.clear()
        for (item in saved.takeLast(maxSize)) items.addLast(item)
    }
}
