package com.gingery.wisteria.widget

import android.app.job.JobInfo
import android.app.job.JobScheduler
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
    private const val JOB_ID = 24101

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
            for (id in widgetIds) {
                if (WidgetIds.owned(app, id)) publish(app, id, generation.next(id))
            }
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
        if (!WidgetIds.owned(app, widgetId)) return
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
                if (WidgetIds.owned(app, widgetId)) {
                    ReaderWidgetStore(app).enqueueClick(widgetId, action)
                }
            } finally {
                pending.finish()
            }
            scheduleDrain(app)
        }
    }

    fun drain(context: Context) {
        scheduleDrain(context.applicationContext)
    }

    fun drainNow(context: Context) {
        val app = context.applicationContext
        if (!draining.compareAndSet(false, true)) {
            dirty.set(true)
            return
        }
        try {
            do {
                dirty.set(false)
                applyClicks(app)
            } while (dirty.get() || ReaderWidgetStore(app).peekClick() != null)
        } finally {
            draining.set(false)
            if (dirty.get() || ReaderWidgetStore(app).peekClick() != null) scheduleDrain(app)
        }
    }

    private fun scheduleDrain(app: Context) {
        val scheduler = app.getSystemService(JobScheduler::class.java)
        if (scheduler != null) {
            val job = JobInfo.Builder(JOB_ID, ComponentName(app, ReaderWidgetJobService::class.java))
                .setMinimumLatency(0)
                .setOverrideDeadline(1500)
                .build()
            scheduler.schedule(job)
        }
        workExecutor.execute { drainNow(app) }
    }

    private fun applyClicks(app: Context) {
        val store = ReaderWidgetStore(app)
        val touched = linkedSetOf<Int>()
        while (true) {
            val click = store.peekClick() ?: break
            try {
                if (!WidgetIds.owned(app, click.widgetId)) {
                    store.ackClick(click.seq)
                    continue
                }
                val bookId = when (click.action) {
                    ReaderWidgetRenderer.ACTION_PREV ->
                        ReaderWidgetRenderer.turn(app, click.widgetId, -1)
                    ReaderWidgetRenderer.ACTION_NEXT ->
                        ReaderWidgetRenderer.turn(app, click.widgetId, 1)
                    ReaderWidgetRenderer.ACTION_FONT_DOWN -> {
                        ReaderWidgetRenderer.bumpFont(app, click.widgetId, -1)
                        store.widgetConfig(click.widgetId).bookId
                    }
                    ReaderWidgetRenderer.ACTION_FONT_UP -> {
                        ReaderWidgetRenderer.bumpFont(app, click.widgetId, 1)
                        store.widgetConfig(click.widgetId).bookId
                    }
                    else -> null
                }
                store.ackClick(click.seq)
                if (!bookId.isNullOrBlank()) {
                    touched.addAll(store.widgetIdsForBook(bookId))
                }
                touched.add(click.widgetId)
            } catch (_: Exception) {
                // Leave the click queued so a later drain can retry.
                break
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
