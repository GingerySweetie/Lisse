package com.gingery.wisteria.widget

import android.graphics.Bitmap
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
                    full.recycle()
                    // Render the selected region directly from the PDF at output resolution.
                    val canvasSize = PdfLayout.cappedViewport(viewportWidth, viewportHeight)
                    val scale = minOf(
                        canvasSize.width.toFloat() / slice.width,
                        canvasSize.height.toFloat() / slice.height,
                    )
                    val matrix = android.graphics.Matrix().apply {
                        setScale(scale * source.width / page.width, scale * source.height / page.height)
                        postTranslate(
                            (canvasSize.width - slice.width * scale) / 2f - slice.left * scale,
                            -slice.top * scale,
                        )
                    }
                    val rendered = Bitmap.createBitmap(canvasSize.width, canvasSize.height, Bitmap.Config.ARGB_8888)
                    val fitted = try {
                        rendered.eraseColor(Color.WHITE)
                        val left = ((canvasSize.width - slice.width * scale) / 2f).toInt().coerceAtLeast(0)
                        val right = kotlin.math.ceil(left + slice.width * scale).toInt().coerceIn(left + 1, canvasSize.width)
                        val bottom = kotlin.math.ceil(slice.height * scale).toInt().coerceIn(1, canvasSize.height)
                        page.render(rendered, android.graphics.Rect(left, 0, right, bottom), matrix, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                        rendered.copy(Bitmap.Config.RGB_565, false)
                    } finally {
                        rendered.recycle()
                    }
                    return PdfRenderResult(fitted, count, cursor)
                }
            }
        }
    }

}
