package com.gingery.wisteria.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.os.Bundle

class ReaderWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        ReaderWidgetUpdater.update(context, appWidgetIds)
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) {
        val store = ReaderWidgetStore(context)
        val bookId = store.widgetConfig(appWidgetId).bookId
        if (!bookId.isNullOrBlank()) {
            ReaderWidgetRenderer.reconcileBoundWidgets(context, bookId, pageChanged = false)
        }
        ReaderWidgetUpdater.update(context, intArrayOf(appWidgetId))
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        val store = ReaderWidgetStore(context)
        for (id in appWidgetIds) {
            store.deleteWidget(id)
            ReaderWidgetUpdater.generation.drop(id)
        }
        store.enforceCacheLimit()
    }

    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        val widgetId = intent.getIntExtra(
            ReaderWidgetRenderer.EXTRA_WIDGET_ID,
            intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID),
        )
        when (action) {
            ReaderWidgetRenderer.ACTION_PREV,
            ReaderWidgetRenderer.ACTION_NEXT,
            ReaderWidgetRenderer.ACTION_FONT_DOWN,
            ReaderWidgetRenderer.ACTION_FONT_UP,
            -> {
                if (widgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                    val pending = goAsync()
                    ReaderWidgetUpdater.enqueueClick(context, widgetId, action, pending)
                    return
                }
            }
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            -> {
                ReaderWidgetUpdater.updateAll(context)
            }
        }
        super.onReceive(context, intent)
    }
}
