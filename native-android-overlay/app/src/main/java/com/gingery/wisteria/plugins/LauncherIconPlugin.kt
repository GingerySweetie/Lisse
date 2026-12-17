package com.gingery.wisteria.plugins

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * Switches the single enabled launcher alias. MainActivity itself has no
 * LAUNCHER filter, so the desktop shows either Wisteria or Ripple, not both.
 *
 * Enable the target alias before disabling the previous one, and never kill
 * the process: the running activity, deep links, and notification taps stay
 * on MainActivity.
 */
@CapacitorPlugin(name = "LauncherIcon")
class LauncherIconPlugin : Plugin() {

    @PluginMethod
    fun setSkin(call: PluginCall) {
        val skin = call.getString("skin")
        if (skin != LauncherSkin.WISTERIA && skin != LauncherSkin.RIPPLE) {
            call.reject("unknown skin")
            return
        }
        val ctx = context
        if (ctx == null) {
            call.reject("no context")
            return
        }
        try {
            val changed = LauncherSkin.apply(ctx, skin)
            val result = JSObject()
            result.put("skin", skin)
            result.put("changed", changed)
            call.resolve(result)
        } catch (e: IllegalArgumentException) {
            call.reject(e.message)
        }
    }
}

object LauncherSkin {
    const val WISTERIA = "wisteria"
    const val RIPPLE = "ripple"

    private const val PKG = "com.gingery.wisteria"
    private val lock = Any()

    fun apply(context: Context, skin: String): Boolean {
        if (skin != WISTERIA && skin != RIPPLE) {
            throw IllegalArgumentException("unknown skin")
        }
        // Plugin calls arrive on a background thread. Rapid skin taps must
        // not interleave two enable/disable pairs and leave both aliases off.
        synchronized(lock) {
            val pm = context.packageManager
            val wisteria = ComponentName(PKG, "$PKG.WisteriaLauncher")
            val ripple = ComponentName(PKG, "$PKG.RippleLauncher")
            val enable = if (skin == RIPPLE) ripple else wisteria
            val disable = if (skin == RIPPLE) wisteria else ripple
            val enableDefault = enable == wisteria
            val disableDefault = disable == wisteria
            if (isEffectivelyEnabled(pm, enable, enableDefault) &&
                !isEffectivelyEnabled(pm, disable, disableDefault)
            ) {
                return false
            }
            // Target first, then the old entry, so a crash between the two
            // calls leaves two icons rather than none. DONT_KILL_APP keeps
            // the foreground MainActivity (and its back stack) alive.
            // Notification taps that already hold MainActivity.class stay
            // valid; getLaunchIntentForPackage follows whichever alias is left.
            pm.setComponentEnabledSetting(
                enable,
                PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
                PackageManager.DONT_KILL_APP,
            )
            pm.setComponentEnabledSetting(
                disable,
                PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                PackageManager.DONT_KILL_APP,
            )
            return true
        }
    }

    private fun isEffectivelyEnabled(
        pm: PackageManager,
        component: ComponentName,
        manifestDefault: Boolean,
    ): Boolean {
        return when (pm.getComponentEnabledSetting(component)) {
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
            PackageManager.COMPONENT_ENABLED_STATE_DISABLED -> false
            else -> manifestDefault
        }
    }
}
