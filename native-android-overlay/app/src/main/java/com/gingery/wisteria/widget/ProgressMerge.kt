package com.gingery.wisteria.widget

/** Last-write-wins merge for a book's reading position. */
data class BookProgress(
    val bookId: String,
    val position: Int,
    val updatedAt: Long,
)

object ProgressMerge {
    fun merge(local: BookProgress?, incoming: BookProgress): BookProgress {
        if (local == null) return incoming.copy(position = incoming.position.coerceAtLeast(0))
        if (incoming.updatedAt > local.updatedAt) {
            return incoming.copy(position = incoming.position.coerceAtLeast(0))
        }
        if (incoming.updatedAt < local.updatedAt) return local
        // Same timestamp: keep the farther position so a stale equal clock
        // cannot rewind a page turn that already landed.
        return if (incoming.position >= local.position) {
            incoming.copy(position = incoming.position.coerceAtLeast(0))
        } else {
            local
        }
    }

    fun clamp(position: Int, maxPosition: Int): Int {
        if (maxPosition < 0) return 0
        return position.coerceIn(0, maxPosition)
    }
}
