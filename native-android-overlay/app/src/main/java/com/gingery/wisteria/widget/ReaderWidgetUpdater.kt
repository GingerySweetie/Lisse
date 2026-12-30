package com.gingery.wisteria.widget

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.appwidget.AppWidgetManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import java.util.concurrent.Executors

object ReaderWidgetUpdater {
    val generation = RenderGeneration()
    private val serial = Executors.newSingleThreadExecutor()
    private const val JOB_ID = 24101

    fun updateAll(context: Context) {
        val app = context.applicationContext
        serial.execute {
            val manager = AppWidgetManager.getInstance(app)
            val ids = manager.getAppWidgetIds(ComponentName(app, ReaderWidgetProvider::class.java))
            for (id in ids) publish(app, id, generation.next(id))
        }
    }

    fun update(context: Context, widgetIds: IntArray) {
        val app = context.applicationContext
        serial.execute {
            for (id in widgetIds) {
                if (WidgetIds.owned(app, id)) publish(app, id, generation.next(id))
            }
        }
    }

    fun updateBook(context: Context, bookId: String) {
        val app = context.applicationContext
        serial.execute {
            val ids = ReaderWidgetStore(app).widgetIdsForBook(bookId)
            for (id in ids) publish(app, id, generation.next(id))
        }
    }

    fun resize(context: Context, widgetId: Int) {
        val app = context.applicationContext
        if (!WidgetIds.owned(app, widgetId)) return
        serial.execute {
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
        serial.execute {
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
        serial.execute {
            try {
                if (WidgetIds.owned(app, widgetId)) {
                    ReaderWidgetStore(app).enqueueClick(widgetId, action)
                }
                scheduleJob(app, 0)
            } finally {
                pending.finish()
            }
            drainNow(app)
        }
    }

    fun drain(context: Context) {
        val app = context.applicationContext
        serial.execute { drainNow(app) }
    }

    fun drainNow(context: Context) {
        val app = context.applicationContext
        val store = ReaderWidgetStore(app)
        val touched = linkedSetOf<Int>()
        while (true) {
            val click = store.peekClick() ?: break
            try {
                if (!WidgetIds.owned(app, click.widgetId)) {
                    store.ackClick(click.seq)
                    continue
                }
                val planned = if (click.hasTarget) click else ReaderWidgetRenderer.planClick(app, click)
                if (!planned.hasTarget) {
                    store.ackClick(click.seq)
                    continue
                }
                if (!click.hasTarget) store.saveClick(planned)
                val bookId = ReaderWidgetRenderer.commitClick(app, planned)
                if (!bookId.isNullOrBlank()) touched.addAll(store.widgetIdsForBook(bookId))
                touched.add(click.widgetId)
            } catch (_: Exception) {
                val next = click.copy(retries = click.retries + 1)
                if (RetryPolicy.shouldRetry(next.retries)) {
                    store.saveClick(next)
                    scheduleJob(app, RetryPolicy.delayMs(next.retries))
                } else {
                    store.ackClick(click.seq)
                }
                break
            }
        }
        for (id in touched) publish(app, id, generation.next(id))
    }

    fun runSerialized(block: () -> Unit) {
        serial.execute(block)
    }

    private fun scheduleJob(app: Context, delayMs: Long): Boolean {
        val scheduler = app.getSystemService(JobScheduler::class.java) ?: return false
        val builder = JobInfo.Builder(JOB_ID, ComponentName(app, ReaderWidgetJobService::class.java))
            .setOverrideDeadline(delayMs + 1500)
        if (delayMs > 0) builder.setMinimumLatency(delayMs)
        else builder.setMinimumLatency(0)
        return scheduler.schedule(builder.build()) == JobScheduler.RESULT_SUCCESS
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
