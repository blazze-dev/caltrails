package com.reductivist.switchback.recorder

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Log
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

/**
 * Your hikes on disk, next to the recorder's files (PLAN.md decision 15):
 * - `tracks/<id>.jsonl` and `tracks/<id>.meta.json`, written by [RecorderService] or by an import.
 *   Title, notes, trim and activity live in the meta file. Beside them, from Phase 3:
 *   `<id>.route.json`, `<id>.marks.jsonl`, `<id>.events.jsonl` and `tracks/photos/<id>/`, which
 *   move with the track into and out of the trash and go with it when the trash is purged.
 * - `tracks/.trash/`: deleted tracks, kept 30 days so a delete can be undone, then removed.
 * - `routes/<id>.geojson`: imported files kept as routes to follow (Phase 3).
 * - `userdata.json`: lists and settings, one JSON document with a revision number.
 * All of it sits in the app's external files folder, so `adb install -r` keeps it and adb can
 * read it. Every method runs on Capacitor's plugin thread, one at a time.
 */
class TrackLibrary(private val context: Context) {

    class Refusal(message: String, val code: String) : Exception(message)

    companion object {
        val HIKE_ID = Regex("^[A-Za-z0-9_-]{1,64}$")
        const val TRASH_DAYS = 30
        private const val DAY_MS = 86_400_000L
        private const val MAX_TITLE = 200
        private const val MAX_NOTES = 10_000
        /** 16 MB is about 150,000 GPX points, 80 hours at one fix every 2 s, and well inside the heap. */
        private const val MAX_IMPORT_BYTES = 16L shl 20
        private const val MAX_USERDATA_BYTES = 4L shl 20
    }

    private val tracks: File get() = RecorderService.tracksDir(context)
    private val trash: File get() = File(tracks, ".trash").also { if (!it.isDirectory) it.mkdirs() }
    private val routes: File
        get() = (context.getExternalFilesDir("routes") ?: File(context.filesDir, "routes")).also { if (!it.isDirectory) it.mkdirs() }
    private val userData: File
        get() = File(context.getExternalFilesDir(null) ?: context.filesDir, "userdata.json")

    // ---- small file helpers ------------------------------------------------------------------

    private fun readJson(file: File): JSONObject? =
        try {
            if (file.isFile) JSONObject(file.readText()) else null
        } catch (e: Exception) {
            Log.e(RecorderService.TAG, "unreadable ${file.name}", e)
            null
        }

    /** Writes through a temporary file and a rename, so a crash never leaves half a file. */
    private fun writeAtomic(target: File, text: String) {
        val temp = File(target.parentFile, "${target.name}.tmp")
        temp.writeText(text)
        // rename(2) replaces the target in one step; the target is never deleted first, so a
        // failure leaves the old file whole.
        if (!temp.renameTo(target)) {
            temp.delete()
            throw IOException("could not write ${target.name}")
        }
    }

    private fun recordingId(): String? =
        RecorderService.snapshot?.hikeId ?: RecorderService.prefs(context).getString(RecorderService.PREF_ACTIVE, null)

    private fun checkId(hikeId: String?): String {
        if (hikeId == null || !HIKE_ID.matches(hikeId)) throw Refusal("hikeId must be 1 to 64 letters, digits, dashes or underscores", "INVALID")
        return hikeId
    }

