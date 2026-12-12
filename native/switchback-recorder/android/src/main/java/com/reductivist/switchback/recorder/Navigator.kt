package com.reductivist.switchback.recorder

import org.json.JSONArray
import org.json.JSONObject

/** A trail junction on a route (app/src/recorder.ts Junction). */
data class Junction(val atM: Double, val lon: Double, val lat: Double, val turn: String, val onto: String?, val ways: Int) {
    fun toJson(): JSONObject = JSONObject().put("atM", atM).put("lon", lon).put("lat", lat).put("turn", turn)
        .put("onto", onto ?: JSONObject.NULL).put("ways", ways)
}

/** A line to follow (app/src/recorder.ts NavRoute), with its length along the way. */
class NavRoute(
    val kind: String,
    val ref: String?,
    val name: String,
    /** [lon, lat] pairs. */
    val lon: DoubleArray,
    val lat: DoubleArray,
    val junctions: List<Junction>,
) {
    /** Metres from the start to each point. */
    val cum: DoubleArray = DoubleArray(lon.size).also { c ->
        for (i in 1 until lon.size) c[i] = c[i - 1] + TrackStats.haversineM(lat[i - 1], lon[i - 1], lat[i], lon[i])
    }
    val lengthM: Double get() = if (cum.isEmpty()) 0.0 else cum[cum.size - 1]

    fun info(): JSONObject = JSONObject().put("kind", kind).put("ref", ref ?: JSONObject.NULL).put("name", name).put("lengthM", lengthM)

    fun toJson(): JSONObject {
        val line = JSONArray()
        for (i in lon.indices) line.put(JSONArray().put(lon[i]).put(lat[i]))
        val js = JSONArray()
        for (j in junctions) js.put(j.toJson())
        return JSONObject().put("kind", kind).put("ref", ref ?: JSONObject.NULL).put("name", name).put("line", line).put("junctions", js)
    }

    companion object {
        val KINDS = setOf("hike", "route", "wayback")
        val TURNS = setOf("straight", "bear-left", "bear-right", "left", "right", "sharp-left", "sharp-right")

        /** Reads a NavRoute the page sent, or throws IllegalArgumentException saying what is wrong. */
        fun fromJson(o: JSONObject): NavRoute {
            val kind = o.optString("kind")
            require(kind in KINDS) { "route.kind must be hike, route or wayback" }
            val name = o.optString("name").trim().take(200).ifEmpty { "Route" }
            val ref = if (o.isNull("ref")) null else o.optString("ref").take(200).ifEmpty { null }
            val line = o.optJSONArray("line") ?: throw IllegalArgumentException("route.line is missing")
            val lons = ArrayList<Double>(line.length())
            val lats = ArrayList<Double>(line.length())
            require(line.length() <= 200_000) { "route.line has more than 200,000 points" }
            for (i in 0 until line.length()) {
                val p = line.optJSONArray(i) ?: throw IllegalArgumentException("route.line[$i] is not a [lon, lat] pair")
                val lo = p.optDouble(0, Double.NaN)
                val la = p.optDouble(1, Double.NaN)
                require(lo.isFinite() && la.isFinite() && la in -90.0..90.0 && lo in -180.0..180.0) { "route.line[$i] needs a finite lon and lat" }
                // A point repeated exactly adds a zero-length step and nothing else.
                if (lons.isNotEmpty() && lons.last() == lo && lats.last() == la) continue
                lons.add(lo)
                lats.add(la)
            }
            require(lons.size >= 2) { "route.line needs two points or more" }
            require(lons.size <= 200_000) { "route.line has more than 200,000 points" }
            val junctions = ArrayList<Junction>()
            o.optJSONArray("junctions")?.let { arr ->
                require(arr.length() <= 10_000) { "route.junctions has more than 10,000 entries" }
                for (i in 0 until arr.length()) {
                    val j = arr.optJSONObject(i) ?: throw IllegalArgumentException("route.junctions[$i] is not an object")
                    val turn = j.optString("turn")
                    require(turn in TURNS) { "route.junctions[$i].turn must be one of ${TURNS.joinToString()}" }
                    val at = j.optDouble("atM", Double.NaN)
                    val lo = j.optDouble("lon", Double.NaN)
                    val la = j.optDouble("lat", Double.NaN)
                    require(at.isFinite() && at >= 0) { "route.junctions[$i].atM must be a number of metres" }
                    require(lo.isFinite() && la.isFinite() && la in -90.0..90.0 && lo in -180.0..180.0) { "route.junctions[$i] needs a finite lon and lat" }
                    val ways = j.optInt("ways", 3)
                    require(ways in 3..64) { "route.junctions[$i].ways must be 3 or more" }
                    val onto = if (!j.has("onto") || j.isNull("onto")) null else j.optString("onto").trim().take(200).ifEmpty { null }
                    junctions.add(Junction(at, lo, la, turn, onto, ways))
                }
            }
            junctions.sortBy { it.atM }
            return NavRoute(kind, ref, name, lons.toDoubleArray(), lats.toDoubleArray(), junctions)
        }
    }
}

