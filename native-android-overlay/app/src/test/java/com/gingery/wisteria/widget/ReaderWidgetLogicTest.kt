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
        val reused = gate.next(7)
        assertTrue(reused > second)
        assertFalse(gate.isCurrent(7, second))
        assertTrue(gate.isCurrent(7, reused))
    }

    @Test
    fun pdfSegmentCountUsesWidthFitHeightNotRawBitmap() {
        // Tall page fitted to a short viewport needs multiple segments.
        val count = PdfLayout.segmentCount(
            pageWidth = 600,
            pageHeight = 1800,
            viewportWidth = 300,
            viewportHeight = 300,
            segmented = true,
        )
        // width-fit scale 0.5 → displayed height 900 → 3 segments of 300.
        assertEquals(3, count)
        val rawWouldBe = BitmapCrop.segmentCount(1800, 300, true)
        assertTrue(rawWouldBe > count)
    }

    @Test
    fun cappedViewportStaysWithinRemoteViewsBudget() {
        val size = PdfLayout.cappedViewport(2000, 2000)
        assertTrue(size.width <= PdfLayout.MAX_BITMAP_SIDE)
        assertTrue(size.height <= PdfLayout.MAX_BITMAP_SIDE)
        assertTrue(size.width * size.height * 2 <= PdfLayout.MAX_BITMAP_BYTES)
        val source = PdfLayout.sourceBitmapSize(4000, 8000, 400)
        assertTrue(source.width * source.height * 4 <= PdfLayout.MAX_BITMAP_BYTES * 2)
    }

    @Test
    fun nearFullscreenPdfRetainsMoreResolutionWithinBudget() {
        val size = PdfLayout.cappedViewport(1080, 1800)
        assertTrue(size.width > 720)
        assertTrue(size.height > 1200)
        assertTrue(size.width * size.height * 2 <= PdfLayout.MAX_BITMAP_BYTES)
        assertTrue(kotlin.math.abs(size.width.toFloat() / size.height - 0.6f) < 0.01f)
        assertEquals(PdfLayout.Size(320, 480), PdfLayout.cappedViewport(320, 480))
    }

    @Test
    fun pdfPagerBackwardUsesPreviousPageSegmentCount() {
        val segments = mapOf(0 to 2, 1 to 4, 2 to 1)
        val start = PdfCursor(1, 0, 4)
        val back = PdfPager.advance(start, 3, -1) { segments[it] ?: 1 }
        assertEquals(0, back.pageIndex)
        assertEquals(1, back.segmentIndex)
        assertEquals(2, back.segmentCount)
        val clamped = PdfPager.clamp(PdfCursor(1, 9, 4), 3) { segments[it] ?: 1 }
        assertEquals(3, clamped.segmentIndex)
    }

    @Test
    fun rapidGenerationBumpsSerializeLatestRender() {
        val gate = RenderGeneration()
        val tokens = (1..20).map { gate.next(3) }
        assertTrue(gate.isCurrent(3, tokens.last()))
        for (token in tokens.dropLast(1)) {
            assertFalse(gate.isCurrent(3, token))
        }
    }

    @Test
    fun clickQueueKeepsRapidTapsOrderedAndBoundsOverflow() {
        val queue = ClickQueue(3)
        queue.offer(1, "NEXT", 1)
        queue.offer(1, "NEXT", 2)
        queue.offer(2, "PREV", 3)
        queue.offer(2, "NEXT", 4)
        assertEquals(3, queue.size())
        val remaining = queue.snapshot()
        assertEquals(listOf(1 to "NEXT", 2 to "PREV", 2 to "NEXT"), remaining.map { it.widgetId to it.action })
        val first = queue.peek()
        assertEquals("NEXT", first?.action)
        assertEquals(3, queue.size())
        queue.ack(first!!.seq)
        assertEquals(2, queue.size())
        assertEquals("PREV", queue.peek()?.action)
    }

    @Test
    fun crashAfterApplyBeforeAckReplaysAbsoluteTargetOnly() {
        val queue = ClickQueue()
        queue.offer(7, "NEXT", 1)
        val planned = queue.peek()!!.copy(targetPosition = 4, targetSegment = 1)
        queue.replace(planned)
        // Crash after the absolute target is applied, before ack.
        val recovered = ClickQueue()
        recovered.restore(queue.snapshot(), 0)
        val replay = recovered.peek()
        assertEquals(4, replay?.targetPosition)
        assertEquals(1, replay?.targetSegment)
        recovered.ack(replay!!.seq)
        assertEquals(0, recovered.size())
        assertEquals(1, recovered.lastAppliedSeq)
    }

    @Test
    fun persistentClickExceptionStopsAfterBoundedRetries() {
        var attempts = 0
        var retries = 0
        while (RetryPolicy.shouldRetry(retries)) {
            attempts += 1
            retries += 1
        }
        assertEquals(RetryPolicy.MAX_ATTEMPTS, attempts)
        assertTrue(RetryPolicy.delayMs(1) < RetryPolicy.delayMs(2))
        assertFalse(RetryPolicy.shouldRetry(RetryPolicy.MAX_ATTEMPTS))
    }

    @Test
    fun cacheBudgetAllowsLargeLocalPdfWithinNinetySixMegabytes() {
        assertEquals(96L * 1024L * 1024L, BookCache.DEFAULT_MAX_BYTES)
        val entries = listOf(
            CacheEntry("scan", 40L * 1024L * 1024L, 1, true),
            CacheEntry("old", 60L * 1024L * 1024L, 2, false),
        )
        val victims = BookCache.evict(entries, BookCache.DEFAULT_MAX_BYTES)
        assertEquals(listOf("old"), victims)
    }
}
