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
    private val accept = Executors.newSingleThreadExecutor()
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
        accept.execute {
            var scheduled = false
            try {
                if (WidgetIds.owned(app, widgetId)) {
                    ReaderWidgetStore(app).enqueueClick(widgetId, action)
                }
                scheduled = scheduleJob(app, 0)
                if (!scheduled) scheduled = scheduleJob(app, 0)
            } catch (_: Exception) {
                scheduled = scheduleJob(app, 0) || scheduled
            } finally {
                pending.finish()
            }
            val accepted = scheduled
            serial.execute {
                if (!accepted) scheduleJob(app, RetryPolicy.delayMs(1))
                drainNow(app)
                if (ReaderWidgetStore(app).peekClick() != null) {
                    scheduleJob(app, RetryPolicy.delayMs(1))
                }
            }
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
        ClickDrain.run(
            peek = { store.peekClick() },
            owned = { WidgetIds.owned(app, it) },
            plan = { ReaderWidgetRenderer.planClick(app, it) },
            save = { store.saveClick(it) },
            commit = { ReaderWidgetRenderer.commitClick(app, it) },
            ack = { store.ackClick(it) },
            scheduleRetry = { attempt ->
                if (!scheduleJob(app, RetryPolicy.delayMs(attempt))) {
                    scheduleJob(app, RetryPolicy.delayMs(attempt))
                }
            },
            touched = { widgetId, bookId ->
                if (!bookId.isNullOrBlank()) touched.addAll(store.widgetIdsForBook(bookId))
                touched.add(widgetId)
            },
        )
        for (id in touched) publish(app, id, generation.next(id))
        if (store.peekClick() != null) {
            scheduleJob(app, RetryPolicy.delayMs(1))
        }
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
