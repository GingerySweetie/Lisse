package com.gingery.wisteria.widget

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/**
 * Per-widget generation tokens. A later page turn or resize bumps the
 * token so an older async render cannot paint over the newer page.
 */
class RenderGeneration {
    private val tokens = ConcurrentHashMap<Int, AtomicLong>()

    fun next(widgetId: Int): Long {
        return tokens.getOrPut(widgetId) { AtomicLong(0) }.incrementAndGet()
    }

    fun isCurrent(widgetId: Int, token: Long): Boolean {
        return tokens[widgetId]?.get() == token
    }

    fun drop(widgetId: Int) {
        tokens.remove(widgetId)
    }
}
