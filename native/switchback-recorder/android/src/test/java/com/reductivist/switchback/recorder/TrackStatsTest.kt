package com.reductivist.switchback.recorder

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Phase 3 parity: TrackStats.kt and Units.kt against the TypeScript they port. The fixture comes
 * from app/src/shared/test/make-stats-fixture.mjs, which runs the real stats.ts and units.ts.
 * Gate: distance to 0.01 m, climb to 0.1 m, every units string equal. The largest differences
 * are printed, so drift shows long before it fails.
 */
class TrackStatsTest {

    private fun resource(name: String) = javaClass.classLoader!!.getResource(name)!!.readText()

    private class Row(val t: Long, val lat: Double, val lon: Double, val alt: Double, val acc: Double?, val hPa: Double, val terrain: Double?)

    private val rows: List<Row> by lazy {
        val t0 = 1_800_000_000_000L
        val lat0 = 378000000L
        val lon0 = -1225000000L
        resource("stats-track.csv").lines().drop(1).filter { it.isNotBlank() }.map { line ->
            val c = line.split(',')
            Row(
                t0 + c[0].toLong(),
                (lat0 + c[1].toLong()) / 1e7,
                (lon0 + c[2].toLong()) / 1e7,
                c[3].toLong() / 10.0,
                c[4].takeIf { it.isNotEmpty() }?.let { it.toLong() / 10.0 },
                c[5].toLong() / 100.0,
                c[6].takeIf { it.isNotEmpty() }?.let { it.toLong() / 100.0 },
            )
        }
    }

    private val worst = HashMap<String, Double>()

    private fun near(label: String, want: Double?, got: Double?, tol: Double, kind: String) {
        if (want == null || got == null) {
            assertEquals("$label: null", want, got)
            return
        }
        val d = Math.abs(want - got)
        worst[kind] = Math.max(worst[kind] ?: 0.0, d)
        assertTrue("$label: want $want, got $got (off by $d, allowed $tol)", d <= tol)
    }

    @Test
    fun statsMatchTheTypeScript() {
        val text = resource("stats-expected.txt").lines()
        var i = 0
        var cases = 0
        while (i < text.size) {
            val head = text[i]
            if (!head.startsWith("case=")) {
                i++
                continue
            }
            val opt = head.split(';').associate { it.substringBefore('=') to it.substringAfter('=') }
            val name = opt["case"]!!
            val want = HashMap<String, String>()
            val splitsMi = ArrayList<List<String>>()
            val splitsKm = ArrayList<List<String>>()
            i++
            while (text[i] != "end") {
                val k = text[i].substringBefore('=')
                val v = text[i].substringAfter('=')
                when (k) {
                    "splitMi" -> splitsMi.add(v.split(','))
                    "splitKm" -> splitsKm.add(v.split(','))
                    else -> want[k] = v
                }
                i++
            }
            val long = { k: String -> opt[k]?.takeIf { it.isNotEmpty() }?.toLong() }
            val stats = TrackStats(TrackStats.Options(
                trimStart = long("trimStart"),
                trimEnd = long("trimEnd"),
                startedAt = long("startedAt"),
                stoppedAt = long("stoppedAt"),
                acceptMissingAccuracy = opt["accept"] == "1",
            ))
            val from = opt["terrainFrom"]!!.toInt()
            rows.forEachIndexed { idx, r ->
                val fix = TrackStats.In(r.t, r.lat, r.lon, if (opt["alt"] == "1") r.alt else null, r.acc, if (opt["hpa"] == "1") r.hPa else null)
                stats.push(fix, if (opt["terrain"] == "1" && idx >= from) r.terrain else null)
            }
            val s = stats.snapshot()
            val num = { k: String -> want[k]!!.takeIf { it != "null" }?.toDouble() }
            assertEquals("$name fixes", want["fixes"]!!.toInt(), s.fixes)
            assertEquals("$name goodFixes", want["goodFixes"]!!.toInt(), s.goodFixes)
            assertEquals("$name firstT", want["firstT"]!!.toLong(), s.firstT)
            assertEquals("$name lastT", want["lastT"]!!.toLong(), s.lastT)
            assertEquals("$name elevationSource", want["elevationSource"], s.elevationSource)
            near("$name distanceM", num("distanceM"), s.distanceM, 0.01, "distance")
            near("$name distanceAllM", num("distanceAllM"), s.distanceAllM, 0.01, "distance")
            near("$name movingS", num("movingS"), s.movingS, 0.01, "time")
            near("$name totalS", num("totalS"), s.totalS, 0.01, "time")
            near("$name paceSPerM", num("paceSPerM"), s.paceSPerM, 1e-6, "pace")
            near("$name climbM", num("climbM"), s.climbM, 0.1, "climb")
            near("$name descentM", num("descentM"), s.descentM, 0.1, "climb")
            near("$name highPointM", num("highPointM"), s.highPointM, 0.1, "climb")
            near("$name lowPointM", num("lowPointM"), s.lowPointM, 0.1, "climb")
            for ((label, wantSplits, got) in listOf(Triple("mi", splitsMi, s.splitsMi), Triple("km", splitsKm, s.splitsKm))) {
                assertEquals("$name $label split count", wantSplits.size, got.size)
                for ((j, w) in wantSplits.withIndex()) {
                    val g = got[j]
                    assertEquals("$name $label split $j index", w[0].toInt(), g.index)
                    near("$name $label split $j distance", w[1].toDouble(), g.distanceM, 0.01, "distance")
                    near("$name $label split $j moving", w[2].toDouble(), g.movingS, 0.01, "time")
                    near("$name $label split $j elapsed", w[3].toDouble(), g.elapsedS, 0.01, "time")
                    near("$name $label split $j climb", w[4].toDouble(), g.climbM, 0.1, "climb")
                    near("$name $label split $j descent", w[5].toDouble(), g.descentM, 0.1, "climb")
                    assertEquals("$name $label split $j partial", w[6].toBoolean(), g.partial)
                }
            }
            cases++
        }
        assertEquals("cases in the fixture", 7, cases)
        println("stats parity: $cases cases, ${rows.size} fixes each; largest differences: " + worst.entries.sortedBy { it.key }.joinToString { "${it.key} ${"%.3g".format(it.value)}" })
    }

