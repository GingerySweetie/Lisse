package com.gingery.wisteria.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.graphics.Paint
import android.os.Bundle
import android.text.TextPaint
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import com.gingery.wisteria.MainActivity
import com.gingery.wisteria.R

object ReaderWidgetRenderer {
    const val ACTION_PREV = "com.gingery.wisteria.widget.PREV"
    const val ACTION_NEXT = "com.gingery.wisteria.widget.NEXT"
    const val ACTION_FONT_DOWN = "com.gingery.wisteria.widget.FONT_DOWN"
    const val ACTION_FONT_UP = "com.gingery.wisteria.widget.FONT_UP"
    const val ACTION_OPEN = "com.gingery.wisteria.widget.OPEN"
    const val EXTRA_WIDGET_ID = "widgetId"

    fun render(context: Context, widgetId: Int, generation: RenderGeneration): RemoteViews {
        val token = generation.next(widgetId)
        val views = build(context, widgetId)
        if (!generation.isCurrent(widgetId, token)) {
            return build(context, widgetId)
        }
        return views
    }

    fun build(context: Context, widgetId: Int): RemoteViews {
        val store = ReaderWidgetStore(context)
        val config = store.widgetConfig(widgetId)
        val palette = WidgetSkin.palette(WidgetSkin.current(context))
        val views = RemoteViews(context.packageName, R.layout.reader_widget)
        views.setInt(R.id.widget_root, "setBackgroundColor", palette.background)
        views.setTextColor(R.id.widget_title, palette.title)
        views.setTextColor(R.id.widget_body, palette.body)
        views.setTextColor(R.id.widget_status, palette.muted)
        views.setTextColor(R.id.widget_progress, palette.muted)
        views.setInt(R.id.widget_prev, "setBackgroundColor", palette.button)
        views.setInt(R.id.widget_next, "setBackgroundColor", palette.button)
        views.setTextColor(R.id.widget_prev, palette.buttonText)
        views.setTextColor(R.id.widget_next, palette.buttonText)
        views.setTextColor(R.id.widget_font_down, palette.title)
        views.setTextColor(R.id.widget_font_up, palette.title)

        bindClicks(context, views, widgetId, config.bookId)

        val bookId = config.bookId
        if (bookId.isNullOrBlank()) {
            showMessage(views, "阅读", "点此选择书架上的书", showPdf = false, showText = true)
            views.setViewVisibility(R.id.widget_font_row, View.GONE)
            return views
        }
        val book = store.book(bookId)
        if (book == null) {
            showMessage(views, "书籍已删除", "点此重新选书", showPdf = false, showText = true)
            views.setViewVisibility(R.id.widget_font_row, View.GONE)
            return views
        }
        views.setTextViewText(R.id.widget_title, book.title)
        if (store.isTooLarge(book.id)) {
            showMessage(
                views,
                book.title,
                "这本书超过小组件缓存上限（96MB）",
                showPdf = false,
                showText = true,
            )
            return views
        }
        if (!store.hasBookFile(book)) {
            showMessage(
                views,
                book.title,
                "打开应用以加载此书",
                showPdf = false,
                showText = true,
            )
            return views
        }
        store.touch(book)
        val (contentW, contentH) = contentViewport(context, widgetId)
        return try {
            if (book.format == "pdf") {
                renderPdf(store, book, config, views, contentW, contentH)
            } else {
                renderText(context, store, book, config, views, contentW, contentH)
            }
        } catch (err: Exception) {
            val message = when {
                err is SecurityException -> "没有文件权限，请重新打开应用"
                else -> "无法渲染：${err.message ?: "未知错误"}"
            }
            showMessage(views, book.title, message, showPdf = false, showText = true)
            views
        }
    }

    private fun renderText(
        context: Context,
        store: ReaderWidgetStore,
        book: CatalogBook,
        config: WidgetConfig,
        views: RemoteViews,
        widthPx: Int,
        heightPx: Int,
    ): RemoteViews {
        val content = store.readText(book) ?: ""
        val progress = store.progress(book.id)
        val offset = progress?.position ?: book.lastPosition
        val metrics = textMetrics(context, config.fontSize)
        val font = metrics.fontPx
        val line = metrics.linePx
        val measurer = metrics.measurer
        val start = if (config.textStart in 0..content.length &&
            TextPaginator.pageStartForOffset(content, offset, widthPx, heightPx, font, line, measurer) == config.textStart
        ) {
            config.textStart
        } else {
            TextPaginator.pageStartForOffset(content, offset, widthPx, heightPx, font, line, measurer)
        }
        val page = TextPaginator.pageAt(content, start, widthPx, heightPx, font, line, measurer)
        views.setViewVisibility(R.id.widget_pdf, View.GONE)
        views.setViewVisibility(R.id.widget_body, View.VISIBLE)
        views.setViewVisibility(R.id.widget_font_row, View.VISIBLE)
        views.setTextViewText(R.id.widget_body, TextPaginator.displayText(page.text).ifBlank { "（空白页）" })
        views.setTextViewTextSize(R.id.widget_body, TypedValue.COMPLEX_UNIT_SP, config.fontSize.toFloat())
        val pct = if (content.isEmpty()) 0 else ((page.start.toFloat() / content.length) * 100).toInt()
        views.setTextViewText(R.id.widget_progress, "$pct%")
        views.setTextViewText(R.id.widget_status, "")
        views.setViewVisibility(R.id.widget_status, View.GONE)
        return views
    }

