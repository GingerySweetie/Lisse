package com.gingery.wisteria.widget

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context

object WidgetIds {
    fun owned(context: Context, widgetId: Int): Boolean {
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID || widgetId < 0) return false
        val ids = AppWidgetManager.getInstance(context)
            .getAppWidgetIds(ComponentName(context, ReaderWidgetProvider::class.java))
        return widgetId in ids
    }
}
