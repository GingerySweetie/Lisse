package com.gingery.wisteria.widget

data class TextPage(
    val start: Int,
    val end: Int,
    val text: String,
)

/**
 * Offset-preserving pager. Page [start]/[end] always index the original
 * book string so widget progress stays compatible with the in-app reader.
 */
object TextPaginator {
    fun interface WidthMeasurer {
        fun measure(text: String): Float
    }

    fun charsPerLine(widthPx: Int, fontSizePx: Float): Int {
        val em = fontSizePx.coerceAtLeast(8f)
        return ((widthPx.coerceAtLeast(24) / (em * 0.92f)).toInt()).coerceAtLeast(4)
    }

    fun linesPerPage(heightPx: Int, lineHeightPx: Float): Int {
        val line = lineHeightPx.coerceAtLeast(10f)
        return (heightPx.coerceAtLeast(24) / line).toInt().coerceAtLeast(1)
    }

    fun monospaceMeasurer(fontSizePx: Float): WidthMeasurer {
        val em = fontSizePx.coerceAtLeast(8f)
        return WidthMeasurer { text ->
            var width = 0f
            for (ch in text) {
                width += if (ch.code <= 0x7f) em * 0.55f else em
            }
            width
        }
    }

    fun pageAt(
        content: String,
        startOffset: Int,
        widthPx: Int,
        heightPx: Int,
        fontSizePx: Float,
        lineHeightPx: Float,
        measurer: WidthMeasurer = monospaceMeasurer(fontSizePx),
    ): TextPage {
        if (content.isEmpty()) return TextPage(0, 0, "")
        val start = startOffset.coerceIn(0, content.length)
        if (start >= content.length) {
            val last = previousPageStart(content, content.length, widthPx, heightPx, fontSizePx, lineHeightPx, measurer)
            return pageAt(content, last, widthPx, heightPx, fontSizePx, lineHeightPx, measurer)
        }
        val maxLines = linesPerPage(heightPx, lineHeightPx)
        var cursor = start
        var lines = 0
        while (cursor < content.length && lines < maxLines) {
            cursor = nextLineEnd(content, cursor, widthPx.toFloat(), measurer)
            lines += 1
        }
        if (cursor == start && start < content.length) {
            cursor = (start + 1).coerceAtMost(content.length)
        }
        return TextPage(start, cursor, content.substring(start, cursor))
    }

    fun nextPageStart(
        content: String,
        startOffset: Int,
        widthPx: Int,
        heightPx: Int,
        fontSizePx: Float,
        lineHeightPx: Float,
        measurer: WidthMeasurer = monospaceMeasurer(fontSizePx),
    ): Int {
        val page = pageAt(content, startOffset, widthPx, heightPx, fontSizePx, lineHeightPx, measurer)
        return if (page.end >= content.length) page.start else page.end
    }

    fun previousPageStart(
        content: String,
        startOffset: Int,
        widthPx: Int,
        heightPx: Int,
        fontSizePx: Float,
        lineHeightPx: Float,
        measurer: WidthMeasurer = monospaceMeasurer(fontSizePx),
    ): Int {
        if (content.isEmpty() || startOffset <= 0) return 0
        val target = startOffset.coerceAtMost(content.length)
        var start = 0
        var prev = 0
        while (start < target) {
            prev = start
            val page = pageAt(content, start, widthPx, heightPx, fontSizePx, lineHeightPx, measurer)
            if (page.end <= start) break
            if (page.end >= target) return prev
            start = page.end
        }
        return prev
    }

    fun pageStartForOffset(
        content: String,
        offset: Int,
        widthPx: Int,
        heightPx: Int,
        fontSizePx: Float,
        lineHeightPx: Float,
        measurer: WidthMeasurer = monospaceMeasurer(fontSizePx),
    ): Int {
        if (content.isEmpty()) return 0
        val target = offset.coerceIn(0, content.length)
        var start = 0
        while (start < content.length) {
            val page = pageAt(content, start, widthPx, heightPx, fontSizePx, lineHeightPx, measurer)
            if (target < page.end || page.end >= content.length) return page.start
            if (page.end <= start) return start
            start = page.end
        }
        return previousPageStart(content, content.length, widthPx, heightPx, fontSizePx, lineHeightPx, measurer)
    }

    internal fun nextLineEnd(
        content: String,
        start: Int,
        widthPx: Float,
        measurer: WidthMeasurer,
    ): Int {
        if (start >= content.length) return content.length
        if (content[start] == '\n') return start + 1
        var end = start
        var lastBreak = -1
        while (end < content.length) {
            val ch = content[end]
            if (ch == '\n') return end + 1
            val next = end + 1
            val slice = content.substring(start, next)
            if (measurer.measure(slice) > widthPx && end > start) {
                return if (lastBreak > start) lastBreak else end
            }
            if (ch == ' ' || ch == '\t') lastBreak = next
            end = next
        }
        return content.length
    }

    /** Light display cleanup. Does not change stored offsets. */
    fun displayText(slice: String): String {
        return slice
            .replace(Regex("^#{1,6}\\s+", RegexOption.MULTILINE), "")
            .replace(Regex("\\*\\*([^*]+)\\*\\*"), "$1")
            .replace(Regex("`([^`]+)`"), "$1")
            .trimEnd()
    }
}
