package com.gingery.wisteria.widget

/**
 * PDF widget geometry. Segment counts use the height after width-fit,
 * not the raw source bitmap height. Bitmap allocation is capped before
 * scaling so RemoteViews stays under typical binder limits.
 */
object PdfLayout {
    const val MAX_BITMAP_SIDE = 1920
    const val MAX_BITMAP_BYTES = 3_000_000
    private const val PREVIEW_SIDE = 720
    private const val PREVIEW_BYTES = 1_800_000
    const val MAX_SEGMENTS = 8

    data class Size(val width: Int, val height: Int)

    fun cappedViewport(width: Int, height: Int): Size {
        val w = width.coerceAtLeast(32)
        val h = height.coerceAtLeast(32)
        val sideScale = minOf(
            1f,
            MAX_BITMAP_SIDE.toFloat() / w,
            MAX_BITMAP_SIDE.toFloat() / h,
        )
        var outW = (w * sideScale).toInt().coerceAtLeast(1)
        var outH = (h * sideScale).toInt().coerceAtLeast(1)
        while (outW.toLong() * outH * 2 > MAX_BITMAP_BYTES && (outW > 32 || outH > 32)) {
            outW = (outW * 0.9f).toInt().coerceAtLeast(32)
            outH = (outH * 0.9f).toInt().coerceAtLeast(32)
        }
        return Size(outW, outH)
    }

    fun widthFitScale(pageWidth: Int, viewportWidth: Int): Float {
        return viewportWidth.coerceAtLeast(1).toFloat() / pageWidth.coerceAtLeast(1)
    }

    fun displayedHeight(pageWidth: Int, pageHeight: Int, viewportWidth: Int): Int {
        val scale = widthFitScale(pageWidth, viewportWidth)
        return (pageHeight.coerceAtLeast(1) * scale).toInt().coerceAtLeast(1)
    }

    fun segmentCount(
        pageWidth: Int,
        pageHeight: Int,
        viewportWidth: Int,
        viewportHeight: Int,
        segmented: Boolean,
    ): Int {
        if (!segmented) return 1
        val shown = displayedHeight(pageWidth, pageHeight, viewportWidth)
        val view = viewportHeight.coerceAtLeast(1)
        return ((shown + view - 1) / view).coerceIn(1, MAX_SEGMENTS)
    }

    fun sourceBitmapSize(pageWidth: Int, pageHeight: Int, viewportWidth: Int): Size {
        val targetW = viewportWidth.coerceIn(32, PREVIEW_SIDE)
        val scale = minOf(
            targetW.toFloat() / pageWidth.coerceAtLeast(1),
            PREVIEW_SIDE.toFloat() / pageHeight.coerceAtLeast(1),
            3f,
        ).coerceAtLeast(0.15f)
        var w = (pageWidth * scale).toInt().coerceAtLeast(1)
        var h = (pageHeight * scale).toInt().coerceAtLeast(1)
        while (w * h * 4 > PREVIEW_BYTES && (w > 32 || h > 32)) {
            w = (w * 0.85f).toInt().coerceAtLeast(1)
            h = (h * 0.85f).toInt().coerceAtLeast(1)
        }
        return Size(w, h)
    }
}
