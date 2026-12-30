package com.gingery.wisteria.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReaderWidgetLogicTest {
    @Test
    fun progressMergePrefersNewerWrite() {
        val older = BookProgress("b", 10, 100)
        val newer = BookProgress("b", 40, 200)
        assertEquals(40, ProgressMerge.merge(older, newer).position)
        assertEquals(40, ProgressMerge.merge(newer, older).position)
    }

    @Test
    fun progressMergeKeepsFartherPositionWhenClocksMatch() {
        val a = BookProgress("b", 8, 50)
        val b = BookProgress("b", 3, 50)
        assertEquals(8, ProgressMerge.merge(a, b).position)
    }

    @Test
    fun textPaginatorAdvancesAndRewindsWithoutSkippingOffsets() {
        val text = "第一行文字比较长需要折行。\n第二段还有更多内容用来翻页。"
        val width = 80
        val height = 40
        val font = 16f
        val line = 20f
        val first = TextPaginator.pageAt(text, 0, width, height, font, line)
        assertEquals(0, first.start)
        assertTrue(first.end > first.start)
        val next = TextPaginator.nextPageStart(text, first.start, width, height, font, line)
        assertTrue(next >= first.end || next == first.start)
        val back = TextPaginator.previousPageStart(text, next, width, height, font, line)
        assertEquals(first.start, back)
        val mid = (first.start + first.end) / 2
        assertEquals(first.start, TextPaginator.pageStartForOffset(text, mid, width, height, font, line))
    }

    @Test
    fun textPaginatorKeepsOriginalOffsetsAfterDisplayCleanup() {
        val slice = "# 标题\n**正文**"
        assertEquals("标题\n正文", TextPaginator.displayText(slice))
        val page = TextPaginator.pageAt(slice, 0, 200, 200, 16f, 22f)
        assertEquals(0, page.start)
        assertEquals(slice.length, page.end)
    }

    @Test
    fun cropFindsContentInsideWhiteMargins() {
        val w = 16
        val h = 16
        val white = 0xffffffff.toInt()
        val ink = 0xff202020.toInt()
        val pixels = IntArray(w * h) { white }
        for (y in 5..10) {
            for (x in 5..10) {
                pixels[y * w + x] = ink
            }
        }
        val bounds = BitmapCrop.contentBounds(pixels, w, h)
        assertTrue(bounds.left <= 5)
        assertTrue(bounds.top <= 5)
        assertTrue(bounds.right >= 11)
        assertTrue(bounds.bottom >= 11)
        assertTrue(bounds.width < w)
        assertTrue(bounds.height < h)
    }

    @Test
    fun segmentedPdfWalksSlicesThenPages() {
        val start = PdfCursor(0, 0, 2)
        val mid = PdfPager.advance(start, 3, 1)
        assertEquals(0, mid.pageIndex)
        assertEquals(1, mid.segmentIndex)
        val nextPage = PdfPager.advance(mid, 3, 1)
        assertEquals(1, nextPage.pageIndex)
        assertEquals(0, nextPage.segmentIndex)
        val back = PdfPager.advance(nextPage, 3, -1)
        assertEquals(0, back.pageIndex)
        assertEquals(1, back.segmentIndex)
    }

    @Test
    fun cacheEvictsUnboundOldestFirstAndHonorsLimit() {
        val entries = listOf(
            CacheEntry("bound", 40, 1, true),
            CacheEntry("old", 40, 2, false),
            CacheEntry("new", 40, 9, false),
        )
        val victims = BookCache.evict(entries, 80)
        assertEquals(listOf("old"), victims)
        assertTrue(BookCache.evict(entries, 200).isEmpty())
    }

    @Test
    fun staleRenderTokenIsRejectedAfterRapidTurns() {
        val gate = RenderGeneration()
        val first = gate.next(7)
        val second = gate.next(7)
        assertFalse(gate.isCurrent(7, first))
        assertTrue(gate.isCurrent(7, second))
        gate.drop(7)
        assertFalse(gate.isCurrent(7, second))
    }
}
