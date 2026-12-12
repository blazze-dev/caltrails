package com.reductivist.switchback.recorder

/**
 * The Kotlin port of app/src/shared/stats.ts TrackStatsAccumulator, line for line, so the lock
 * screen and the voice cues show the numbers the live screen and the hike page show (PLAN.md
 * decision 9). Same rules: fixes worse than 30 m (or without accuracy, unless accepted) count for
 * nothing but elevation mode; a step counts once it is longer than the fix's accuracy (5 m at
 * least); climb from the barometer with an 18 s median then a 60 s mean, re-based onto the
 * terrain over the first 30 terrain samples and then following it with a 20 minute constant.
 *
 * StrictMath throughout: it is fdlibm, the same library V8 uses for Math.sin, cos, asin, exp and
 * pow, so both sides round alike. TrackStatsTest runs the TypeScript's own outputs through this.
 * The page's series and bounds are left out: nothing native draws them.
 */
class TrackStats(private val opts: Options = Options()) {

    data class Options(
        val trimStart: Long? = null,
        val trimEnd: Long? = null,
        val startedAt: Long? = null,
        val stoppedAt: Long? = null,
        /** Terrain height at (lat, lon), asked once per good fix when push() is given none. */
        val terrainAt: ((Double, Double) -> Double?)? = null,
        val acceptMissingAccuracy: Boolean = false,
    )

    data class In(
        val t: Long,
        val lat: Double,
        val lon: Double,
        val alt: Double? = null,
        val acc: Double? = null,
        val hPa: Double? = null,
    )

    data class Split(
        val index: Int,
        val distanceM: Double,
        val movingS: Double,
        val elapsedS: Double,
        val climbM: Double,
        val descentM: Double,
        val partial: Boolean,
    )

    data class Result(
        val fixes: Int,
        val goodFixes: Int,
        val firstT: Long?,
        val lastT: Long?,
        val distanceM: Double,
        val distanceAllM: Double,
        val movingS: Double,
        val totalS: Double,
        val paceSPerM: Double?,
        val climbM: Double,
        val descentM: Double,
        val highPointM: Double?,
        val lowPointM: Double?,
        val elevationSource: String,
        val splitsMi: List<Split>,
        val splitsKm: List<Split>,
    )

    companion object {
        const val MAX_ACCURACY_M = 30.0
        const val MIN_STEP_M = 5.0
        const val MIN_MOVING_MPS = 0.2
        private const val EARTH_RADIUS_M = 6371008.8
        private const val MEDIAN_WINDOW_MS = 18_000L
        private const val MEAN_WINDOW_MS = 60_000L
        private const val OFFSET_WARMUP_SAMPLES = 30
        private const val OFFSET_TAU_MS = 20 * 60_000.0
        private const val OFFSET_MAX_STEP_M = 50.0
        private const val MI = 1609.344

        fun threshold(mode: String?) = when (mode) {
            "barometer" -> 3.0
            "terrain" -> 5.0
            else -> 10.0
        }

        fun haversineM(aLat: Double, aLon: Double, bLat: Double, bLon: Double): Double {
            val rad = Math.PI / 180
            val dLat = (bLat - aLat) * rad
            val dLon = (bLon - aLon) * rad
            val s1 = StrictMath.sin(dLat / 2)
            val s2 = StrictMath.sin(dLon / 2)
            val h = s1 * s1 + StrictMath.cos(aLat * rad) * StrictMath.cos(bLat * rad) * (s2 * s2)
            return 2 * EARTH_RADIUS_M * StrictMath.asin(Math.min(1.0, StrictMath.sqrt(h)))
        }

        fun pressureAltitudeM(hPa: Double): Double = 44330.77 * (1 - StrictMath.pow(hPa / 1013.25, 0.190263))

        fun isGood(acc: Double?, acceptMissing: Boolean = false): Boolean =
            if (acc != null) acc <= MAX_ACCURACY_M else acceptMissing
    }

    private class SplitTrack(val length: Double, t0: Long) {
        val done = ArrayList<Split>()
        private var startD = 0.0
        private var startT: Double = t0.toDouble()
        private var startMoving = 0.0
        private var startClimb = 0.0
        private var startDescent = 0.0

