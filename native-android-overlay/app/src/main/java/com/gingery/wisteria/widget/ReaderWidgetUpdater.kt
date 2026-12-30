package com.gingery.wisteria.widget

import android.appwidget.AppWidgetManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import java.util.concurrent.Executors

object ReaderWidgetUpdater {
    val generation = RenderGeneration()
    private val executor = Executors.newSingleThreadExecutor()

    fun updateAll(context: Context) {
        val app = context.applicationContext
        val manager = AppWidgetManager.getInstance(app)
        val ids = manager.getAppWidgetIds(ComponentName(app, ReaderWidgetProvider::class.java))
        update(app, ids)
    }

    fun update(context: Context, widgetIds: IntArray) {
        val app = context.applicationContext
        for (id in widgetIds) {
            val token = generation.next(id)
            executor.execute {
                publish(app, id, token)
            }
        }
    }

    fun updateBook(context: Context, bookId: String) {
        val store = ReaderWidgetStore(context)
        val ids = store.widgetIdsForBook(bookId)
        if (ids.isNotEmpty()) update(context, ids.toIntArray())
    }

    fun enqueueClick(
        context: Context,
        widgetId: Int,
        action: String?,
        pending: BroadcastReceiver.PendingResult,
    ) {
        val app = context.applicationContext
        executor.execute {
            try {
                val bookId = when (action) {
                    ReaderWidgetRenderer.ACTION_PREV -> ReaderWidgetRenderer.turn(app, widgetId, -1)
                    ReaderWidgetRenderer.ACTION_NEXT -> ReaderWidgetRenderer.turn(app, widgetId, 1)
                    ReaderWidgetRenderer.ACTION_FONT_DOWN -> {
                        ReaderWidgetRenderer.bumpFont(app, widgetId, -1)
                        ReaderWidgetStore(app).widgetConfig(widgetId).bookId
                    }
                    ReaderWidgetRenderer.ACTION_FONT_UP -> {
                        ReaderWidgetRenderer.bumpFont(app, widgetId, 1)
                        ReaderWidgetStore(app).widgetConfig(widgetId).bookId
                    }
                    else -> null
                }
                val ids = if (!bookId.isNullOrBlank()) {
                    ReaderWidgetStore(app).widgetIdsForBook(bookId).ifEmpty { listOf(widgetId) }
                } else {
                    listOf(widgetId)
                }
                for (id in ids) {
                    publish(app, id, generation.next(id))
                }
            } catch (_: Exception) {
                try {
                    publish(app, widgetId, generation.next(widgetId))
                } catch (_: Exception) {
                    // Keep the previous RemoteViews if recovery render fails.
                }
            } finally {
                pending.finish()
            }
        }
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