    private fun renderPdf(
        store: ReaderWidgetStore,
        book: CatalogBook,
        config: WidgetConfig,
        views: RemoteViews,
        widthPx: Int,
        heightPx: Int,
    ): RemoteViews {
        val file = store.bookFile(book)
        val progress = store.progress(book.id)
        val pageIndex = progress?.position ?: book.lastPosition
        val result = PdfPageRenderer.render(
            file = file,
            pageIndex = pageIndex,
            segmentIndex = config.pdfSegment,
            segmented = config.pdfSegmented,
            cropMargins = config.cropMargins,
            viewportWidth = widthPx,
            viewportHeight = heightPx,
        )
        views.setViewVisibility(R.id.widget_body, View.GONE)
        views.setViewVisibility(R.id.widget_pdf, View.VISIBLE)
        views.setViewVisibility(R.id.widget_font_row, View.GONE)
        views.setImageViewBitmap(R.id.widget_pdf, result.bitmap)
        val label = if (result.cursor.segmentCount > 1) {
            "${result.cursor.pageIndex + 1}/${result.pageCount} · ${result.cursor.segmentIndex + 1}/${result.cursor.segmentCount}"
        } else {
            "${result.cursor.pageIndex + 1}/${result.pageCount}"
        }
        views.setTextViewText(R.id.widget_progress, label)
        views.setViewVisibility(R.id.widget_status, View.GONE)
        return views
    }

    fun planClick(context: Context, click: PendingClick): PendingClick {
        if (click.hasTarget) return click
        val store = ReaderWidgetStore(context)
        val config = store.widgetConfig(click.widgetId)
        if (click.action == ACTION_FONT_DOWN || click.action == ACTION_FONT_UP) {
            val delta = if (click.action == ACTION_FONT_UP) 1 else -1
            return click.copy(targetFont = (config.fontSize + delta).coerceIn(12, 28))
        }
        val delta = if (click.action == ACTION_NEXT) 1 else -1
        val bookId = config.bookId ?: return click.copy(targetPosition = 0, targetSegment = 0)
        val book = store.book(bookId) ?: return click.copy(targetPosition = 0, targetSegment = 0)
        if (!store.hasBookFile(book)) {
            return click.copy(
                targetPosition = store.progress(bookId)?.position ?: book.lastPosition,
                targetSegment = config.pdfSegment,
            )
        }
        if (book.format == "pdf") {
            val file = store.bookFile(book)
            val pageCount = PdfPageRenderer.pageCount(file)
            val currentPage = store.progress(bookId)?.position ?: book.lastPosition
            val viewport = contentViewport(context, click.widgetId)
            val segmentsForPage = { page: Int ->
                PdfPageRenderer.segmentCount(
                    file, page, config.pdfSegmented, config.cropMargins, viewport.first, viewport.second,
                )
            }
            val current = PdfPager.clamp(
                PdfCursor(currentPage, config.pdfSegment, segmentsForPage(currentPage)),
                pageCount,
                segmentsForPage,
            )
            val next = PdfPager.advance(current, pageCount, delta, segmentsForPage)
            return click.copy(targetPosition = next.pageIndex, targetSegment = next.segmentIndex)
        }
        val content = store.readText(book) ?: return click.copy(targetPosition = config.textStart)
        val viewport = contentViewport(context, click.widgetId)
        val metrics = textMetrics(context, config.fontSize)
        val start = TextPaginator.pageStartForOffset(
            content,
            store.progress(bookId)?.position ?: config.textStart,
            viewport.first,
            viewport.second,
            metrics.fontPx,
            metrics.linePx,
            metrics.measurer,
        )
        val nextStart = if (delta >= 0) {
            TextPaginator.nextPageStart(
                content, start, viewport.first, viewport.second, metrics.fontPx, metrics.linePx, metrics.measurer,
            )
        } else {
            TextPaginator.previousPageStart(
                content, start, viewport.first, viewport.second, metrics.fontPx, metrics.linePx, metrics.measurer,
            )
        }
        return click.copy(targetPosition = nextStart, targetSegment = 0)
    }