        fun step(d0: Double, d1: Double, t0: Long, t1: Long, movingBefore: Double, moving: Double, climb: Double, descent: Double) {
            var next = (done.size + 1) * length
            while (d1 >= next && d1 > d0) {
                val f = (next - d0) / (d1 - d0)
                val t = t0 + f * (t1 - t0)
                val mv = movingBefore + f * moving
                done.add(Split(done.size + 1, length, mv - startMoving, (t - startT) / 1000, climb - startClimb, descent - startDescent, false))
                startD = next
                startT = t
                startMoving = mv
                startClimb = climb
                startDescent = descent
                next += length
            }
        }

        fun snapshot(d: Double, t: Long, moving: Double, climb: Double, descent: Double): List<Split> {
            val out = ArrayList(done)
            val left = d - startD
            if (left > 0.5) {
                out.add(Split(done.size + 1, left, moving - startMoving, Math.max(0.0, (t - startT) / 1000), climb - startClimb, descent - startDescent, true))
            }
            return out
        }
    }

    private class Sample(val t: Long, val v: Double)

    private var fixes = 0
    private var goodFixes = 0
    private var firstT: Long? = null
    private var lastT: Long? = null

    private var lastGood: In? = null
    private var anchor: In? = null
    private var distAll = 0.0
    private var dist = 0.0
    private var moving = 0.0

    /** "barometer", "terrain", "gps" or null before any elevation source. */
    var mode: String? = null
        private set
    private val raw = ArrayDeque<Sample>()
    private val medians = ArrayDeque<Sample>()
    private var offset: Double? = null
    private var offsetSamples = 0
    private var offsetT = 0L
    private var elevation: Double? = null
    private var ref: Double? = null
    private var dir = 0
    private var climb = 0.0
    private var descent = 0.0
    private var high = Double.NEGATIVE_INFINITY
    private var low = Double.POSITIVE_INFINITY

    private var mi: SplitTrack? = null
    private var km: SplitTrack? = null

    /** Distance so far (the page's distanceM), for cues between snapshots. */
    val distanceM: Double get() = dist
    val climbM: Double get() = climb

    /** Adds one fix, asking [Options.terrainAt] for its terrain height when it is good. */
    fun push(fix: In) = pushWith(fix, false, null)

    /** Adds one fix with a terrain height already in hand (null for none). */
    fun push(fix: In, terrainM: Double?) = pushWith(fix, true, terrainM)

    private fun pushWith(fix: In, given: Boolean, terrainM: Double?) {
        val trimStart = opts.trimStart
        val trimEnd = opts.trimEnd
        if (trimStart != null && fix.t < trimStart) return
        if (trimEnd != null && fix.t > trimEnd) return
        val last = lastT
        if (last != null && fix.t <= last) return // out of order or doubled
        fixes++
        if (firstT == null) firstT = fix.t
        lastT = fix.t
        val good = isGood(fix.acc, opts.acceptMissingAccuracy)
        var terrain: Double? = null
        if (good) {
            terrain = if (given) terrainM else opts.terrainAt?.invoke(fix.lat, fix.lon)
            if (terrain != null && !terrain.isFinite()) terrain = null
        }
        elevationStep(fix, good, terrain)
        if (good) distanceStep(fix)
    }

    private fun elevationStep(fix: In, good: Boolean, terrain: Double?) {
        val hPa = fix.hPa
        if (mode == null) {
            mode = when {
                hPa != null && hPa > 0 -> "barometer"
                terrain != null -> "terrain"
                good && fix.alt != null -> "gps"
                else -> return
            }
        }
        val rawV: Double? = when (mode) {
            "barometer" -> if (hPa != null && hPa > 0) pressureAltitudeM(hPa) else null
            "terrain" -> terrain
            else -> if (good && fix.alt != null) fix.alt else null
        }
        if (rawV == null) return

        val smooth = smooth(fix.t, rawV)

        if (mode == "barometer" && terrain != null) correct(fix.t, terrain - smooth)
        val e = smooth + (if (mode == "barometer") (offset ?: 0.0) else 0.0)
        elevation = e
        count(e)
    }

    /** Median over the last 18 s, then the mean of those medians over the last 60 s. */
    private fun smooth(t: Long, v: Double): Double {
        raw.addLast(Sample(t, v))
        while (raw.first().t <= t - MEDIAN_WINDOW_MS) raw.removeFirst()
        val sorted = DoubleArray(raw.size) { raw[it].v }.also { it.sort() }
        val mid = sorted.size shr 1
        val median = if (sorted.size % 2 == 1) sorted[mid] else (sorted[mid - 1] + sorted[mid]) / 2
        medians.addLast(Sample(t, median))
        while (medians.first().t <= t - MEAN_WINDOW_MS) medians.removeFirst()
        var sum = 0.0
        for (s in medians) sum += s.v
        return sum / medians.size
    }

