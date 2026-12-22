package com.gingery.wisteria.plugins

import android.view.KeyEvent
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/** Optional volume-key paging while a book is open. Off by default. */
@CapacitorPlugin(name = "ReaderKeys")
class ReaderKeysPlugin : Plugin() {
    @Volatile
    var enabled: Boolean = false
        private set

    @PluginMethod
    fun setEnabled(call: PluginCall) {
        enabled = call.getBoolean("enabled", false) ?: false
        call.resolve()
    }

    fun consume(event: KeyEvent): Boolean {
        if (!enabled) return false
        val code = event.keyCode
        if (code != KeyEvent.KEYCODE_VOLUME_UP && code != KeyEvent.KEYCODE_VOLUME_DOWN) {
            return false
        }
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            val data = JSObject()
            data.put("direction", if (code == KeyEvent.KEYCODE_VOLUME_UP) "up" else "down")
            notifyListeners("volume", data)
        }
        return true
    }

    override fun handleOnDestroy() {
        enabled = false
        super.handleOnDestroy()
    }
}
