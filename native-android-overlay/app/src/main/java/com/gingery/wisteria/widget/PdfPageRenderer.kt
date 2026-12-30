package com.gingery.wisteria.widget

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import java.io.File

data class PdfRenderResult(
    val bitmap: Bitmap,
    val pageCount: Int,
    val cursor: PdfCursor,
)

object PdfPageRenderer {
    fun pageCount(file: File): Int {
        ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
            PdfRenderer(pfd).use { renderer ->
                return renderer.pageCount
            }
        }
    }

    fun render(
        file: File,
        pageIndex: Int,
        segmentIndex: Int,
        segmented: Boolean,
        cropMargins: Boolean,
        viewportWidth: Int,
        viewportHeight: Int,
    ): PdfRenderResult {
        ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
            PdfRenderer(pfd).use { renderer ->
                val count = renderer.pageCount
                val pageNo = PdfPager.clampPage(pageIndex, count)
                renderer.openPage(pageNo).use { page ->
                    val maxSide = 1400
                    val scale = minOf(
                        maxSide.toFloat() / page.width.coerceAtLeast(1),
                        maxSide.toFloat() / page.height.coerceAtLeast(1),
                        3f,
                    ).coerceAtLeast(0.4f)
                    val bmpW = (page.width * scale).toInt().coerceAtLeast(1)
                    val bmpH = (page.height * scale).toInt().coerceAtLeast(1)
                    val full = Bitmap.createBitmap(bmpW, bmpH, Bitmap.Config.ARGB_8888)
                    full.eraseColor(Color.WHITE)
                    page.render(full, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)

                    val pixels = IntArray(bmpW * bmpH)
                    full.getPixels(pixels, 0, bmpW, 0, 0, bmpW, bmpH)
                    val bounds = if (cropMargins) {
                        BitmapCrop.contentBounds(pixels, bmpW, bmpH)
                    } else {
                        CropRect(0, 0, bmpW, bmpH)
                    }
                    val segments = BitmapCrop.segmentCount(bounds.height, viewportHeight.coerceAtLeast(1), segmented)
                    val cursor = PdfCursor(pageNo, segmentIndex.coerceIn(0, segments - 1), segments)
                    val slice = BitmapCrop.segmentRect(bounds, cursor.segmentIndex, segments)
                    val cropped = Bitmap.createBitmap(full, slice.left, slice.top, slice.width, slice.height)
                    if (cropped !== full) full.recycle()

                    val fitted = fit(cropped, viewportWidth.coerceAtLeast(32), viewportHeight.coerceAtLeast(32))
                    if (fitted !== cropped) cropped.recycle()
                    return PdfRenderResult(fitted, count, cursor)
                }
            }
        }
    }

    private fun fit(src: Bitmap, maxW: Int, maxH: Int): Bitmap {
        val scale = minOf(maxW.toFloat() / src.width, maxH.toFloat() / src.height, 1f)
        val w = (src.width * scale).toInt().coerceAtLeast(1)
        val h = (src.height * scale).toInt().coerceAtLeast(1)
        val out = Bitmap.createBitmap(maxW.coerceAtMost(900), maxH.coerceAtMost(900), Bitmap.Config.ARGB_8888)
        out.eraseColor(Color.WHITE)
        val canvas = Canvas(out)
        val left = ((out.width - w) / 2f)
        val top = ((out.height - h) / 2f)
        val scaled = if (w == src.width && h == src.height) src else Bitmap.createScaledBitmap(src, w, h, true)
        canvas.drawBitmap(scaled, left, top, null)
        if (scaled !== src && scaled !== out) scaled.recycle()
        return out
    }
}
