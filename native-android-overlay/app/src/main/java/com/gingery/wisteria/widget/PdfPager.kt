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

    fun clamp(
        cursor: PdfCursor,
        pageCount: Int,
        segmentsForPage: (Int) -> Int,
    ): PdfCursor {
        val page = clampPage(cursor.pageIndex, pageCount)
        val count = segmentsForPage(page).coerceAtLeast(1)
        return PdfCursor(page, cursor.segmentIndex.coerceIn(0, count - 1), count)
    }

    fun advance(
        cursor: PdfCursor,
        pageCount: Int,
        delta: Int,
        segmentsForPage: (Int) -> Int = { cursor.segmentCount },
    ): PdfCursor {
        if (pageCount <= 0) return PdfCursor(0, 0, 1)
        var page = clampPage(cursor.pageIndex, pageCount)
        var count = segmentsForPage(page).coerceAtLeast(1)
        var segment = cursor.segmentIndex.coerceIn(0, count - 1)
        var remaining = delta
        while (remaining > 0) {
            if (segment + 1 < count) {
                segment += 1
            } else if (page + 1 < pageCount) {
                page += 1
                count = segmentsForPage(page).coerceAtLeast(1)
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
                count = segmentsForPage(page).coerceAtLeast(1)
                segment = count - 1
            } else {
                break
            }
            remaining += 1
        }
        return PdfCursor(page, segment.coerceIn(0, count - 1), count)
    }
}
