package com.gingery.wisteria.plugins

import android.graphics.Color
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/** Tint the two existing system bars without changing window geometry. */
@CapacitorPlugin(name = "SystemBars")
class SystemBarsPlugin : Plugin() {

    @PluginMethod
    fun setColor(call: PluginCall) {
        val color = call.getString("color")
        if (color == null) {
            call.reject("color is required")
            return
        }
        val dark = call.getBoolean("dark", true) ?: true
        val a = activity
        if (a == null) {
            call.reject("no activity")
            return
        }
        a.runOnUiThread {
            try {
                val parsed = Color.parseColor(color)
                val bottom = Color.parseColor(call.getString("navigationColor") ?: color)
                val bottomDark = call.getBoolean("navigationDark", dark) ?: dark
                @Suppress("DEPRECATION")
                a.window.statusBarColor = parsed
                @Suppress("DEPRECATION")
                a.window.navigationBarColor = bottom
                val controller = WindowInsetsControllerCompat(a.window, a.window.decorView)
                controller.isAppearanceLightStatusBars = dark
                controller.isAppearanceLightNavigationBars = bottomDark
                call.resolve()
            } catch (e: IllegalArgumentException) {
                call.reject("invalid color: $color")
            }
        }
    }
}