    fun commitClick(context: Context, click: PendingClick): String? {
        val planned = if (click.hasTarget) click else planClick(context, click)
        val store = ReaderWidgetStore(context)
        val config = store.widgetConfig(planned.widgetId)
        val bookId = config.bookId
        val configs = mutableListOf<WidgetConfig>()
        var progress: BookProgress? = null
        if (planned.targetFont != null) {
            configs.add(config.copy(fontSize = planned.targetFont))
        } else if (!bookId.isNullOrBlank() && planned.targetPosition != null) {
            val book = store.book(bookId)
            val now = System.currentTimeMillis()
            progress = BookProgress(bookId, planned.targetPosition, now)
            if (book?.format == "pdf") {
                configs.add(config.copy(pdfSegment = planned.targetSegment ?: 0))
            } else {
                configs.add(config.copy(textStart = planned.targetPosition))
            }
        }
        store.commitClickState(planned.seq, progress, configs)
        if (!bookId.isNullOrBlank() && planned.targetFont == null) {
            reconcileBoundWidgets(context, bookId, planned.widgetId, pageChanged = true)
        }
        return bookId
    }

    fun turn(context: Context, widgetId: Int, delta: Int): String? {
        val store = ReaderWidgetStore(context)
        val config = store.widgetConfig(widgetId)
        val bookId = config.bookId ?: return null
        val book = store.book(bookId) ?: return null
        if (!store.hasBookFile(book)) return bookId
        val now = System.currentTimeMillis()
        if (book.format == "pdf") {
            val file = store.bookFile(book)
            val pageCount = PdfPageRenderer.pageCount(file)
            val currentPage = store.progress(bookId)?.position ?: book.lastPosition
            val viewport = contentViewport(context, widgetId)
            val segmentsForPage = { page: Int ->
                PdfPageRenderer.segmentCount(
                    file,
                    page,
                    config.pdfSegmented,
                    config.cropMargins,
                    viewport.first,
                    viewport.second,
                )
            }
            val current = PdfPager.clamp(
                PdfCursor(currentPage, config.pdfSegment, segmentsForPage(currentPage)),
                pageCount,
                segmentsForPage,
            )
            val next = PdfPager.advance(current, pageCount, delta, segmentsForPage)
            store.saveWidgetConfig(config.copy(pdfSegment = next.segmentIndex))
            store.putProgress(BookProgress(bookId, next.pageIndex, now))
            reconcileBoundWidgets(context, bookId, widgetId, pageChanged = next.pageIndex != current.pageIndex)
        } else {
            val content = store.readText(book) ?: return bookId
            val viewport = contentViewport(context, widgetId)
            val metrics = textMetrics(context, config.fontSize)
            val start = TextPaginator.pageStartForOffset(
                content,
                store.progress(bookId)?.position ?: config.textStart,
                viewport.first,
                viewport.second,
                metrics.fontPx,
                metrics.linePx,
                metrics.measurer,
            )
            val nextStart = if (delta >= 0) {
                TextPaginator.nextPageStart(
                    content, start, viewport.first, viewport.second, metrics.fontPx, metrics.linePx, metrics.measurer,
                )
            } else {
                TextPaginator.previousPageStart(
                    content, start, viewport.first, viewport.second, metrics.fontPx, metrics.linePx, metrics.measurer,
                )
            }
            store.saveWidgetConfig(config.copy(textStart = nextStart))
            store.putProgress(BookProgress(bookId, nextStart, now))
            reconcileBoundWidgets(context, bookId, widgetId, pageChanged = true)
        }
        return bookId
    }

    fun reconcileBoundWidgets(
        context: Context,
        bookId: String,
        sourceWidgetId: Int? = null,
        pageChanged: Boolean = false,
    ) {
        val store = ReaderWidgetStore(context)
        val book = store.book(bookId) ?: return
        val progress = store.progress(bookId)?.position ?: book.lastPosition
        for (id in store.widgetIdsForBook(bookId)) {
            if (id == sourceWidgetId) continue
            val config = store.widgetConfig(id)
            val viewport = contentViewport(context, id)
            if (book.format == "pdf" && store.hasBookFile(book)) {
                val file = store.bookFile(book)
                val segments = PdfPageRenderer.segmentCount(
                    file, progress, config.pdfSegmented, config.cropMargins, viewport.first, viewport.second,
                )
                val nextSegment = if (pageChanged) 0 else config.pdfSegment.coerceIn(0, (segments - 1).coerceAtLeast(0))
                store.saveWidgetConfig(config.copy(pdfSegment = nextSegment))
            } else if (book.format != "pdf") {
                val content = store.readText(book) ?: continue
                val metrics = textMetrics(context, config.fontSize)
                val start = TextPaginator.pageStartForOffset(
                    content, progress, viewport.first, viewport.second, metrics.fontPx, metrics.linePx, metrics.measurer,
                )
                store.saveWidgetConfig(config.copy(textStart = start))
            }
        }
    }