    @Test
    fun unitsMatchTheTypeScript() {
        var n = 0
        for (line in resource("stats-expected.txt").lines()) {
            if (!line.startsWith("units=")) continue
            val p = line.removePrefix("units=").split('|')
            val got = when (p[0]) {
                "distance" -> Units.distanceParts(p[1].toDouble(), p[2], p[3].toBoolean()).let { "${it.value}|${it.unit}" }
                "elevation" -> Units.elevationParts(p[1].toDouble(), p[2]).let { "${it.value}|${it.unit}" }
                else -> Units.formatDuration(p[1].toDouble(), clock = p[2] == "clock") + "|"
            }
            assertEquals(line, "${p[4]}|${p[5]}", got)
            n++
        }
        assertTrue("units lines in the fixture", n > 100)
        println("units parity: $n strings equal")
    }

    /**
     * The owner's track, read only, when -PswitchbackTrack points at it: prints the barometer-only
     * numbers to set beside the TypeScript's (the terrain parity runs on the phone, where the
     * WebP decoder is).
     */
    @Test
    fun realTrackNumbers() {
        val path = System.getProperty("switchback.track").orEmpty()
        org.junit.Assume.assumeTrue("no -PswitchbackTrack given", path.isNotEmpty() && java.io.File(path).isFile)
        val stats = TrackStats()
        java.io.File(path).useLines { lines -> for (l in lines) TrackFormats.parseFix(l)?.let { stats.push(TrackStats.In(it.t, it.lat, it.lon, it.alt, it.acc, it.hPa)) } }
        val s = stats.snapshot()
        println("real track kotlin: fixes=${s.fixes} good=${s.goodFixes} distanceM=${s.distanceM} distanceAllM=${s.distanceAllM} movingS=${s.movingS} climbM=${s.climbM} descentM=${s.descentM} source=${s.elevationSource}")
    }

    @Test
    fun spokenWords() {
        assertEquals("400 feet", Units.spokenDistance(120.0, "imperial"))
        assertEquals("120 metres", Units.spokenDistance(120.0, "metric"))
        assertEquals("0.3 miles", Units.spokenDistance(482.8, "imperial"))
        assertEquals("1 mile", Units.spokenDistance(1609.344, "imperial"))
        assertEquals("2 miles", Units.spokenDistance(3218.688, "imperial"))
        assertEquals("1.5 kilometres", Units.spokenDistance(1500.0, "metric"))
        assertEquals("1 kilometre", Units.spokenDistance(1000.0, "metric"))
        assertEquals("820 feet", Units.spokenElevation(250.0, "imperial"))
        assertEquals("1 hour 4 minutes", Units.spokenDuration(3840.0))
        assertEquals("48 minutes", Units.spokenDuration(2880.0))
        assertEquals("2 hours", Units.spokenDuration(7200.0))
        assertEquals("1 minute", Units.spokenDuration(60.0))
        assertEquals("0 minutes", Units.spokenDuration(10.0))
    }
}
