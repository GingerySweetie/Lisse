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

data class PdfPageSize(val width: Int, val height: Int)

object PdfPageRenderer {
    fun pageCount(file: File): Int {
        ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
            PdfRenderer(pfd).use { renderer ->
                return renderer.pageCount
            }
        }
    }

    fun pageSize(file: File, pageIndex: Int): PdfPageSize {
        ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
            PdfRenderer(pfd).use { renderer ->
                val pageNo = PdfPager.clampPage(pageIndex, renderer.pageCount)
                renderer.openPage(pageNo).use { page ->
                    return PdfPageSize(page.width, page.height)
                }
            }
        }
    }

    fun segmentCount(
        file: File,
        pageIndex: Int,
        segmented: Boolean,
        cropMargins: Boolean,
        viewportWidth: Int,
        viewportHeight: Int,
    ): Int {
        if (!segmented) return 1
        ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
            PdfRenderer(pfd).use { renderer ->
                val pageNo = PdfPager.clampPage(pageIndex, renderer.pageCount)
                renderer.openPage(pageNo).use { page ->
                    val source = PdfLayout.sourceBitmapSize(page.width, page.height, viewportWidth)
                    if (!cropMargins) {
                        return PdfLayout.segmentCount(
                            source.width,
                            source.height,
                            viewportWidth,
                            viewportHeight,
                            true,
                        )
                    }
                    val full = Bitmap.createBitmap(source.width, source.height, Bitmap.Config.ARGB_8888)
                    try {
                        full.eraseColor(Color.WHITE)
                        page.render(full, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                        val pixels = IntArray(source.width * source.height)
                        full.getPixels(pixels, 0, source.width, 0, 0, source.width, source.height)
                        val bounds = BitmapCrop.contentBounds(pixels, source.width, source.height)
                        return PdfLayout.segmentCount(
                            bounds.width,
                            bounds.height,
                            viewportWidth,
                            viewportHeight,
                            true,
                        )
                    } finally {
                        full.recycle()
                    }
                }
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
                    val source = PdfLayout.sourceBitmapSize(page.width, page.height, viewportWidth)
                    val full = Bitmap.createBitmap(source.width, source.height, Bitmap.Config.ARGB_8888)
                    full.eraseColor(Color.WHITE)
                    page.render(full, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)

                    val pixels = IntArray(source.width * source.height)
                    full.getPixels(pixels, 0, source.width, 0, 0, source.width, source.height)
                    val bounds = if (cropMargins) {
                        BitmapCrop.contentBounds(pixels, source.width, source.height)
                    } else {
                        CropRect(0, 0, source.width, source.height)
                    }
                    val segments = PdfLayout.segmentCount(
                        bounds.width,
                        bounds.height,
                        viewportWidth,
                        viewportHeight,
                        segmented,
                    )
                    val cursor = PdfCursor(pageNo, segmentIndex.coerceIn(0, segments - 1), segments)
                    val slice = BitmapCrop.segmentRect(bounds, cursor.segmentIndex, segments)
                    val cropped = Bitmap.createBitmap(full, slice.left, slice.top, slice.width, slice.height)
                    if (cropped !== full) full.recycle()

                    val fitted = fit(cropped, viewportWidth, viewportHeight)
                    if (fitted !== cropped) cropped.recycle()
                    return PdfRenderResult(fitted, count, cursor)
                }
            }
        }
    }

    private fun fit(src: Bitmap, viewportWidth: Int, viewportHeight: Int): Bitmap {
        val canvasSize = PdfLayout.cappedViewport(viewportWidth, viewportHeight)
        val scale = minOf(
            canvasSize.width.toFloat() / src.width.coerceAtLeast(1),
            canvasSize.height.toFloat() / src.height.coerceAtLeast(1),
            1f,
        )
        val w = (src.width * scale).toInt().coerceAtLeast(1)
        val h = (src.height * scale).toInt().coerceAtLeast(1)
        val out = Bitmap.createBitmap(canvasSize.width, canvasSize.height, Bitmap.Config.RGB_565)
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