    fun contentViewport(context: Context, widgetId: Int): Pair<Int, Int> {
        val (widthPx, heightPx) = widgetSizePx(context, widgetId)
        val contentH = (heightPx - dp(context, 72)).coerceAtLeast(48)
        val contentW = (widthPx - dp(context, 16)).coerceAtLeast(48)
        return contentW to contentH
    }

    fun bumpFont(context: Context, widgetId: Int, delta: Int) {
        val store = ReaderWidgetStore(context)
        val config = store.widgetConfig(widgetId)
        store.saveWidgetConfig(config.copy(fontSize = (config.fontSize + delta).coerceIn(12, 28)))
    }

    private fun showMessage(
        views: RemoteViews,
        title: String,
        body: String,
        showPdf: Boolean,
        showText: Boolean,
    ) {
        views.setTextViewText(R.id.widget_title, title)
        views.setTextViewText(R.id.widget_body, body)
        views.setViewVisibility(R.id.widget_body, if (showText) View.VISIBLE else View.GONE)
        views.setViewVisibility(R.id.widget_pdf, if (showPdf) View.VISIBLE else View.GONE)
        views.setViewVisibility(R.id.widget_status, View.GONE)
        views.setTextViewText(R.id.widget_progress, "")
    }

    private fun bindClicks(context: Context, views: RemoteViews, widgetId: Int, bookId: String?) {
        views.setOnClickPendingIntent(R.id.widget_prev, broadcast(context, ACTION_PREV, widgetId, 1))
        views.setOnClickPendingIntent(R.id.widget_next, broadcast(context, ACTION_NEXT, widgetId, 2))
        views.setOnClickPendingIntent(R.id.widget_font_down, broadcast(context, ACTION_FONT_DOWN, widgetId, 3))
        views.setOnClickPendingIntent(R.id.widget_font_up, broadcast(context, ACTION_FONT_UP, widgetId, 4))
        val open = Intent(context, MainActivity::class.java).apply {
            action = ACTION_OPEN
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(EXTRA_WIDGET_ID, widgetId)
            putExtra("bookId", bookId)
        }
        val openPi = PendingIntent.getActivity(
            context,
            widgetId * 10 + 5,
            open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        views.setOnClickPendingIntent(R.id.widget_root, openPi)
        views.setOnClickPendingIntent(R.id.widget_title, openPi)
        views.setOnClickPendingIntent(R.id.widget_body, openPi)
        views.setOnClickPendingIntent(R.id.widget_pdf, openPi)
    }

    private fun broadcast(context: Context, action: String, widgetId: Int, salt: Int): PendingIntent {
        val intent = Intent(context, ReaderWidgetActionReceiver::class.java).apply {
            this.action = action
            putExtra(EXTRA_WIDGET_ID, widgetId)
            putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)
        }
        return PendingIntent.getBroadcast(
            context,
            widgetId * 10 + salt,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    fun widgetSizePx(context: Context, widgetId: Int): Pair<Int, Int> {
        val options: Bundle = AppWidgetManager.getInstance(context).getAppWidgetOptions(widgetId)
        val density = context.resources.displayMetrics.density
        val minW = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 250)
        val maxW = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, minW)
        val minH = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 180)
        val maxH = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, minH)
        val landscape = context.resources.configuration.orientation ==
            android.content.res.Configuration.ORIENTATION_LANDSCAPE
        val wDp = if (landscape) maxW else minW
        val hDp = if (landscape) minH else maxH
        val w = (wDp * density).toInt().coerceAtLeast(120)
        val h = (hDp * density).toInt().coerceAtLeast(120)
        return w to h
    }

    private fun dp(context: Context, value: Int): Int {
        return (value * context.resources.displayMetrics.density).toInt()
    }

    private data class TextMetrics(
        val fontPx: Float,
        val linePx: Float,
        val measurer: TextPaginator.WidthMeasurer,
    )

    private fun textMetrics(context: Context, fontSp: Int): TextMetrics {
        val fontPx = TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_SP,
            fontSp.toFloat(),
            context.resources.displayMetrics,
        )
        val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { textSize = fontPx }
        return TextMetrics(
            fontPx = fontPx,
            linePx = fontPx * 1.35f,
            measurer = TextPaginator.WidthMeasurer { paint.measureText(it) },
        )
    }
}
