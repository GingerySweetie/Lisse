package com.gingery.wisteria.widget

import java.io.File
import java.io.FileOutputStream

/** Crash-safe replace: write a sibling temp file, fsync, then rename over the destination. */
object FileAtomic {
    fun write(file: File, text: String) {
        file.parentFile?.mkdirs()
        val tmp = File(file.parentFile, "${file.name}.tmp")
        FileOutputStream(tmp).use { out ->
            out.write(text.toByteArray(Charsets.UTF_8))
            out.flush()
            out.fd.sync()
        }
        if (file.exists()) {
            val bak = File(file.parentFile, "${file.name}.bak")
            bak.delete()
            file.renameTo(bak)
        }
        if (!tmp.renameTo(file)) {
            tmp.copyTo(file, overwrite = true)
            tmp.delete()
        }
        File(file.parentFile, "${file.name}.bak").delete()
    }

    fun read(file: File): String? {
        if (file.exists()) return file.readText(Charsets.UTF_8)
        val bak = File(file.parentFile, "${file.name}.bak")
        if (bak.exists()) return bak.readText(Charsets.UTF_8)
        return null
    }
}
