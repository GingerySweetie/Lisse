package com.gingery.wisteria.widget

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.CheckBox
import android.widget.ListView
import android.widget.SeekBar
import android.widget.TextView
import com.gingery.wisteria.MainActivity
import com.gingery.wisteria.R

class ReaderWidgetConfigActivity : Activity() {
    private var widgetId = AppWidgetManager.INVALID_APPWIDGET_ID
    private var selected: CatalogBook? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setResult(RESULT_CANCELED)
        widgetId = intent?.getIntExtra(
            AppWidgetManager.EXTRA_APPWIDGET_ID,
            AppWidgetManager.INVALID_APPWIDGET_ID,
        ) ?: AppWidgetManager.INVALID_APPWIDGET_ID
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish()
            return
        }
        if (intent?.action != null &&
            intent.action != AppWidgetManager.ACTION_APPWIDGET_CONFIGURE &&
            intent.action != Intent.ACTION_MAIN
        ) {
            finish()
            return
        }
        setContentView(R.layout.reader_widget_config)
        val store = ReaderWidgetStore(this)
        val books = store.catalog().filter { it.format != "dict" }
        val empty = findViewById<TextView>(R.id.config_empty)
        val list = findViewById<ListView>(R.id.config_list)
        val font = findViewById<SeekBar>(R.id.config_font)
        val fontLabel = findViewById<TextView>(R.id.config_font_label)
        val segmented = findViewById<CheckBox>(R.id.config_segmented)
        val crop = findViewById<CheckBox>(R.id.config_crop)
        val save = findViewById<Button>(R.id.config_save)
        val existing = store.widgetConfig(widgetId)
        font.progress = (existing.fontSize - 12).coerceIn(0, 16)
        fontLabel.text = "字号 ${existing.fontSize}"
        segmented.isChecked = existing.pdfSegmented
        crop.isChecked = existing.cropMargins
        font.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                fontLabel.text = "字号 ${progress + 12}"
            }
            override fun onStartTrackingTouch(seekBar: SeekBar?) {}
            override fun onStopTrackingTouch(seekBar: SeekBar?) {}
        })

        if (books.isEmpty()) {
            empty.visibility = View.VISIBLE
            empty.text = "书架还没同步。请先打开应用，再回来添加小组件。"
            list.visibility = View.GONE
        } else {
            empty.visibility = View.GONE
            val labels = books.map { book ->
                val kind = if (book.format == "pdf") "PDF" else "正文"
                "$kind · ${book.title}"
            }
            list.adapter = ArrayAdapter(this, android.R.layout.simple_list_item_single_choice, labels)
            list.choiceMode = ListView.CHOICE_MODE_SINGLE
            val preselect = books.indexOfFirst { it.id == existing.bookId }
            if (preselect >= 0) {
                list.setItemChecked(preselect, true)
                selected = books[preselect]
            }
            list.onItemClickListener = AdapterView.OnItemClickListener { _, _, position, _ ->
                selected = books[position]
            }
        }

        save.setOnClickListener {
            val book = selected
            if (book == null) {
                empty.visibility = View.VISIBLE
                empty.text = if (books.isEmpty()) empty.text else "请先选一本书"
                return@setOnClickListener
            }
            val progress = store.progress(book.id)?.position ?: book.lastPosition
            store.saveWidgetConfig(
                WidgetConfig(
                    widgetId = widgetId,
                    bookId = book.id,
                    fontSize = font.progress + 12,
                    pdfSegmented = segmented.isChecked,
                    cropMargins = crop.isChecked,
                    textStart = progress,
                    pdfSegment = 0,
                ),
            )
            store.putProgress(BookProgress(book.id, progress, System.currentTimeMillis()))
            if (!store.hasBookFile(book)) {
                val launch = Intent(this, MainActivity::class.java).apply {
                    action = ReaderWidgetRenderer.ACTION_OPEN
                    putExtra("prepareBookId", book.id)
                    putExtra(ReaderWidgetRenderer.EXTRA_WIDGET_ID, widgetId)
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                }
                startActivity(launch)
            }
            ReaderWidgetUpdater.update(this, intArrayOf(widgetId))
            val result = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)
            setResult(RESULT_OK, result)
            finish()
        }
    }
}
