package com.reductivist.switchback.recorder

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile

/**
 * The one way the recorder replaces a file, adds a line beside a track and resumes a track. No
 * Android classes, so the JVM tests run it.
 */
object AtomicFile {

    /**
     * Writes [text] to `<name>.tmp`, flushes it to disk, then renames it over [target]. The target
     * is never deleted first, so a crash or a failed rename leaves the old file whole. Throws
     * [IOException] when the write or the rename fails; the temp file is removed.
     */
    fun write(target: File, text: String) {
        val temp = File(target.parentFile, "${target.name}.tmp")
        try {
            FileOutputStream(temp).use { out ->
                out.write(text.toByteArray(Charsets.UTF_8))
                out.flush()
                out.fd.sync()
            }
            if (!temp.renameTo(target)) throw IOException("could not write ${target.name}")
        } catch (e: IOException) {
            temp.delete()
            throw e
        }
    }

    /**
     * Adds one line and flushes it to disk. A line left torn by a kill or a full disk is cut
     * first, so the new one is not glued to it and lost with it.
     */
    fun appendLine(file: File, text: String) {
        trimToLastNewline(file)
        FileOutputStream(file, true).use {
            it.write((text + "\n").toByteArray(Charsets.UTF_8))
            it.fd.sync()
        }
    }

    /**
     * Cuts a track file back to its last newline, so a line left half written by a dead battery
     * or a killed process does not glue itself to the next fix. Returns the bytes removed.
     */
    fun trimToLastNewline(file: File): Long {
        if (!file.isFile) return 0
        RandomAccessFile(file, "rw").use { f ->
            val size = f.length()
            if (size == 0L) return 0
            f.seek(size - 1)
            if (f.read() == '\n'.code) return 0
            var pos = size - 1
            val chunk = ByteArray(4096)
            while (pos > 0) {
                val from = maxOf(0L, pos - chunk.size)
                val len = (pos - from).toInt()
                f.seek(from)
                f.readFully(chunk, 0, len)
                for (i in len - 1 downTo 0) {
                    if (chunk[i] == '\n'.code.toByte()) {
                        val keep = from + i + 1
                        f.setLength(keep)
                        return size - keep
                    }
                }
                pos = from
            }
            f.setLength(0)
            return size
        }
    }
}
