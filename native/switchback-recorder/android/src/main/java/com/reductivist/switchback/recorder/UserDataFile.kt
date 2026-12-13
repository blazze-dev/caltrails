package com.reductivist.switchback.recorder

import java.io.File
import org.json.JSONObject

/**
 * The lists, completed hikes and settings document: `{schema, data, revision, savedAt}` in
 * `userdata.json`, with the last good copy in `userdata.json.bak`. No Android classes, so the JVM
 * tests run it.
 *
 * A document that exists but cannot be read is never replaced by an empty one: reads say so
 * (`unreadable`), saves refuse (`UNREADABLE`), and the bad file is kept as `userdata.json.corrupt`.
 */
object UserDataFile {
    const val SCHEMA = 1

    private fun readJson(file: File): JSONObject? =
        try {
            if (file.isFile) JSONObject(file.readText()) else null
        } catch (e: Exception) {
            null
        }

    private fun bakOf(file: File) = File(file.parentFile, "${file.name}.bak")

    private fun empty() = JSONObject().put("schema", SCHEMA).put("data", JSONObject()).put("revision", 0).put("savedAt", JSONObject.NULL)

    /** True when a document file is there but neither it nor its backup parses. */
    fun isUnreadable(file: File): Boolean = (file.isFile || bakOf(file).isFile) && readJson(file) == null && readJson(bakOf(file)) == null

    fun get(file: File): JSONObject {
        val doc = readJson(file) ?: readJson(bakOf(file))
        if (doc != null) return doc
        return empty().also { if (isUnreadable(file)) it.put("unreadable", true) }
    }

    fun set(file: File, data: JSONObject, expectRevision: Int?, maxBytes: Long, now: Long): JSONObject {
        if (isUnreadable(file)) {
            // Keep what is there for a person to look at, then refuse: saving would erase every list.
            if (file.isFile) runCatching { file.copyTo(File(file.parentFile, "${file.name}.corrupt"), overwrite = true) }
            throw TrackLibrary.Refusal("User data exists but cannot be read; nothing was saved", "UNREADABLE")
        }
        val current = get(file)
        if (current.optInt("schema", SCHEMA) > SCHEMA) throw TrackLibrary.Refusal("User data was written by a newer CalTrails", "NEWER")
        val revision = current.optInt("revision", 0)
        if (expectRevision != null && expectRevision != revision) throw TrackLibrary.Refusal("User data changed since revision $expectRevision (now $revision)", "CONFLICT")
        if (data.toString().length > maxBytes) throw TrackLibrary.Refusal("User data is larger than 4 MB", "TOO_LARGE")
        val doc = JSONObject().put("schema", SCHEMA).put("data", data).put("revision", revision + 1).put("savedAt", now)
        // Only a copy that parses becomes the backup, so a bad file never replaces a good one.
        if (readJson(file) != null) file.copyTo(bakOf(file), overwrite = true)
        AtomicFile.write(file, doc.toString(2))
        return doc
    }
}