/** One cue or state change, as written to events.jsonl (app/src/recorder.ts NavEvent). */
data class NavEvent(
    val t: Long,
    val type: String,
    val lat: Double? = null,
    val lon: Double? = null,
    val offM: Double? = null,
    val progressM: Double? = null,
    val text: String? = null,
) {
    /** `t` in the track's own time base; `w` the wall clock when it was written. */
    fun toJson(pageOff: Boolean, w: Long): JSONObject {
        val o = JSONObject().put("t", t).put("w", w).put("type", type)
        lat?.let { o.put("lat", Math.round(it * 1e7) / 1e7) }
        lon?.let { o.put("lon", Math.round(it * 1e7) / 1e7) }
        offM?.let { o.put("offM", Math.round(it * 10) / 10.0) }
        progressM?.let { o.put("progressM", Math.round(it * 10) / 10.0) }
        text?.let { o.put("text", it) }
        o.put("pageOff", pageOff)
        return o
    }
}

/**
 * Follows a route, fix by fix, on good fixes only (accuracy 30 m or better; a worse fix neither
 * counts nor resets anything). Rules from HANDOFF section 6 and the contract in app/src/recorder.ts:
 * off route after 3 good fixes in a row more than 40 m from the line, back on after 2 within 40 m.
 *
 * Progress is where along the line the walker is: the nearest point of one stretch of the line,
 * chosen among the stretches within 40 m, preferring going on over going back and a near stretch
 * over a far one, so an out-and-back given out and back runs out and then back instead of jumping
 * to the far half or sliding back down the way out. While off route it holds.
 */
class Navigator(val route: NavRoute) {

    companion object {
        const val OFF_M = 40.0
        const val OFF_FIXES = 3
        const val ON_FIXES = 2
        /** A turn is announced once, when it is this close ahead. */
        const val CUE_AHEAD_M = 120.0
        /** Closer than this, a turn not yet announced is let go: too late to be useful. */
        const val CUE_TOO_LATE_M = 15.0
        /** The end cue: this close to the route's end. */
        const val END_M = 30.0
        /** The stretch of line searched first, around the progress. */
        const val WINDOW_BACK_M = 300.0
        const val WINDOW_AHEAD_M = 1500.0
    }

    class Step(val progressM: Double?, val offM: Double?, val offRoute: Boolean, val next: Int?, val events: List<NavEvent>)

    var progressM: Double? = null
        private set
    var offM: Double? = null
        private set
    var offRoute = false
        private set
    private var outCount = 0
    private var inCount = 0
    private val cued = HashSet<Int>()
    private var endCued = false

    /** Index of the first junction ahead of the progress, or null. */
    val next: Int?
        get() {
            val p = progressM ?: return if (route.junctions.isEmpty()) null else 0
            val i = route.junctions.indexOfFirst { it.atM > p }
            return if (i < 0) null else i
        }

    private class Near(val d: Double, val along: Double)

    /** First stretch whose far end lies at or past `m` metres along. */
    private fun stretchAt(m: Double): Int {
        var lo = 0
        var hi = route.cum.size - 1
        while (lo < hi) {
            val mid = (lo + hi) ushr 1
            if (route.cum[mid] < m) lo = mid + 1 else hi = mid
        }
        return Math.max(0, lo - 1)
    }

    /**
     * The nearest point of each stretch from..until-1 of the line, on a flat projection around
     * the fix. Called on a window around the progress first, so a long route stays cheap, and on
     * the whole line only when nothing in the window lies within 40 m.
     */
    private fun nearest(lat: Double, lon: Double, from: Int = 0, until: Int = route.lon.size - 1): Array<Near> {
        val rad = Math.PI / 180
        val kx = StrictMath.cos(lat * rad) * 6371008.8 * rad
        val ky = 6371008.8 * rad
        return Array(until - from) { k ->
            val i = from + k
            val ax = (route.lon[i] - lon) * kx
            val ay = (route.lat[i] - lat) * ky
            val bx = (route.lon[i + 1] - lon) * kx
            val by = (route.lat[i + 1] - lat) * ky
            val dx = bx - ax
            val dy = by - ay
            val len2 = dx * dx + dy * dy
            val f = if (len2 <= 0) 0.0 else Math.max(0.0, Math.min(1.0, -(ax * dx + ay * dy) / len2))
            val px = ax + f * dx
            val py = ay + f * dy
            Near(Math.sqrt(px * px + py * py), route.cum[i] + f * (route.cum[i + 1] - route.cum[i]))
        }
    }

