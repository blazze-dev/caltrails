package com.reductivist.switchback.recorder

import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/**
 * Waypoints and photos taken while recording, one JSON line each in `tracks/<id>.marks.jsonl`
 * (app/src/recorder.ts Mark). On disk a photo's `file` is its name inside `tracks/photos/<id>/`,
 * so the line stays right when the track moves into the trash and back; every answer to the page
 * gives the absolute path instead.
 */
object Marks {
    const val MAX_NAME = 100

    private fun lines(file: File): List<JSONObject> {
        if (!file.isFile) return emptyList()
        return file.readLines().mapNotNull { line ->
            if (line.isBlank()) null else try {
                JSONObject(line)
            } catch (e: Exception) {
                null
            }
        }
    }

    /** A new mark, numbered per hike and kind ("Waypoint 3", "Photo 2") unless a name is given. */
    fun make(file: File, kind: String, name: String?, lat: Double, lon: Double, acc: Double?, alt: Double?, t: Long, fileName: String?): JSONObject {
        val n = lines(file).count { it.optString("kind") == kind } + 1
        val label = name?.trim()?.take(MAX_NAME)?.ifEmpty { null } ?: "${if (kind == "photo") "Photo" else "Waypoint"} $n"
        val o = JSONObject()
            .put("kind", kind)
            .put("t", t)
            .put("lat", Math.round(lat * 1e7) / 1e7)
            .put("lon", Math.round(lon * 1e7) / 1e7)
            .put("acc", acc ?: JSONObject.NULL)
            .put("alt", alt ?: JSONObject.NULL)
            .put("name", label)
        if (fileName != null) o.put("file", fileName)
        return o
    }

    /** The mark as the page gets it: a photo's file as an absolute path. */
    fun resolve(mark: JSONObject, photosDir: File): JSONObject {
        val out = JSONObject(mark.toString())
        val name = mark.optString("file")
        if (name.isNotEmpty()) out.put("file", File(photosDir, name).absolutePath)
        return out
    }

    fun read(file: File, photosDir: File): JSONArray = JSONArray(lines(file).map { resolve(it, photosDir) })

    /**
     * The track's good fix written nearest a wall time (any fix when none is good), for a
     * photo's position at its shutter (the photo file's own time). A replayed line carries its
     * wall time as `w` while its `t` runs fast; a recorded line's `t` is its wall time.
     */
    fun nearestFix(track: File, wall: Long): TrackFormats.Fix? {
        if (!track.isFile) return null
        var good: TrackFormats.Fix? = null
        var any: TrackFormats.Fix? = null
        val gap = { f: TrackFormats.Fix -> Math.abs((f.w ?: f.t) - wall) }
        track.useLines { lines ->
            for (line in lines) {
                val f = TrackFormats.parseFix(line) ?: continue
                if (any == null || gap(f) < gap(any)) any = f
                if (TrackStats.isGood(f.acc) && (good == null || gap(f) < gap(good))) good = f
            }
        }
        return good ?: any
    }

    /** A wall time in the track's own time base: equal for a recording, scaled for a replay. */
    fun trackTime(nearest: TrackFormats.Fix, wall: Long, speed: Double): Long {
        val w = nearest.w ?: return wall
        return nearest.t + ((wall - w) * speed).toLong()
    }

    /**
     * Takes one waypoint out by its time, rewriting the file through a temp file so a crash
     * never leaves half a file (design plan B4). Photos are not removed here. True when found.
     */
    fun removeWaypoint(file: File, t: Long): Boolean {
        val all = lines(file)
        val i = all.indexOfFirst { it.optString("kind") == "waypoint" && it.optLong("t", Long.MIN_VALUE) == t }
        if (i < 0) return false
        val tmp = File(file.parentFile, "${file.name}.tmp")
        tmp.writeText(all.filterIndexed { j, _ -> j != i }.joinToString("") { "$it\n" }, Charsets.UTF_8)
        if (!tmp.renameTo(file)) {
            tmp.delete()
            throw java.io.IOException("could not replace ${file.name}")
        }
        return true
    }

    /** True when a photo with this file name already has its mark. */
    fun hasPhoto(file: File, fileName: String) = lines(file).any { it.optString("file") == fileName }
}
