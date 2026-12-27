package com.gingery.wisteria.plugins

import android.content.Context
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

/** App-private, no backup. A room contains dialogue, the pinned revision and
 * staged edits, never launch parameters or auth headers. */
internal class WorkshopRooms(context: Context) {
    private val root = File(context.noBackupFilesDir, "workshop-rooms").apply { mkdirs() }
    private fun file(id: String): AtomicFile {
        require(UUID.fromString(id).toString() == id)
        return AtomicFile(File(root,id))
    }
    fun save(room: JSONObject) {
        val id = room.optString("roomId")
        if (id.isEmpty()) return
        room.put("updated",System.currentTimeMillis())
        val f = file(id)
        val stream = f.startWrite()
        try {
            stream.write(room.toString().toByteArray())
            f.finishWrite(stream)
        } catch (e: Exception) {
            f.failWrite(stream)
            throw e
        }
    }
    fun load(id: String): JSONObject {
        val room = JSONObject(file(id).readFully().decodeToString())
        require(room.getString("roomId") == id)
        if (room.optBoolean("running")) room.put("phase","上次运行中断，可继续")
        return room.put("running",false).put("pausing",false)
    }
    fun remove(id: String) = file(id).delete()
    fun ids() = root.listFiles()?.filter { it.name.length == 36 }?.sortedByDescending { it.lastModified() }?.map { it.name }.orEmpty()
    fun list(): JSONArray {
        val out = JSONArray()
        for (id in ids()) {
            val room = runCatching { load(id) }.getOrNull() ?: continue
            out.put(JSONObject().put("id",id).put("repo",room.optString("repo"))
                .put("title",room.optString("goal").take(48)))
        }
        return out
    }
}
