package com.gingery.wisteria.widget

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color

data class WidgetPalette(
    val background: Int,
    val title: Int,
    val body: Int,
    val muted: Int,
    val button: Int,
    val buttonText: Int,
)

object WidgetSkin {
    private const val PKG = "com.gingery.wisteria"

    fun current(context: Context): String {
        val pm = context.packageManager
        val ripple = ComponentName(PKG, "$PKG.RippleLauncher")
        return when (pm.getComponentEnabledSetting(ripple)) {
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> "ripple"
            else -> "wisteria"
        }
    }

    fun palette(skin: String): WidgetPalette {
        return if (skin == "ripple") {
            WidgetPalette(
                background = Color.parseColor("#F4F7FA"),
                title = Color.parseColor("#1A2834"),
                body = Color.parseColor("#2A3A48"),
                muted = Color.parseColor("#5C7080"),
                button = Color.parseColor("#698AAB"),
                buttonText = Color.parseColor("#FFFFFF"),
            )
        } else {
            WidgetPalette(
                background = Color.parseColor("#F5F0FA"),
                title = Color.parseColor("#1A1025"),
                body = Color.parseColor("#33283F"),
                muted = Color.parseColor("#5C4F6E"),
                button = Color.parseColor("#7C69A0"),
                buttonText = Color.parseColor("#FFFFFF"),
            )
        }
    }
}
