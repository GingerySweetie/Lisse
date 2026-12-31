package com.gingery.wisteria.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class ReaderWidgetPersistenceTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private fun bind(store: WidgetDurableFiles, widgetId: Int, bookId: String, font: Int = 16) {
        store.saveWidget(
            WidgetConfig(
                widgetId = widgetId,
                bookId = bookId,
                fontSize = font,
                pdfSegmented = true,
                cropMargins = false,
                textStart = 0,
                pdfSegment = 0,
            ),
        )
    }

    private fun apply(store: WidgetDurableFiles, click: PendingClick, format: String): String? {
        return ClickCommit.apply(
            click,
            store.widget(click.widgetId)!!,
            format,
        ) { seq, progress, configs -> store.commitClickState(seq, progress, configs) }
    }

    private fun drain(store: WidgetDurableFiles, commit: (PendingClick) -> String?) {
        ClickDrain.run(
            peek = { store.peek() },
            owned = { true },
            plan = { it },
            save = { store.save(it) },
            commit = commit,
            ack = { store.ack(it) },
            scheduleRetry = { },
            touched = { _, _ -> },
        )
    }

    @Test
    fun commitWritesFontAndSegmentBeforeAckAndSurvivesReload() {
        val dir = tmp.newFolder("commit")
        val store = WidgetDurableFiles(dir)
        bind(store, 4, "book-a")
        val click = store.enqueue(4, "FONT_UP")
        val planned = click.copy(
            targetFont = 18,
            targetBookId = "book-a",
            bindingGeneration = store.widget(4)!!.bindingGeneration,
            targetTimestamp = 50L,
        )
        store.save(planned)
        assertTrue(
            store.commitClickState(
                planned.seq,
                null,
                listOf(store.widget(4)!!.copy(fontSize = 18, pdfSegment = 2)),
            ),
        )
        val reloaded = WidgetDurableFiles(dir)
        assertEquals(18, reloaded.widget(4)?.fontSize)
        assertEquals(2, reloaded.widget(4)?.pdfSegment)
        assertNull(reloaded.peek())
        assertEquals(planned.seq, reloaded.lastAppliedSeq())
    }

    @Test
    fun crashAfterApplyBeforeAckReplaysFromDiskWithoutTurningAgain() {
        val dir = tmp.newFolder("crash")
        val store = WidgetDurableFiles(dir)
        bind(store, 7, "book-a")
        store.putProgress(BookProgress("book-a", 1, 10L))
        val click = store.enqueue(7, "NEXT")
        val planned = click.copy(
            targetPosition = 4,
            targetSegment = 1,
            targetBookId = "book-a",
            bindingGeneration = store.widget(7)!!.bindingGeneration,
            targetTimestamp = 20L,
        )
        store.save(planned)
        store.applyWithoutAck(
            BookProgress("book-a", 4, 20L),
            listOf(store.widget(7)!!.copy(pdfSegment = 1, textStart = 4)),
        )

        val recovered = WidgetDurableFiles(dir)
        val replay = recovered.peek()
        assertEquals(4, replay?.targetPosition)
        assertEquals(20L, replay?.targetTimestamp)
        assertEquals("book-a", replay?.targetBookId)
        apply(recovered, replay!!, "pdf")
        assertEquals(4, recovered.progress("book-a")?.position)
        assertEquals(20L, recovered.progress("book-a")?.updatedAt)
        assertEquals(1, recovered.widget(7)?.pdfSegment)
        assertNull(recovered.peek())
    }

    @Test
    fun replayDoesNotOverwriteNewerAppProgress() {
        val dir = tmp.newFolder("stale")
        val store = WidgetDurableFiles(dir)
        bind(store, 2, "book-a")
        store.putProgress(BookProgress("book-a", 1, 10L))
        val click = store.enqueue(2, "NEXT")
        store.save(
            click.copy(
                targetPosition = 3,
                targetSegment = 0,
                targetBookId = "book-a",
                bindingGeneration = store.widget(2)!!.bindingGeneration,
                targetTimestamp = 20L,
            ),
        )
        store.applyWithoutAck(BookProgress("book-a", 3, 20L), emptyList())
        store.putProgress(BookProgress("book-a", 9, 40L))

        val recovered = WidgetDurableFiles(dir)
        apply(recovered, recovered.peek()!!, "txt")
        assertEquals(9, recovered.progress("book-a")?.position)
        assertEquals(40L, recovered.progress("book-a")?.updatedAt)
        assertNull(recovered.peek())
    }

    @Test
    fun replayAfterRebindDoesNotMutateTheNewBook() {
        val dir = tmp.newFolder("rebind")
        val store = WidgetDurableFiles(dir)
        bind(store, 5, "book-a")
        store.putProgress(BookProgress("book-a", 2, 10L))
        store.putProgress(BookProgress("book-b", 0, 10L))
        val click = store.enqueue(5, "NEXT")
        store.save(
            click.copy(
                targetPosition = 6,
                targetSegment = 0,
                targetBookId = "book-a",
                bindingGeneration = store.widget(5)!!.bindingGeneration,
                targetTimestamp = 30L,
            ),
        )
        bind(store, 5, "book-b")

        val recovered = WidgetDurableFiles(dir)
        val bookId = apply(recovered, recovered.peek()!!, "txt")
        assertNull(bookId)
        assertEquals(2, recovered.progress("book-a")?.position)
        assertEquals(0, recovered.progress("book-b")?.position)
        assertEquals("book-b", recovered.widget(5)?.bookId)
        assertNull(recovered.peek())
    }

    @Test
    fun exhaustedHeadDoesNotStrandLaterClicksOnDisk() {
        val dir: File = tmp.newFolder("queue")
        val store = WidgetDurableFiles(dir)
        bind(store, 1, "book-a")
        store.putProgress(BookProgress("book-a", 0, 1L))
        val first = store.enqueue(1, "NEXT")
        store.save(
            first.copy(
                targetPosition = 1,
                targetBookId = "book-a",
                bindingGeneration = store.widget(1)!!.bindingGeneration,
                targetTimestamp = 10L,
            ),
        )
        val second = store.enqueue(1, "NEXT")
        store.save(
            second.copy(
                targetPosition = 2,
                targetBookId = "book-a",
                bindingGeneration = store.widget(1)!!.bindingGeneration,
                targetTimestamp = 11L,
            ),
        )

        repeat(RetryPolicy.MAX_ATTEMPTS) {
            drain(store) { click ->
                if (click.seq == first.seq) throw IllegalStateException("persistent")
                apply(store, click, "txt")
            }
        }

        val recovered = WidgetDurableFiles(dir)
        assertNull(recovered.peek())
        assertEquals(2, recovered.progress("book-a")?.position)
        assertEquals(11L, recovered.progress("book-a")?.updatedAt)
    }
}
