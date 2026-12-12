package com.reductivist.switchback.recorder

import com.reductivist.switchback.recorder.TrackFormats.Fix

/**
 * The debug replay's plan (HANDOFF section 6, Phase 3 smoke gate), with no Android classes so
 * ReplayTest covers it: the source fixes in order, a wrong turn inserted at right angles to the
 * left of travel, and the route made from the source's own good fixes. The service feeds the plan
 * through its normal write path; only debug builds can start one.
 */
object Replay {

    const val DEFAULT_SPEED_MPS = 1.3
    const val DEFAULT_INTERVAL_MS = 2_000L
    private const val R = 6371008.8
    private const val RAD = Math.PI / 180

    class WrongTurn(val atM: Double, val outM: Double, val lat: Double, val lon: Double, val relT: Long, val fixes: Int, val speedMps: Double)

    class Plan(
        /** Every fix to write, in order; `t` is relative to the first (0). */
        val fixes: List<Fix>,
        val wrongTurn: WrongTurn?,
        /** The source's good fixes, simplified to 3 m, as [lon] and [lat]. */
        val routeLon: DoubleArray,
        val routeLat: DoubleArray,
    ) {
        val durationMs: Long get() = fixes.lastOrNull()?.t ?: 0L
    }

    private fun good(f: Fix) = TrackStats.isGood(f.acc)

    /**
     * Builds a plan from fixes in file order. Out-of-order or doubled times are dropped, as the
     * stats drop them. Throws IllegalArgumentException when atM lies past the source's end.
     */
    fun plan(sourceIn: List<Fix>, wrongTurnAtM: Double?, wrongTurnOutM: Double?): Plan {
        val source = ArrayList<Fix>(sourceIn.size)
        for (f in sourceIn) if (source.isEmpty() || f.t > source.last().t) source.add(f)
        require(source.size >= 2) { "the source has fewer than two fixes" }
        val t0 = source.first().t

        // Distance along the good fixes.
        val along = DoubleArray(source.size)
        var lastGood = -1
        var d = 0.0
        for (i in source.indices) {
            if (good(source[i])) {
                if (lastGood >= 0) d += TrackStats.haversineM(source[lastGood].lat, source[lastGood].lon, source[i].lat, source[i].lon)
                lastGood = i
            }
            along[i] = d
        }

        val out = ArrayList<Fix>(source.size + 400)
        var wrong: WrongTurn? = null
        var shift = 0L
        val k = if (wrongTurnAtM == null) -1 else source.indices.firstOrNull { good(source[it]) && along[it] >= wrongTurnAtM }
            ?: throw IllegalArgumentException("wrongTurn.atM ${wrongTurnAtM.toInt()} m is past the source's ${d.toInt()} m")
        for (i in source.indices) {
            val f = source[i]
            out.add(f.copy(t = f.t - t0 + shift))
            if (i != k) continue
            val outM = (wrongTurnOutM ?: 150.0).coerceIn(10.0, 5_000.0)
            val heading = heading(source, along, k)
            val left = heading - 90
            val speed = localSpeed(source, k)
            val interval = source.getOrNull(k + 1)?.let { it.t - f.t }?.takeIf { it in 500L..10_000L } ?: DEFAULT_INTERVAL_MS
            val step = speed * interval / 1000
            val n = Math.ceil(outM / step).toInt()
            val points = ArrayList<Double>()
            for (j in 1..n) points.add(Math.min(j * step, outM))
            for (j in n - 1 downTo 0) points.add(if (j == 0) 0.0 else Math.min(j * step, outM))
            var tRel = f.t - t0 + shift
            points.forEachIndexed { idx, s ->
                tRel += interval
                val bearing = if (idx < n) left else left + 180
                val (la, lo) = offset(f.lat, f.lon, left, s)
                out.add(Fix(tRel, la, lo, f.alt, 4.0, speed, ((bearing % 360) + 360) % 360, f.hPa))
            }
            shift += points.size * interval
            wrong = WrongTurn(along[k], outM, f.lat, f.lon, f.t - t0, points.size, speed)
        }

        // The route: good fixes of the source as walked, never the detour, simplified to 3 m.
        val g = source.filter(::good)
        val keep = simplify(g.map { it.lat }.toDoubleArray(), g.map { it.lon }.toDoubleArray(), 3.0)
        return Plan(out, wrong, DoubleArray(keep.size) { g[keep[it]].lon }, DoubleArray(keep.size) { g[keep[it]].lat })
    }

