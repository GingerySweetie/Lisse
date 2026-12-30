package com.gingery.wisteria.plugins

import android.content.Intent
import android.util.Base64
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.gingery.wisteria.widget.BookProgress
import com.gingery.wisteria.widget.CatalogBook
import com.gingery.wisteria.widget.ReaderWidgetRenderer
import com.gingery.wisteria.widget.ReaderWidgetStore
import com.gingery.wisteria.widget.ReaderWidgetUpdater

@CapacitorPlugin(name = "ReaderWidget")
class ReaderWidgetPlugin : Plugin() {
    private var pendingOpen: JSObject? = null

    override fun load() {
        pendingOpen = intentToOpen(activity?.intent)
    }

    fun handleNewIntent(intent: Intent?) {
        val payload = intentToOpen(intent) ?: return
        pendingOpen = payload
        notifyListeners("widgetOpen", payload)
    }

    @PluginMethod
    fun getInitialOpen(call: PluginCall) {
        val ret = JSObject()
        if (pendingOpen != null) {
            ret.put("open", pendingOpen)
            pendingOpen = null
        } else {
            ret.put("open", JSObject.NULL)
        }
        call.resolve(ret)
    }

    @PluginMethod
    fun syncCatalog(call: PluginCall) {
        val store = store()
        val raw = call.getArray("books") ?: JSArray()
        val books = mutableListOf<CatalogBook>()
        for (i in 0 until raw.length()) {
            val o = raw.getJSONObject(i)
            books.add(
                CatalogBook(
                    id = o.getString("id"),
                    title = o.optString("title", "未命名"),
                    author = o.optString("author", ""),
                    format = o.optString("format", "txt"),
                    lastPosition = o.optInt("lastPosition", 0),
                    totalChars = o.optInt("totalChars", 0),
                    updatedAt = o.optLong("updatedAt", 0L),
                ),
            )
        }
        store.saveCatalog(books)
        for (book in books) {
            store.putProgress(BookProgress(book.id, book.lastPosition, book.updatedAt))
        }
        store.enforceCacheLimit()
        ReaderWidgetUpdater.updateAll(context)
        call.resolve()
    }

    @PluginMethod
    fun getProgressSnapshot(call: PluginCall) {
        val store = store()
        val arr = JSArray()
        for ((_, row) in store.progressMap()) {
            val o = JSObject()
            o.put("bookId", row.bookId)
            o.put("position", row.position)
            o.put("updatedAt", row.updatedAt)
            arr.put(o)
        }
        val ret = JSObject()
        ret.put("progress", arr)
        ret.put("boundBookIds", JSArray(store.boundBookIds().toList()))
        call.resolve(ret)
    }

    @PluginMethod
    fun putProgress(call: PluginCall) {
        val bookId = call.getString("bookId")
        if (bookId.isNullOrBlank()) {
            call.reject("bookId required")
            return
        }
        val position = call.getInt("position") ?: 0
        val updatedAt = call.getLong("updatedAt") ?: System.currentTimeMillis()
        val merged = store().putProgress(BookProgress(bookId, position, updatedAt))
        ReaderWidgetUpdater.updateBook(context, bookId)
        val ret = JSObject()
        ret.put("position", merged.position)
        ret.put("updatedAt", merged.updatedAt)
        call.resolve(ret)
    }

    @PluginMethod
    fun beginWrite(call: PluginCall) {
        val bookId = call.getString("bookId") ?: return call.reject("bookId required")
        val format = call.getString("format") ?: "txt"
        store().beginWrite(bookId, format)
        call.resolve()
    }

    @PluginMethod
    fun appendWrite(call: PluginCall) {
        val bookId = call.getString("bookId") ?: return call.reject("bookId required")
        val format = call.getString("format") ?: "txt"
        val data = call.getString("data") ?: return call.reject("data required")
        val bytes = Base64.decode(data, Base64.DEFAULT)
        store().appendWrite(bookId, format, bytes)
        call.resolve()
    }

    @PluginMethod
    fun finishWrite(call: PluginCall) {
        val bookId = call.getString("bookId") ?: return call.reject("bookId required")
        val format = call.getString("format") ?: "txt"
        store().finishWrite(bookId, format)
        ReaderWidgetUpdater.updateBook(context, bookId)
        call.resolve()
    }

    @PluginMethod
    fun dropBook(call: PluginCall) {
        val bookId = call.getString("bookId") ?: return call.reject("bookId required")
        store().dropBook(bookId)
        ReaderWidgetUpdater.updateAll(context)
        call.resolve()
    }

    @PluginMethod
    fun refresh(call: PluginCall) {
        ReaderWidgetUpdater.updateAll(context)
        call.resolve()
    }

    private fun store() = ReaderWidgetStore(context)

    private fun intentToOpen(intent: Intent?): JSObject? {
        if (intent == null) return null
        val prepare = intent.getStringExtra("prepareBookId")
        val bookId = intent.getStringExtra("bookId") ?: prepare
        val action = intent.action
        if (bookId.isNullOrBlank() && action != ReaderWidgetRenderer.ACTION_OPEN) return null
        if (bookId.isNullOrBlank() && prepare.isNullOrBlank()) {
            if (action != ReaderWidgetRenderer.ACTION_OPEN) return null
        }
        val store = ReaderWidgetStore(context)
        val widgetId = intent.getIntExtra(ReaderWidgetRenderer.EXTRA_WIDGET_ID, -1)
        val config = if (widgetId >= 0) store.widgetConfig(widgetId) else null
        val resolvedId = bookId ?: config?.bookId ?: return null
        val progress = store.progress(resolvedId)
        val book = store.book(resolvedId)
        val payload = JSObject()
        payload.put("bookId", resolvedId)
        payload.put("prepare", !prepare.isNullOrBlank())
        payload.put("position", progress?.position ?: book?.lastPosition ?: 0)
        payload.put("updatedAt", progress?.updatedAt ?: 0)
        payload.put("missing", book == null)
        return payload
    }
}
