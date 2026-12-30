package com.gingery.wisteria.widget

import android.appwidget.AppWidgetManager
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
                if (!generation.isCurrent(id, token)) return@execute
                try {
                    val views = ReaderWidgetRenderer.build(app, id)
                    if (!generation.isCurrent(id, token)) return@execute
                    AppWidgetManager.getInstance(app).updateAppWidget(id, views)
                } catch (_: Exception) {
                    // Keep the previous RemoteViews if a render fails.
                }
            }
        }
    }

    fun updateBook(context: Context, bookId: String) {
        val store = ReaderWidgetStore(context)
        val ids = store.widgetIdsForBook(bookId)
        if (ids.isNotEmpty()) update(context, ids.toIntArray())
    }
}