    /**
     * One fix. Returns where it sits and what to say. `quiet` replays history after a restart:
     * state moves on, no events.
     */
    fun update(t: Long, lat: Double, lon: Double, acc: Double?, quiet: Boolean = false): Step {
        if (!TrackStats.isGood(acc)) return Step(progressM, offM, offRoute, next, emptyList())
        val events = ArrayList<NavEvent>()
        val p = progressM
        var near = if (p == null) emptyArray() else nearest(lat, lon, stretchAt(p - WINDOW_BACK_M), Math.min(route.lon.size - 1, stretchAt(p + WINDOW_AHEAD_M) + 1))
        var dMin = near.minOfOrNull { it.d } ?: Double.POSITIVE_INFINITY
        if (dMin > OFF_M) {
            near = nearest(lat, lon)
            dMin = near.minOf { it.d }
        }
        offM = dMin
        if (dMin <= OFF_M) {
            var best: Near? = null
            var bestScore = Double.POSITIVE_INFINITY
            for (c in near) {
                if (c.d > OFF_M) continue
                // With no progress yet, the earliest stretch within 40 m: a loop starts at its
                // start, not at its end, though both lie under the first fix.
                if (p == null) {
                    best = c
                    break
                }
                // Metres of distance from the line, plus a cost for where along the route it lies:
                // going back costs 0.1 per metre (0.6 past the first 30 m), going on 0.002 per
                // metre and 0.05 more past 1.5 km. Where two stretches of the line lie on top of
                // each other (an out-and-back), the one that goes on wins.
                val behind = Math.max(0.0, p - c.along)
                val back = behind * 0.1 + Math.max(0.0, behind - 30) * 0.5
                val ahead = Math.max(0.0, c.along - p)
                val far = Math.max(0.0, ahead - 1500) * 0.05
                val score = c.d + back + 0.002 * ahead + far
                if (score < bestScore) {
                    bestScore = score
                    best = c
                }
            }
            progressM = best!!.along
        }
        // Off route and back on.
        if (!offRoute) {
            if (dMin > OFF_M) {
                outCount++
                if (outCount >= OFF_FIXES) {
                    offRoute = true
                    outCount = 0
                    inCount = 0
                    events.add(NavEvent(t, "off-route", lat, lon, dMin, progressM))
                }
            } else outCount = 0
        } else {
            if (dMin <= OFF_M) {
                inCount++
                if (inCount >= ON_FIXES) {
                    offRoute = false
                    inCount = 0
                    outCount = 0
                    events.add(NavEvent(t, "on-route", lat, lon, dMin, progressM))
                }
            } else inCount = 0
        }
        // A turn ahead, and the end.
        val now = progressM
        if (!offRoute && now != null) {
            val j = next
            if (j != null) {
                val junction = route.junctions[j]
                val ahead = junction.atM - now
                if (junction.turn != "straight" && j !in cued && ahead <= CUE_AHEAD_M) {
                    cued.add(j)
                    if (ahead >= CUE_TOO_LATE_M) events.add(NavEvent(t, "junction-cue", lat, lon, dMin, now, turnText(junction, ahead)))
                }
            }
            if (!endCued && route.lengthM > 200 && now >= route.lengthM - END_M) {
                endCued = true
                events.add(NavEvent(t, "end-cue", lat, lon, dMin, now, "You have reached the end of ${route.name}."))
            }
        }
        return Step(progressM, offM, offRoute, next, if (quiet) emptyList() else events)
    }

    /** Units for the words, set by the service from the page's setting. */
    var units: String = "imperial"

    fun turnText(j: Junction, aheadM: Double): String {
        val what = when (j.turn) {
            "bear-left" -> "bear left"
            "bear-right" -> "bear right"
            "left" -> "turn left"
            "right" -> "turn right"
            "sharp-left" -> "turn sharp left"
            "sharp-right" -> "turn sharp right"
            else -> "keep straight on"
        }
        val onto = j.onto?.let { " onto $it" } ?: ""
        return "In ${Units.spokenDistance(aheadM, units)}, $what$onto."
    }

    fun offText(offM: Double): String = "Off route. The route is ${Units.spokenDistance(offM, units)} away."
}

/**
 * A cue at each mile or kilometre, from the stats' own distance, with the time since the start
 * and the climb so far: "2 miles, 48 minutes, 820 feet of climb."
 */
class SplitCues(units: String) {
    var units: String = units
        set(value) {
            if (value != field) {
                field = value
                rebase = true
            }
        }
    private var said = -1
    private var rebase = true

    /** Call after each good fix. Returns the words for a split just passed, or null. */
    fun after(distanceM: Double, elapsedS: Double, climbM: Double): String? {
        val len = Units.splitLengthM(units)
        val n = Math.floor(distanceM / len).toInt()
        if (rebase || said < 0) {
            // A new recording, a restart or a units switch: no burst for what is already behind.
            said = n
            rebase = false
            return null
        }
        if (n <= said) return null
        said = n
        val unit = if (Units.imperial(units)) (if (n == 1) "mile" else "miles") else (if (n == 1) "kilometre" else "kilometres")
        return "$n $unit, ${Units.spokenDuration(elapsedS)}, ${Units.spokenElevation(climbM, units)} of climb."
    }
}