    /** Degrees from north, clockwise, of travel at fix k: from about 20 m before to 20 m after. */
    private fun heading(src: List<Fix>, along: DoubleArray, k: Int): Double {
        var a = k
        while (a > 0 && (along[k] - along[a] < 20 || !good(src[a]))) a--
        var b = k
        while (b < src.size - 1 && (along[b] - along[k] < 20 || !good(src[b]))) b++
        if (a == b) b = Math.min(src.size - 1, k + 1)
        val lat = src[k].lat * RAD
        val dx = (src[b].lon - src[a].lon) * Math.cos(lat)
        val dy = src[b].lat - src[a].lat
        return Math.toDegrees(Math.atan2(dx, dy))
    }

    /** Walking speed over the good fixes 30 s either side of k; 1.3 m/s when it does not look like walking. */
    private fun localSpeed(src: List<Fix>, k: Int): Double {
        val from = src[k].t - 30_000
        val to = src[k].t + 30_000
        var path = 0.0
        var prev: Fix? = null
        var first: Long? = null
        var last: Long? = null
        for (f in src) {
            if (f.t < from || f.t > to || !good(f)) continue
            prev?.let { path += TrackStats.haversineM(it.lat, it.lon, f.lat, f.lon) }
            prev = f
            if (first == null) first = f.t
            last = f.t
        }
        val dt = ((last ?: 0L) - (first ?: 0L)) / 1000.0
        val v = if (dt > 0) path / dt else 0.0
        return if (v in 0.3..3.0) v else DEFAULT_SPEED_MPS
    }

    /** The point `m` metres from (lat, lon) toward `bearing` degrees, on a flat local projection. */
    fun offset(lat: Double, lon: Double, bearing: Double, m: Double): Pair<Double, Double> {
        val b = bearing * RAD
        val dLat = m * Math.cos(b) / (R * RAD)
        val dLon = m * Math.sin(b) / (R * RAD * Math.cos(lat * RAD))
        return (lat + dLat) to (lon + dLon)
    }

    /** Douglas-Peucker on a flat projection about the line's middle; returns the kept indexes. */
    fun simplify(lat: DoubleArray, lon: DoubleArray, tolM: Double): IntArray {
        val n = lat.size
        if (n <= 2) return IntArray(n) { it }
        val lat0 = lat[n / 2] * RAD
        val kx = Math.cos(lat0) * R * RAD
        val ky = R * RAD
        val x = DoubleArray(n) { lon[it] * kx }
        val y = DoubleArray(n) { lat[it] * ky }
        val keep = BooleanArray(n)
        keep[0] = true
        keep[n - 1] = true
        val stack = ArrayDeque<IntArray>()
        stack.addLast(intArrayOf(0, n - 1))
        while (stack.isNotEmpty()) {
            val (a, b) = stack.removeLast().let { it[0] to it[1] }
            var worst = -1.0
            var at = -1
            val dx = x[b] - x[a]
            val dy = y[b] - y[a]
            val len2 = dx * dx + dy * dy
            for (i in a + 1 until b) {
                val f = if (len2 <= 0) 0.0 else Math.max(0.0, Math.min(1.0, ((x[i] - x[a]) * dx + (y[i] - y[a]) * dy) / len2))
                val ex = x[a] + f * dx - x[i]
                val ey = y[a] + f * dy - y[i]
                val dist = Math.sqrt(ex * ex + ey * ey)
                if (dist > worst) {
                    worst = dist
                    at = i
                }
            }
            if (worst > tolM && at > 0) {
                keep[at] = true
                stack.addLast(intArrayOf(a, at))
                stack.addLast(intArrayOf(at, b))
            }
        }
        return (0 until n).filter { keep[it] }.toIntArray()
    }
}
