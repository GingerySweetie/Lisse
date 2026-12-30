package com.gingery.wisteria.widget

import android.appwidget.AppWidgetManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Private receiver for widget button clicks. Not exported, so other apps cannot page books. */
class ReaderWidgetActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (action !in ALLOWED) return
        val widgetId = intent.getIntExtra(
            ReaderWidgetRenderer.EXTRA_WIDGET_ID,
            intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID),
        )
        if (!WidgetIds.owned(context, widgetId)) return
        val pending = goAsync()
        ReaderWidgetUpdater.acceptClick(context, widgetId, action, pending)
    }

    companion object {
        private val ALLOWED = setOf(
            ReaderWidgetRenderer.ACTION_PREV,
            ReaderWidgetRenderer.ACTION_NEXT,
            ReaderWidgetRenderer.ACTION_FONT_DOWN,
            ReaderWidgetRenderer.ACTION_FONT_UP,
        )
    }
}
