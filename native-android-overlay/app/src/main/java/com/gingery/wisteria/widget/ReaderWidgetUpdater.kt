package com.gingery.wisteria.widget

import android.appwidget.AppWidgetManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

object ReaderWidgetUpdater {
    val generation = RenderGeneration()
    private val persistExecutor = Executors.newSingleThreadExecutor()
    private val workExecutor = Executors.newSingleThreadExecutor()
    private val draining = AtomicBoolean(false)
    private val dirty = AtomicBoolean(false)

    fun updateAll(context: Context) {
        val app = context.applicationContext
        workExecutor.execute {
            val manager = AppWidgetManager.getInstance(app)
            val ids = manager.getAppWidgetIds(ComponentName(app, ReaderWidgetProvider::class.java))
            for (id in ids) publish(app, id, generation.next(id))
        }
    }

    fun update(context: Context, widgetIds: IntArray) {
        val app = context.applicationContext
        workExecutor.execute {
            for (id in widgetIds) publish(app, id, generation.next(id))
        }
    }

    fun updateBook(context: Context, bookId: String) {
        val app = context.applicationContext
        workExecutor.execute {
            val ids = ReaderWidgetStore(app).widgetIdsForBook(bookId)
            for (id in ids) publish(app, id, generation.next(id))
        }
    }

    fun resize(context: Context, widgetId: Int) {
        val app = context.applicationContext
        workExecutor.execute {
            val store = ReaderWidgetStore(app)
            val bookId = store.widgetConfig(widgetId).bookId
            if (!bookId.isNullOrBlank()) {
                ReaderWidgetRenderer.reconcileBoundWidgets(app, bookId, pageChanged = false)
            }
            publish(app, widgetId, generation.next(widgetId))
        }
    }

    fun deleteWidgets(context: Context, widgetIds: IntArray) {
        val app = context.applicationContext
        persistExecutor.execute {
            val store = ReaderWidgetStore(app)
            for (id in widgetIds) {
                store.deleteWidget(id)
                generation.drop(id)
            }
            store.enforceCacheLimit()
        }
    }

    fun acceptClick(
        context: Context,
        widgetId: Int,
        action: String,
        pending: BroadcastReceiver.PendingResult,
    ) {
        val app = context.applicationContext
        persistExecutor.execute {
            try {
                ReaderWidgetStore(app).enqueueClick(widgetId, action)
            } finally {
                pending.finish()
            }
            drain(app)
        }
    }

    fun drain(context: Context) {
        val app = context.applicationContext
        if (!draining.compareAndSet(false, true)) {
            dirty.set(true)
            return
        }
        workExecutor.execute {
            try {
                do {
                    dirty.set(false)
                    applyClicks(app)
                } while (dirty.get())
            } finally {
                draining.set(false)
                if (dirty.get()) drain(app)
            }
        }
    }

    private fun applyClicks(app: Context) {
        val clicks = ReaderWidgetStore(app).drainClicks()
        if (clicks.isEmpty()) return
        val touched = linkedSetOf<Int>()
        for (click in clicks) {
            try {
                val bookId = when (click.action) {
                    ReaderWidgetRenderer.ACTION_PREV ->
                        ReaderWidgetRenderer.turn(app, click.widgetId, -1)
                    ReaderWidgetRenderer.ACTION_NEXT ->
                        ReaderWidgetRenderer.turn(app, click.widgetId, 1)
                    ReaderWidgetRenderer.ACTION_FONT_DOWN -> {
                        ReaderWidgetRenderer.bumpFont(app, click.widgetId, -1)
                        ReaderWidgetStore(app).widgetConfig(click.widgetId).bookId
                    }
                    ReaderWidgetRenderer.ACTION_FONT_UP -> {
                        ReaderWidgetRenderer.bumpFont(app, click.widgetId, 1)
                        ReaderWidgetStore(app).widgetConfig(click.widgetId).bookId
                    }
                    else -> null
                }
                if (!bookId.isNullOrBlank()) {
                    touched.addAll(ReaderWidgetStore(app).widgetIdsForBook(bookId))
                }
                touched.add(click.widgetId)
            } catch (_: Exception) {
                touched.add(click.widgetId)
            }
        }
        for (id in touched) publish(app, id, generation.next(id))
    }

    private fun publish(app: Context, widgetId: Int, token: Long) {
        if (!generation.isCurrent(widgetId, token)) return
        try {
            val views = ReaderWidgetRenderer.build(app, widgetId)
            if (!generation.isCurrent(widgetId, token)) return
            AppWidgetManager.getInstance(app).updateAppWidget(widgetId, views)
        } catch (_: Exception) {
            // Keep the previous RemoteViews if a render fails.
        }
    }
}
