package com.gingery.wisteria.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.os.Bundle

class ReaderWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        ReaderWidgetUpdater.drain(context)
        ReaderWidgetUpdater.update(context, appWidgetIds)
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) {
        ReaderWidgetUpdater.resize(context, appWidgetId)
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        ReaderWidgetUpdater.deleteWidgets(context, appWidgetIds)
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
                    ReaderWidgetUpdater.acceptClick(context, widgetId, action, pending)
                    return
                }
            }
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            -> {
                ReaderWidgetUpdater.drain(context)
                ReaderWidgetUpdater.updateAll(context)
            }
        }
        super.onReceive(context, intent)
    }
}
