package com.gingery.wisteria.widget

/** Maps a PDF reading cursor onto page + optional vertical segment. */
data class PdfCursor(
    val pageIndex: Int,
    val segmentIndex: Int,
    val segmentCount: Int,
) {
    val progressPosition: Int get() = pageIndex
}

object PdfPager {
    fun clampPage(pageIndex: Int, pageCount: Int): Int {
        if (pageCount <= 0) return 0
        return pageIndex.coerceIn(0, pageCount - 1)
    }

    fun advance(cursor: PdfCursor, pageCount: Int, delta: Int): PdfCursor {
        if (pageCount <= 0) return PdfCursor(0, 0, 1)
        var page = cursor.pageIndex
        var segment = cursor.segmentIndex
        val count = cursor.segmentCount.coerceAtLeast(1)
        var remaining = delta
        while (remaining > 0) {
            if (segment + 1 < count) {
                segment += 1
            } else if (page + 1 < pageCount) {
                page += 1
                segment = 0
            } else {
                break
            }
            remaining -= 1
        }
        while (remaining < 0) {
            if (segment > 0) {
                segment -= 1
            } else if (page > 0) {
                page -= 1
                segment = count - 1
            } else {
                break
            }
            remaining += 1
        }
        return PdfCursor(page, segment.coerceIn(0, count - 1), count)
    }
}
