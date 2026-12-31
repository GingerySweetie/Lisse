package com.gingery.wisteria.widget

data class CropRect(val left: Int, val top: Int, val right: Int, val bottom: Int) {
    val width: Int get() = (right - left).coerceAtLeast(1)
    val height: Int get() = (bottom - top).coerceAtLeast(1)
}

object BitmapCrop {
    const val WHITE_THRESHOLD = 245

    fun contentBounds(
        pixels: IntArray,
        width: Int,
        height: Int,
        threshold: Int = WHITE_THRESHOLD,
    ): CropRect {
        if (width <= 0 || height <= 0 || pixels.size < width * height) {
            return CropRect(0, 0, width.coerceAtLeast(1), height.coerceAtLeast(1))
        }
        var top = 0
        var bottom = height - 1
        var left = 0
        var right = width - 1
        while (top < height && rowIsMargin(pixels, width, top, threshold)) top++
        while (bottom > top && rowIsMargin(pixels, width, bottom, threshold)) bottom--
        while (left < width && colIsMargin(pixels, width, height, left, top, bottom, threshold)) left++
        while (right > left && colIsMargin(pixels, width, height, right, top, bottom, threshold)) right--
        if (top >= height || left >= width) return CropRect(0, 0, width, height)
        // Keep a hair of padding so glyphs on the edge are not clipped.
        val pad = 2
        return CropRect(
            (left - pad).coerceAtLeast(0),
            (top - pad).coerceAtLeast(0),
            (right + 1 + pad).coerceAtMost(width),
            (bottom + 1 + pad).coerceAtMost(height),
        )
    }

    fun segmentCount(contentHeight: Int, viewportHeight: Int, segmented: Boolean): Int {
        return PdfLayout.segmentCount(
            pageWidth = 1,
            pageHeight = contentHeight,
            viewportWidth = 1,
            viewportHeight = viewportHeight,
            segmented = segmented,
        )
    }

    fun segmentRect(bounds: CropRect, index: Int, count: Int): CropRect {
        val safeCount = count.coerceAtLeast(1)
        val safeIndex = index.coerceIn(0, safeCount - 1)
        val slice = (bounds.height + safeCount - 1) / safeCount
        val top = bounds.top + safeIndex * slice
        val bottom = if (safeIndex == safeCount - 1) bounds.bottom else (top + slice).coerceAtMost(bounds.bottom)
        return CropRect(bounds.left, top, bounds.right, bottom.coerceAtLeast(top + 1))
    }

    private fun rowIsMargin(pixels: IntArray, width: Int, y: Int, threshold: Int): Boolean {
        val row = y * width
        for (x in 0 until width) {
            if (!isMargin(pixels[row + x], threshold)) return false
        }
        return true
    }

    private fun colIsMargin(
        pixels: IntArray,
        width: Int,
        height: Int,
        x: Int,
        top: Int,
        bottom: Int,
        threshold: Int,
    ): Boolean {
        for (y in top..bottom.coerceAtMost(height - 1)) {
            if (!isMargin(pixels[y * width + x], threshold)) return false
        }
        return true
    }

    private fun isMargin(color: Int, threshold: Int): Boolean {
        val a = color ushr 24
        if (a < 16) return true
        val r = (color shr 16) and 0xff
        val g = (color shr 8) and 0xff
        val b = color and 0xff
        return r >= threshold && g >= threshold && b >= threshold
    }
}