    /** Moves the barometer's offset toward the terrain. Warm-up moves re-base, later ones count. */
    private fun correct(t: Long, diff: Double) {
        val current = offset
        if (current == null) {
            offset = diff
            offsetSamples = 1
            offsetT = t
            rebase(diff)
            return
        }
        offsetSamples++
        val step = Math.max(-OFFSET_MAX_STEP_M, Math.min(OFFSET_MAX_STEP_M, diff - current))
        if (offsetSamples <= OFFSET_WARMUP_SAMPLES) {
            val delta = step / offsetSamples
            offset = current + delta
            rebase(delta)
        } else {
            val k = Math.max(1 - StrictMath.exp(-(t - offsetT) / OFFSET_TAU_MS), 0.0)
            offset = current + k * step
        }
        offsetT = t
    }

    /** Shifts everything already on the elevation scale, without counting climb. */
    private fun rebase(delta: Double) {
        ref?.let { ref = it + delta }
        elevation?.let { elevation = it + delta }
        if (high.isFinite()) high += delta
        if (low.isFinite()) low += delta
    }

    private fun count(e: Double) {
        val threshold = threshold(mode)
        if (e > high) high = e
        if (e < low) low = e
        val r = ref
        if (r == null) {
            ref = e
            return
        }
        if (e > r) {
            if (dir == 1 || e - r >= threshold) {
                climb += e - r
                ref = e
                dir = 1
            }
        } else if (e < r) {
            if (dir == -1 || r - e >= threshold) {
                descent += r - e
                ref = e
                dir = -1
            }
        }
    }

    private fun distanceStep(fix: In) {
        goodFixes++
        lastGood?.let { distAll += haversineM(it.lat, it.lon, fix.lat, fix.lon) }
        lastGood = fix
        val a = anchor
        if (a == null) {
            anchor = fix
            mi = SplitTrack(MI, fix.t)
            km = SplitTrack(1000.0, fix.t)
            return
        }
        val step = haversineM(a.lat, a.lon, fix.lat, fix.lon)
        if (step >= Math.max(MIN_STEP_M, fix.acc ?: 0.0)) {
            val dt = (fix.t - a.t) / 1000.0
            val credit = Math.min(dt, step / MIN_MOVING_MPS)
            val d0 = dist
            val m0 = moving
            dist += step
            moving += credit
            mi!!.step(d0, dist, a.t, fix.t, m0, credit, climb, descent)
            km!!.step(d0, dist, a.t, fix.t, m0, credit, climb, descent)
            anchor = fix
        }
    }

    /** The numbers so far. `nowMs` sets the end of total time for a recording still running. */
    fun snapshot(nowMs: Long? = null): Result {
        var totalS = 0.0
        val f = firstT
        val l = lastT
        if (f != null && l != null) {
            val start = Math.max((opts.trimStart ?: Long.MIN_VALUE).toDouble(), (opts.startedAt ?: f).toDouble())
            val end = Math.min((opts.trimEnd ?: Long.MAX_VALUE).toDouble(), (opts.stoppedAt ?: nowMs ?: l).toDouble())
            totalS = Math.max(0.0, (end - start) / 1000)
        }
        val anchored = mode == "terrain" || (mode == "barometer" && offset != null)
        val source = if (mode == "barometer") (if (offset != null) "barometer+terrain" else "barometer") else (mode ?: "none")
        val endT = l ?: 0L
        return Result(
            fixes = fixes,
            goodFixes = goodFixes,
            firstT = f,
            lastT = l,
            distanceM = dist,
            distanceAllM = distAll,
            movingS = moving,
            totalS = totalS,
            paceSPerM = if (dist > 0 && moving > 0) moving / dist else null,
            climbM = climb,
            descentM = descent,
            highPointM = if (anchored && high.isFinite()) high else null,
            lowPointM = if (anchored && low.isFinite()) low else null,
            elevationSource = source,
            splitsMi = mi?.snapshot(dist, endT, moving, climb, descent) ?: emptyList(),
            splitsKm = km?.snapshot(dist, endT, moving, climb, descent) ?: emptyList(),
        )
    }
}
