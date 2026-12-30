package com.gingery.wisteria.widget

import java.io.File

data class CacheEntry(
    val bookId: String,
    val bytes: Long,
    val lastAccess: Long,
    val bound: Boolean,
)

object BookCache {
    const val DEFAULT_MAX_BYTES: Long = 96L * 1024L * 1024L

    fun evict(
        entries: List<CacheEntry>,
        maxBytes: Long = DEFAULT_MAX_BYTES,
    ): List<String> {
        var total = entries.sumOf { it.bytes }
        if (total <= maxBytes) return emptyList()
        val victims = mutableListOf<String>()
        val ordered = entries.sortedWith(
            compareBy<CacheEntry> { it.bound }.thenBy { it.lastAccess },
        )
        for (entry in ordered) {
            if (total <= maxBytes) break
            victims.add(entry.bookId)
            total -= entry.bytes
        }
        return victims
    }

    fun fileFor(dir: File, bookId: String, format: String): File {
        val ext = if (format == "pdf") "pdf" else "txt"
        return File(dir, "$bookId.$ext")
    }
}
