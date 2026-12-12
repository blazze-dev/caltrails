package com.reductivist.switchback.recorder

import com.reductivist.switchback.recorder.TrackFormats.Fix
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Phase 3: following a route (HANDOFF section 6). Off route after 3 good fixes in a row more than
 * 40 m from the line, never on a fix worse than 30 m; back on after 2 within 40 m; a right-angle
 * wrong turn at walking pace trips within 60 m of the turn (the smoke gate's figure); an
 * out-and-back runs out then back; the replay's injected wrong turn trips the same way.
 */
class NavigatorTest {

    private val lat0 = 37.8
    private val lon0 = -122.5
    /** Metres per degree on the stats' own Earth radius, so test distances are haversine distances. */
    private val mLat = 6371008.8 * Math.PI / 180
    private val mLon = mLat * Math.cos(Math.toRadians(lat0))

    private fun at(north: Double, east: Double) = (lat0 + north / mLat) to (lon0 + east / mLon)

    /** A route through the given (north, east) corners, a point every 10 m. */
    private fun route(vararg corners: Pair<Double, Double>, junctions: List<Junction> = emptyList(), name: String = "Test Trail"): NavRoute {
        val lats = ArrayList<Double>()
        val lons = ArrayList<Double>()
        for (k in 0 until corners.size - 1) {
            val (n0, e0) = corners[k]
            val (n1, e1) = corners[k + 1]
            val len = Math.hypot(n1 - n0, e1 - e0)
            val steps = Math.max(1, (len / 10).toInt())
            for (s in (if (k == 0) 0 else 1)..steps) {
                val f = s.toDouble() / steps
                val (la, lo) = at(n0 + f * (n1 - n0), e0 + f * (e1 - e0))
                lats.add(la)
                lons.add(lo)
            }
        }
        return NavRoute("route", null, name, lons.toDoubleArray(), lats.toDoubleArray(), junctions)
    }

    private class Run(val nav: Navigator) {
        var t = 1_800_000_000_000L
        val events = ArrayList<Pair<NavEvent, Int>>()
        var n = 0
        fun fix(lat: Double, lon: Double, acc: Double? = 5.0): Navigator.Step {
            t += 2000
            n++
            val s = nav.update(t, lat, lon, acc)
            for (e in s.events) events.add(e to n)
            return s
        }
    }

    @Test
    fun tripsOnTheThirdGoodFixPast40mAndNeverOnABadOne() {
        val run = Run(Navigator(route(0.0 to 0.0, 1000.0 to 0.0)))
        for (k in 0..20) at(k * 2.6, 0.0).let { run.fix(it.first, it.second) }
        // A fix 300 m off with poor accuracy: nothing counts.
        at(60.0, 300.0).let { assertFalse(run.fix(it.first, it.second, acc = 55.0).offRoute) }
        at(60.0, 300.0).let { assertFalse(run.fix(it.first, it.second, acc = null).offRoute) }
        assertTrue(run.events.isEmpty())
        // Two good fixes 50 m off, a bad one between them (does not reset), then the third trips.
        at(62.0, 50.0).let { assertFalse(run.fix(it.first, it.second).offRoute) }
        at(63.0, 50.0).let { assertFalse(run.fix(it.first, it.second, acc = 80.0).offRoute) }
        at(64.0, 50.0).let { assertFalse(run.fix(it.first, it.second).offRoute) }
        val third = at(66.0, 50.0).let { run.fix(it.first, it.second) }
        assertTrue(third.offRoute)
        assertEquals(listOf("off-route"), run.events.map { it.first.type })
        assertEquals(50.0, run.events[0].first.offM!!, 0.5)
    }

    @Test
    fun aGoodFixBackInsideResetsTheCount() {
        val run = Run(Navigator(route(0.0 to 0.0, 1000.0 to 0.0)))
        at(0.0, 0.0).let { run.fix(it.first, it.second) }
        at(10.0, 45.0).let { run.fix(it.first, it.second) }
        at(12.0, 45.0).let { run.fix(it.first, it.second) }
        at(14.0, 10.0).let { run.fix(it.first, it.second) } // back inside: count starts again
        at(16.0, 45.0).let { run.fix(it.first, it.second) }
        at(18.0, 45.0).let { assertFalse(run.fix(it.first, it.second).offRoute) }
        at(20.0, 45.0).let { assertTrue(run.fix(it.first, it.second).offRoute) }
    }

    @Test
    fun backOnAfterTwoGoodFixesWithin40m() {
        val run = Run(Navigator(route(0.0 to 0.0, 1000.0 to 0.0)))
        at(0.0, 0.0).let { run.fix(it.first, it.second) }
        repeat(3) { k -> at(10.0 + k, 80.0).let { run.fix(it.first, it.second) } }
        assertTrue(run.nav.offRoute)
        at(20.0, 20.0).let { assertTrue(run.fix(it.first, it.second).offRoute) }
        at(22.0, 90.0).let { assertTrue(run.fix(it.first, it.second).offRoute) } // out again: resets
        at(24.0, 20.0).let { assertTrue(run.fix(it.first, it.second).offRoute) }
        at(26.0, 30.0).let { assertTrue(run.fix(it.first, it.second, acc = 70.0).offRoute) } // bad: ignored
        at(28.0, 10.0).let { assertFalse(run.fix(it.first, it.second).offRoute) }
        assertEquals(listOf("off-route", "on-route"), run.events.map { it.first.type })
    }

    @Test
    fun aRightAngleWrongTurnTripsWithin60mOfTheTurn() {
        val run = Run(Navigator(route(0.0 to 0.0, 2000.0 to 0.0)))
        val step = 1.3 * 2
        var north = 0.0
        while (north < 500) {
            at(north, 0.0).let { run.fix(it.first, it.second) }
            north += step
        }
        val turn = at(north, 0.0)
        var east = 0.0
        var alertAt: Pair<Double, Double>? = null
        while (east < 150 && alertAt == null) {
            east += step
            val p = at(north, east)
            if (run.fix(p.first, p.second).offRoute) alertAt = p
        }
        assertNotNull("never tripped", alertAt)
        val d = TrackStats.haversineM(turn.first, turn.second, alertAt!!.first, alertAt.second)
        println("right-angle wrong turn at 1.3 m/s, 2 s fixes: alert ${"%.1f".format(d)} m from the turn")
        assertTrue("alert $d m from the turn", d <= 60)
    }

    @Test
    fun outAndBackRunsOutThenBackAndEndsOnce() {
        val nav = Navigator(route(0.0 to 0.0, 1000.0 to 0.0, 0.0 to 0.0, name = "Out and Back"))
        assertEquals(2000.0, nav.route.lengthM, 2.0)
        val run = Run(nav)
        val progress = ArrayList<Double>()
        var north = 0.0
        while (north <= 1000) {
            at(north, 3.0).let { progress.add(run.fix(it.first, it.second).progressM!!) }
            north += 2.6
        }
        north = 1000.0
        while (north >= 0) {
            at(north, -3.0).let { progress.add(run.fix(it.first, it.second).progressM!!) }
            north -= 2.6
        }
        for (k in 1 until progress.size) assertTrue("progress went back at $k: ${progress[k - 1]} to ${progress[k]}", progress[k] >= progress[k - 1] - 3)
        assertEquals(2000.0, progress.last(), 5.0)
        assertTrue("half way at the turn", progress[progress.size / 2] in 950.0..1050.0)
        assertEquals(listOf("end-cue"), run.events.map { it.first.type })
        assertEquals("You have reached the end of Out and Back.", run.events[0].first.text)
        assertTrue("the end cue comes at the end", run.events[0].second > progress.size - 15)
    }

    @Test
    fun aLoopStartsAtItsStartNotItsEnd() {
        // A 1.2 km loop whose start and end both lie under the first fix.
        val run = Run(Navigator(route(0.0 to 0.0, 300.0 to 0.0, 300.0 to 300.0, 0.0 to 300.0, 0.0 to 0.0, name = "Loop")))
        val first = at(1.0, 1.0).let { run.fix(it.first, it.second) }
        assertTrue("progress at the start: ${first.progressM}", first.progressM!! < 5)
        at(10.0, 0.0).let { run.fix(it.first, it.second) }
        assertTrue("no end cue at the start", run.events.none { it.first.type == "end-cue" })
    }

    @Test
    fun aLongRouteStaysCheapAndAShortcutBeyondTheWindowIsStillOnRoute() {
        // 10 km out along a zigzag and back, about 20 km and 2,000 points at 10 m.
        val corners = ArrayList<Pair<Double, Double>>()
        for (k in 0..20) corners.add(k * 500.0 to (if (k % 2 == 0) 0.0 else 120.0))
        val out = corners.toList()
        val nav = Navigator(route(*(out + out.reversed().drop(1)).toTypedArray()))
        val run = Run(nav)
        val started = System.nanoTime()
        var last = 0.0
        for (k in 0 until 20) {
            val (n0, e0) = corners[k]
            val (n1, e1) = corners[k + 1]
            for (s in 0 until 190) {
                val f = s / 190.0
                val p = at(n0 + f * (n1 - n0), e0 + f * (e1 - e0))
                last = run.fix(p.first, p.second).progressM!!
            }
        }
        val ms = (System.nanoTime() - started) / 1e6
        println("windowed matcher: ${run.n} fixes on a ${nav.route.lon.size}-point route in ${"%.0f".format(ms)} ms")
        assertTrue("progress reached the turn: $last", last > 9_900)
        assertTrue(ms < 2_000)
        // Jump 2 km back along the route, past the window: on the line, so never off route.
        repeat(3) { at(8000.0, 0.0).let { assertFalse(run.fix(it.first, it.second).offRoute) } }
        assertTrue(run.events.none { it.first.type == "off-route" })
    }

    @Test
    fun aTurnIsAnnouncedOnceAbout120mAheadAndStraightOnIsNot() {
        val junctions = listOf(
            Junction(300.0, lon0, lat0, "straight", "Dipsea Trail", 3),
            Junction(600.0, lon0, lat0, "left", "Matt Davis Trail", 4),
            Junction(900.0, lon0, lat0, "bear-right", null, 3),
        )
        val run = Run(Navigator(route(0.0 to 0.0, 1200.0 to 0.0, junctions = junctions)))
        var north = 0.0
        while (north < 1100) {
            at(north, 0.0).let { run.fix(it.first, it.second) }
            north += 2.6
        }
        val cues = run.events.filter { it.first.type == "junction-cue" }.map { it.first.text }
        assertEquals(listOf("In 400 feet, turn left onto Matt Davis Trail.", "In 400 feet, bear right."), cues)
        val metric = Navigator(route(0.0 to 0.0, 1200.0 to 0.0, junctions = junctions)).also { it.units = "metric" }
        assertEquals("In 120 metres, turn left onto Matt Davis Trail.", metric.turnText(junctions[1], 118.0))
        assertEquals("Off route. The route is 150 feet away.", metric.also { it.units = "imperial" }.offText(46.8))
    }

    @Test
    fun nextJunctionIsTheFirstAhead() {
        val junctions = listOf(Junction(100.0, lon0, lat0, "left", null, 3), Junction(400.0, lon0, lat0, "right", null, 3))
        val run = Run(Navigator(route(0.0 to 0.0, 600.0 to 0.0, junctions = junctions)))
        assertEquals(0, run.nav.next)
        at(50.0, 0.0).let { assertEquals(0, run.fix(it.first, it.second).next) }
        at(150.0, 0.0).let { assertEquals(1, run.fix(it.first, it.second).next) }
        at(450.0, 0.0).let { assertNull(run.fix(it.first, it.second).next) }
    }

    @Test
    fun splitCuesEachMileWithoutABurstAtTheStart() {
        val cues = SplitCues("imperial")
        assertNull(cues.after(0.0, 0.0, 0.0))
        assertNull(cues.after(1600.0, 1700.0, 240.0))
        assertEquals("1 mile, 30 minutes, 820 feet of climb.", cues.after(1610.0, 1800.0, 250.0))
        assertNull(cues.after(1700.0, 1900.0, 250.0))
        assertEquals("2 miles, 1 hour 4 minutes, 1000 feet of climb.", cues.after(3220.0, 3840.0, 304.8))
        // Switching to kilometres at 3.3 km says nothing for what is behind, then speaks at 4 km.
        cues.units = "metric"
        assertNull(cues.after(3300.0, 3900.0, 305.0))
        assertEquals("4 kilometres, 1 hour 10 minutes, 320 metres of climb.", cues.after(4001.0, 4200.0, 320.0))
    }

    /** A source walked north at 1.3 m/s with 2 s fixes, a few of them poor. */
    private fun source(n: Int): List<Fix> = List(n) { i ->
        val (la, lo) = at(i * 2.6, 0.4 * Math.sin(i / 7.0))
        Fix(1_800_000_000_000L + i * 2000L, la, lo, 100.0, if (i % 37 == 5) 48.0 else 4.0, 1.3, 0.0, 1000.0)
    }

    @Test
    fun theReplaysWrongTurnTripsWithin60mAndComesBack() {
        val plan = Replay.plan(source(1500), 1200.0, 150.0)
        val w = plan.wrongTurn!!
        val nav = Navigator(NavRoute("route", null, "Replay route", plan.routeLon, plan.routeLat, emptyList()))
        val events = ArrayList<Pair<NavEvent, Fix>>()
        for (f in plan.fixes) for (e in nav.update(f.t, f.lat, f.lon, f.acc).events) events.add(e to f)
        assertEquals(listOf("off-route", "on-route", "end-cue"), events.map { it.first.type })
        val (off, fix) = events[0]
        val d = TrackStats.haversineM(w.lat, w.lon, fix.lat, fix.lon)
        println("replay wrong turn at ${w.atM.toInt()} m, ${w.outM.toInt()} m out at ${"%.2f".format(w.speedMps)} m/s: off-route ${"%.1f".format(d)} m from the turn, ${"%.1f".format(off.offM)} m off the line")
        assertTrue("alert $d m from the turn", d <= 60)
    }

    /** The owner's track, when -PswitchbackTrack points at it: replay with a wrong turn, read only. */
    @Test
    fun realTrackReplayTripsOnlyAtTheWrongTurn() {
        val path = System.getProperty("switchback.track").orEmpty()
        assumeTrue("no -PswitchbackTrack given", path.isNotEmpty() && File(path).isFile)
        val fixes = File(path).useLines { lines -> lines.mapNotNull { TrackFormats.parseFix(it) }.toList() }
        val along = run {
            var d = 0.0
            var last: Fix? = null
            for (f in fixes) if (TrackStats.isGood(f.acc)) {
                last?.let { d += TrackStats.haversineM(it.lat, it.lon, f.lat, f.lon) }
                last = f
            }
            d
        }
        val plan = Replay.plan(fixes, along / 2, 150.0)
        val nav = Navigator(NavRoute("route", null, "Replay", plan.routeLon, plan.routeLat, emptyList()))
        val events = ArrayList<Pair<NavEvent, Fix>>()
        for (f in plan.fixes) for (e in nav.update(f.t, f.lat, f.lon, f.acc).events) events.add(e to f)
        val w = plan.wrongTurn!!
        val offs = events.filter { it.first.type == "off-route" }
        println("real track ${File(path).name}: ${plan.fixes.size} fixes, route ${plan.routeLon.size} points, events ${events.map { it.first.type }}")
        assertEquals("one off-route, at the wrong turn", 1, offs.size)
        val d = TrackStats.haversineM(w.lat, w.lon, offs[0].second.lat, offs[0].second.lon)
        println("  off-route ${"%.1f".format(d)} m from the injected turn at ${w.atM.toInt()} m")
        assertTrue(d <= 60)
    }
}