    private fun countLines(file: File): Int {
        var count = 0
        file.inputStream().buffered().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                for (i in 0 until read) if (buffer[i] == '\n'.code.toByte()) count++
            }
        }
        return count
    }

    private fun firstLastTime(file: File): Pair<Long?, Long?> {
        var first: Long? = null
        var last: Long? = null
        file.useLines { lines ->
            for (line in lines) {
                val p = TrackFormats.parseFixLine(line) ?: continue
                if (first == null) first = p.t
                last = p.t
            }
        }
        return first to last
    }

    // ---- listing -----------------------------------------------------------------------------

    /** One track's summary: its meta file plus what the track file itself says. */
    private fun summary(dir: File, id: String, recording: String?): JSONObject {
        val track = File(dir, "$id.jsonl")
        val meta = readJson(File(dir, "$id.meta.json")) ?: JSONObject()
        val out = JSONObject()
        val keys = meta.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            out.put(k, meta.get(k))
        }
        out.put("hikeId", id)
        out.put("bytes", track.length())
        out.put("recording", id == recording)
        if (!meta.has("startedAt") || !meta.has("fixes") || id == recording) {
            // An older track without a meta file, or one still growing: read the file itself.
            out.put("fixes", countLines(track))
            if (!meta.has("startedAt")) {
                val (first, last) = firstLastTime(track)
                out.put("startedAt", first ?: track.lastModified())
                if (!meta.has("stoppedAt") && id != recording) out.put("stoppedAt", last ?: JSONObject.NULL)
            }
        }
        if (!out.has("source")) out.put("source", "recorded")
        if (!out.has("title")) out.put("title", JSONObject.NULL)
        if (!out.has("notes")) out.put("notes", JSONObject.NULL)
        if (!out.has("trimStart")) out.put("trimStart", JSONObject.NULL)
        if (!out.has("trimEnd")) out.put("trimEnd", JSONObject.NULL)
        if (out.optString("activity") !in RecorderService.ACTIVITIES) out.put("activity", "hike")
        if (!out.has("route")) out.put("route", JSONObject.NULL)
        out.put("marks", lineCount(File(dir, "$id.marks.jsonl")))
        // A debug replay is a test track; the meta file keeps what it replayed.
        out.put("replay", meta.has("replay"))
        return out
    }

    private fun lineCount(file: File): Int = if (file.isFile) file.readLines().count { it.isNotBlank() } else 0

    private fun sidecars(id: String) = listOf("$id.jsonl", "$id.meta.json", "$id.route.json", "$id.marks.jsonl", "$id.events.jsonl")

    private fun photos(dir: File, id: String) = File(File(dir, "photos"), id)

    private fun ids(dir: File): List<String> =
        (dir.listFiles() ?: emptyArray())
            .filter { it.isFile && it.name.endsWith(".jsonl") }
            .map { it.name.removeSuffix(".jsonl") }
            .filter { HIKE_ID.matches(it) }

    /** Every track, newest first, and the trash with the day each one goes for good. */
    fun list(): JSONObject {
        purgeTrash()
        val recording = recordingId()
        val live = ids(tracks).map { summary(tracks, it, recording) }.sortedByDescending { it.optLong("startedAt") }
        val bin = ids(trash).map { id ->
            summary(trash, id, null).also { s ->
                val deletedAt = deletedAtOf(id)
                s.put("deletedAt", deletedAt ?: JSONObject.NULL)
                // No recorded deletion time: kept until restored, never purged.
                s.put("purgeAt", deletedAt?.let { it + TRASH_DAYS * DAY_MS } ?: JSONObject.NULL)
            }
        }.sortedByDescending { it.optLong("deletedAt") }
        return JSONObject().put("tracks", JSONArray(live)).put("trash", JSONArray(bin))
    }

    // ---- trash -------------------------------------------------------------------------------

    private fun move(fromDir: File, toDir: File, id: String) {
        val moved = mutableListOf<String>()
        var photosMoved = false
        try {
            for (n in sidecars(id)) {
                val src = File(fromDir, n)
                if (!src.exists()) continue
                if (!src.renameTo(File(toDir, n))) throw IOException("could not move $n")
                moved.add(n)
            }
            val src = photos(fromDir, id)
            if (src.isDirectory) {
                val dst = photos(toDir, id)
                dst.parentFile?.mkdirs()
                if (dst.exists() || !src.renameTo(dst)) throw IOException("could not move the photos of $id")
                photosMoved = true
            }
        } catch (e: IOException) {
            for (n in moved) File(toDir, n).renameTo(File(fromDir, n))
            if (photosMoved) photos(toDir, id).renameTo(photos(fromDir, id))
            throw e
        }
    }

    /** Moves a track and its meta file into the trash for 30 days. */
    fun delete(hikeIdIn: String?): JSONObject {
        val id = checkId(hikeIdIn)
        if (id == recordingId()) throw Refusal("$id is recording", "BUSY")
        if (!File(tracks, "$id.jsonl").isFile) throw Refusal("No track $id", "NO_TRACK")
        if (File(trash, "$id.jsonl").exists()) throw Refusal("$id is already in the trash", "EXISTS")
        move(tracks, trash, id)
        val metaFile = File(trash, "$id.meta.json")
        val meta = readJson(metaFile) ?: JSONObject().put("hikeId", id)
        val now = System.currentTimeMillis()
        meta.put("deletedAt", now)
        try {
            writeAtomic(metaFile, meta.toString(2))
        } catch (e: Exception) {
            // Without its deletion time a trashed track could never be purged safely: put it back.
            try {
                move(trash, tracks, id)
            } catch (back: Exception) {
                Log.e(RecorderService.TAG, "$id left in the trash without a deletion time; it is never purged", back)
            }
            throw e
        }
        return JSONObject().put("hikeId", id).put("deletedAt", now).put("purgeAt", now + TRASH_DAYS * DAY_MS)
    }

    /** The deletion time written when the track's move into the trash succeeded, or null. */
    private fun deletedAtOf(id: String): Long? {
        val v = readJson(File(trash, "$id.meta.json"))?.opt("deletedAt")
        return (v as? Number)?.toLong()?.takeIf { it > 0 }
    }

    /** Brings a track back from the trash. */
    fun restore(hikeIdIn: String?): JSONObject {
        val id = checkId(hikeIdIn)
        if (!File(trash, "$id.jsonl").isFile) throw Refusal("$id is not in the trash", "NO_TRACK")
        if (File(tracks, "$id.jsonl").exists()) throw Refusal("A track $id already exists", "EXISTS")
        val key = readJson(File(trash, "$id.meta.json"))?.optString("importKey").orEmpty()
        if (key.isNotEmpty() && ids(tracks).any { readJson(File(tracks, "$it.meta.json"))?.optString("importKey") == key })
            throw Refusal("A copy of this file is already in your hikes", "EXISTS")
        move(trash, tracks, id)
        val metaFile = File(tracks, "$id.meta.json")
        readJson(metaFile)?.let {
            it.remove("deletedAt")
            writeAtomic(metaFile, it.toString(2))
        }
        return summary(tracks, id, recordingId())
    }

    /** Removes trashed tracks deleted more than 30 days ago. Returns how many went. */
    fun purgeTrash(now: Long = System.currentTimeMillis()): Int {
        var gone = 0
        for (id in ids(trash)) {
            // The only way a track file is ever removed: a trash entry whose move succeeded (its
            // deletion time was written after the move) more than 30 days ago. No time, no purge.
            if (TrackFormats.purgeable(deletedAtOf(id), now, TRASH_DAYS)) {
                // The track file goes first: anything left after a failure is a sidecar, never
                // listed as a track.
                File(trash, "$id.jsonl").delete()
                for (n in sidecars(id).drop(1)) File(trash, n).delete()
                photos(trash, id).takeIf { it.isDirectory }?.deleteRecursively()
                gone++
            }
        }
        return gone
    }

    // ---- title, notes, trim ------------------------------------------------------------------

    /**
     * Sets any of title, notes, trimStart and trimEnd in the meta file. A field passed as null is
     * cleared; a field left out is kept. Trim times are epoch ms (app/src/shared/stats.ts).
     */
    fun setInfo(hikeIdIn: String?, info: JSONObject): JSONObject {
        val id = checkId(hikeIdIn)
        if (id == recordingId()) throw Refusal("$id is recording; its meta file belongs to the recorder until it stops", "BUSY")
        val track = File(tracks, "$id.jsonl")
        if (!track.isFile) throw Refusal("No track $id", "NO_TRACK")
        val metaFile = File(tracks, "$id.meta.json")
        val meta = readJson(metaFile) ?: JSONObject().put("hikeId", id)
        for ((key, max) in listOf("title" to MAX_TITLE, "notes" to MAX_NOTES)) {
            if (!info.has(key)) continue
            if (info.isNull(key)) meta.remove(key)
            else {
                val v = info.optString(key).trim()
                if (v.length > max) throw Refusal("$key is longer than $max characters", "INVALID")
                if (v.isEmpty()) meta.remove(key) else meta.put(key, v)
            }
        }
        for (key in listOf("trimStart", "trimEnd")) {
            if (!info.has(key)) continue
            if (info.isNull(key)) meta.remove(key)
            else {
                val v = info.opt(key)
                if (v !is Number) throw Refusal("$key must be a time in epoch milliseconds", "INVALID")
                meta.put(key, v.toLong())
            }
        }
        if (info.has("activity")) {
            val a = info.optString("activity")
            if (a !in RecorderService.ACTIVITIES) throw Refusal("activity must be one of ${RecorderService.ACTIVITIES.joinToString()}", "INVALID")
            meta.put("activity", a)
        }
        val start = if (meta.has("trimStart")) meta.getLong("trimStart") else null
        val end = if (meta.has("trimEnd")) meta.getLong("trimEnd") else null
        if (start != null && end != null && start >= end) throw Refusal("trimStart must come before trimEnd", "INVALID")
        meta.put("editedAt", System.currentTimeMillis())
        writeAtomic(metaFile, meta.toString(2))
        return summary(tracks, id, recordingId())
    }

    // ---- marks, events and stats (Phase 3) -----------------------------------------------------

    private fun liveTrack(hikeIdIn: String?): String {
        val id = checkId(hikeIdIn)
        if (!File(tracks, "$id.jsonl").isFile) throw Refusal("No track $id", "NO_TRACK")
        return id
    }

    fun readMarks(hikeIdIn: String?): JSONObject {
        val id = liveTrack(hikeIdIn)
        return JSONObject().put("marks", Marks.read(File(tracks, "$id.marks.jsonl"), photos(tracks, id)))
    }

    /** Takes a waypoint of a saved hike out (B4). The hike being recorded goes through the service. */
    fun removeWaypoint(hikeIdIn: String?, t: Long): JSONObject {
        val id = liveTrack(hikeIdIn)
        return JSONObject().put("removed", Marks.removeWaypoint(File(tracks, "$id.marks.jsonl"), t))
    }

    fun readEvents(hikeIdIn: String?): JSONObject {
        val id = liveTrack(hikeIdIn)
        val file = File(tracks, "$id.events.jsonl")
        val out = JSONArray()
        if (file.isFile) for (line in file.readLines()) {
            if (line.isBlank()) continue
            try {
                out.put(JSONObject(line))
            } catch (_: Exception) {
            }
        }
        return JSONObject().put("events", out)
    }

    /**
     * The Kotlin stats over a whole track, as the hike page computes them (start and stop from
     * the meta file, its trim, points without accuracy counted only for imports unless asked).
     */
    fun trackStats(hikeIdIn: String?, acceptMissing: Boolean?, terrain: TerrainSampler?): JSONObject {
        val id = liveTrack(hikeIdIn)
        val meta = readJson(File(tracks, "$id.meta.json")) ?: JSONObject()
        val num = { k: String -> if (meta.has(k) && !meta.isNull(k)) meta.optLong(k) else null }
        val stats = TrackStats(TrackStats.Options(
            trimStart = num("trimStart"),
            trimEnd = num("trimEnd"),
            startedAt = num("startedAt"),
            stoppedAt = num("stoppedAt"),
            terrainAt = terrain?.let { t -> { lat: Double, lon: Double -> t.at(lat, lon) } },
            acceptMissingAccuracy = acceptMissing ?: (meta.optString("source") == "import"),
        ))
        File(tracks, "$id.jsonl").useLines { lines ->
            for (line in lines) {
                val f = TrackFormats.parseFix(line) ?: continue
                stats.push(TrackStats.In(f.t, f.lat, f.lon, f.alt, f.acc, f.hPa))
            }
        }
        val s = stats.snapshot()
        return JSONObject()
            .put("distanceM", s.distanceM).put("movingS", s.movingS).put("climbM", s.climbM).put("descentM", s.descentM)
            .put("fixes", s.fixes).put("goodFixes", s.goodFixes).put("elevationSource", s.elevationSource)
            .put("totalS", s.totalS).put("highPointM", s.highPointM ?: JSONObject.NULL)
            .put("distanceAllM", s.distanceAllM)
    }

    /**
     * A photo whose camera came back while the recorder was gone (or the activity was killed):
     * its mark takes the photo file's time and the track's good fix nearest it, as the
     * recorder's own path does.
     */
    fun finishPhoto(hikeId: String, fileName: String, takenAt: Long): JSONObject? {
        val id = checkId(hikeId)
        val marks = File(tracks, "$id.marks.jsonl")
        if (Marks.hasPhoto(marks, fileName)) return null
        val fix = Marks.nearestFix(File(tracks, "$id.jsonl"), takenAt) ?: return null
        val speed = readJson(File(tracks, "$id.meta.json"))?.optJSONObject("replay")?.optDouble("speed", 1.0) ?: 1.0
        val mark = Marks.make(marks, "photo", null, fix.lat, fix.lon, fix.acc, fix.alt, Marks.trackTime(fix, takenAt, speed), fileName)
        java.io.FileOutputStream(marks, true).use { it.write((mark.toString() + "\n").toByteArray(Charsets.UTF_8)) }
        return Marks.resolve(mark, photos(tracks, id))
    }

    // ---- import ------------------------------------------------------------------------------

    private fun displayName(uri: Uri): String {
        try {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) c.getString(0)?.let { return it }
            }
        } catch (_: Exception) {
        }
        return uri.lastPathSegment ?: "file"
    }

    private fun stamp(epochMs: Long): String = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.ROOT).format(Date(epochMs))

    /** "i" plus the local time of the first point, with -2, -3 when taken, live or in the trash. */
    private fun freeTrackId(firstT: Long): String {
        val base = "i${stamp(firstT)}"
        var id = base
        var n = 2
        while (File(tracks, "$id.jsonl").exists() || File(trash, "$id.jsonl").exists()) id = "$base-${n++}"
        return id
    }

    private fun freeRouteId(now: Long): String {
        val base = "r${stamp(now)}"
        var id = base
        var n = 2
        while (File(routes, "$id.geojson").exists()) id = "$base-${n++}"
        return id
    }

    private fun sha256(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    /** Live track or route already made from this piece of this file, if any. */
    private fun existingImport(key: String): String? {
        for (id in ids(tracks)) if (readJson(File(tracks, "$id.meta.json"))?.optString("importKey") == key) return id
        for (f in routes.listFiles() ?: emptyArray()) {
            if (!f.name.endsWith(".geojson")) continue
            if (readJson(f)?.optJSONObject("properties")?.optString("importKey") == key) return f.name.removeSuffix(".geojson")
        }
        return null
    }

    /**
     * Imports picked files. Each GPX track, route or KML placemark becomes a track when every
     * point has a time (unless `asRoute`), otherwise a route to follow. One result per piece, or
     * one per file that could not be read.
     */
    fun importUris(uris: List<Uri>, asRoute: Boolean): JSONArray {
        val results = JSONArray()
        for (uri in uris) {
            val name = displayName(uri)
            val bytes = try {
                context.contentResolver.openInputStream(uri)?.use { input ->
                    val buf = java.io.ByteArrayOutputStream()
                    val chunk = ByteArray(64 * 1024)
                    var total = 0L
                    while (true) {
                        val n = input.read(chunk)
                        if (n < 0) break
                        total += n
                        if (total > MAX_IMPORT_BYTES) throw Refusal("larger than 16 MB", "TOO_LARGE")
                        buf.write(chunk, 0, n)
                    }
                    buf.toByteArray()
                } ?: throw IOException("could not open")
            } catch (e: Throwable) {
                // Throwable: an OutOfMemoryError here must not take the recorder's process down.
                results.put(JSONObject().put("file", name).put("status", "error").put("message", if (e is OutOfMemoryError) "too large to read" else e.message ?: "could not read"))
                continue
            }
            val parsed = try {
                TrackFormats.parse(bytes.inputStream())
            } catch (e: OutOfMemoryError) {
                results.put(JSONObject().put("file", name).put("status", "error").put("message", "too large to read"))
                continue
            } catch (e: Exception) {
                results.put(JSONObject().put("file", name).put("status", "error").put("message", e.message ?: "could not read"))
                continue
            }
            val hash = sha256(bytes)
            val usable = parsed.pieces.filter { it.points.size >= 2 }
            if (usable.isEmpty()) {
                results.put(JSONObject().put("file", name).put("status", "error").put("message", "no track or route with two points or more"))
                continue
            }
            usable.forEachIndexed { index, piece ->
                val key = "$hash:$index"
                val title = (piece.name ?: parsed.name ?: name.substringBeforeLast('.')).trim().take(MAX_TITLE).ifEmpty { "Imported hike" }
                val result = JSONObject().put("file", name).put("format", parsed.format).put("name", title).put("points", piece.points.size)
                val already = existingImport(key)
                if (already != null) {
                    results.put(result.put("status", "duplicate").put("id", already))
                    return@forEachIndexed
                }
                // A copy of this piece in the trash comes back instead of a second copy.
                val trashed = trashedImport(key)
                if (trashed != null) {
                    try {
                        restore(trashed)
                        results.put(result.put("status", "restored").put("kind", "track").put("id", trashed).put("hikeId", trashed))
                    } catch (e: Exception) {
                        results.put(result.put("status", "error").put("message", e.message ?: "could not restore"))
                    }
                    return@forEachIndexed
                }
                try {
                    if (!asRoute && piece.timed) {
                        val id = writeImportedTrack(piece, title, name, parsed.format, key)
                        results.put(result.put("status", "imported").put("kind", "track").put("id", id).put("hikeId", id))
                    } else {
                        val id = writeRoute(piece, title, name, parsed.format, key)
                        results.put(result.put("status", "imported").put("kind", "route").put("id", id).put("routeId", id))
                    }
                } catch (e: Throwable) {
                    results.put(result.put("status", "error").put("message", if (e is OutOfMemoryError) "too large to save" else e.message ?: "could not save"))
                }
            }
        }
        return results
    }

    /** A trashed track made from this piece of this file, if any. */
    private fun trashedImport(key: String): String? =
        ids(trash).firstOrNull { readJson(File(trash, "$it.meta.json"))?.optString("importKey") == key }

    private fun writeImportedTrack(piece: TrackFormats.Piece, title: String, file: String, format: String, key: String): String {
        val first = piece.points.first().t!!
        val last = piece.points.last().t!!
        val id = freeTrackId(first)
        val track = File(tracks, "$id.jsonl")
        // Written line by line into a temporary file, renamed into place last: a failure leaves no
        // track behind, so nothing ever has to be deleted to undo it.
        val temp = File(tracks, ".$id.jsonl.tmp")
        temp.bufferedWriter().use { w -> for (p in piece.points) w.append(TrackFormats.fixLine(p)).append('\n') }
        val meta = JSONObject()
            .put("hikeId", id)
            .put("source", "import")
            .put("importFile", file)
            .put("importFormat", format)
            .put("importKey", key)
            .put("importedAt", System.currentTimeMillis())
            .put("title", title)
            .put("startedAt", first)
            .put("stoppedAt", last)
            .put("fixes", piece.points.size)
            .put("bytes", temp.length())
        val metaFile = File(tracks, "$id.meta.json")
        try {
            writeAtomic(metaFile, meta.toString(2))
        } catch (e: IOException) {
            temp.delete()
            throw e
        }
        if (!temp.renameTo(track)) {
            temp.delete()
            metaFile.delete()
            throw IOException("could not save the track")
        }
        return id
    }

    private fun writeRoute(piece: TrackFormats.Piece, title: String, file: String, format: String, key: String): String {
        val id = freeRouteId(System.currentTimeMillis())
        val coords = JSONArray()
        for (p in piece.points) {
            val c = JSONArray().put(p.lon).put(p.lat)
            if (p.ele != null) c.put(p.ele)
            coords.put(c)
        }
        val feature = JSONObject()
            .put("type", "Feature")
            .put("properties", JSONObject()
                .put("routeId", id)
                .put("name", title)
                .put("importFile", file)
                .put("importFormat", format)
                .put("importKey", key)
                .put("importedAt", System.currentTimeMillis())
                .put("points", piece.points.size)
                .put("lengthM", Math.round(TrackFormats.lengthM(piece.points) * 10) / 10.0))
            .put("geometry", JSONObject().put("type", "LineString").put("coordinates", coords))
        writeAtomic(File(routes, "$id.geojson"), feature.toString())
        return id
    }

    fun listRoutes(): JSONArray {
        val out = (routes.listFiles() ?: emptyArray())
            .filter { it.isFile && it.name.endsWith(".geojson") }
            .mapNotNull { readJson(it)?.optJSONObject("properties") }
            .sortedByDescending { it.optLong("importedAt") }
        return JSONArray(out)
    }

    fun readRoute(routeId: String?): JSONObject {
        val id = checkId(routeId)
        return readJson(File(routes, "$id.geojson")) ?: throw Refusal("No route $id", "NO_ROUTE")
    }

    /** Deletes an imported route; the file it came from can be imported again. */
    fun deleteRoute(routeId: String?): JSONObject {
        val id = checkId(routeId)
        val file = File(routes, "$id.geojson")
        if (!file.isFile) throw Refusal("No route $id", "NO_ROUTE")
        if (!file.delete()) throw IOException("could not delete route $id")
        return JSONObject().put("routeId", id)
    }

    // ---- user data ---------------------------------------------------------------------------

    /** Lists and settings: `{data, revision, savedAt}`; an empty document before the first save. */
    fun getUserData(): JSONObject {
        val doc = readJson(userData) ?: readJson(File(userData.parentFile, "userdata.json.bak"))
        return doc ?: JSONObject().put("data", JSONObject()).put("revision", 0).put("savedAt", JSONObject.NULL)
    }

    /**
     * Replaces the whole document. With `expectRevision`, refuses when someone saved since that
     * revision was read, so two screens never overwrite each other's lists.
     */
    fun setUserData(data: JSONObject, expectRevision: Int?): JSONObject {
        val current = getUserData()
        val revision = current.optInt("revision", 0)
        if (expectRevision != null && expectRevision != revision) throw Refusal("User data changed since revision $expectRevision (now $revision)", "CONFLICT")
        val text = data.toString()
        if (text.length > MAX_USERDATA_BYTES) throw Refusal("User data is larger than 4 MB", "TOO_LARGE")
        val doc = JSONObject().put("data", data).put("revision", revision + 1).put("savedAt", System.currentTimeMillis())
        if (userData.isFile) userData.copyTo(File(userData.parentFile, "userdata.json.bak"), overwrite = true)
        writeAtomic(userData, doc.toString(2))
        return doc
    }
}
