package com.reductivist.switchback.recorder

import com.reductivist.switchback.recorder.TrackFormats.Fix
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Phase 3 smoke gate's debug replay: the plan the service feeds through its write path. */
class ReplayTest {

    private val lat0 = 37.8
    private val mLat = 6371008.8 * Math.PI / 180

    /** Due north at 1.3 m/s, 2 s fixes; every 37th fix poor. */
    private fun source(n: Int) = List(n) { i ->
        Fix(1_800_000_000_000L + i * 2000L, lat0 + i * 2.6 / mLat, -122.5, 100.0 + i * 0.1, if (i % 37 == 5) 48.0 else 4.0, 1.3, 0.0, 1000.0 - i * 0.01)
    }

    @Test
    fun theWrongTurnGoesLeftOutAndBackAndShiftsWhatFollows() {
        val src = source(1000)
        val plan = Replay.plan(src, 600.0, 150.0)
        val w = plan.wrongTurn!!
        assertTrue("at or just past 600 m", w.atM in 600.0..603.0)
        assertEquals(1.3, w.speedMps, 0.01)
        assertEquals("out and back at 2.6 m a fix", 2 * Math.ceil(150 / 2.6).toInt(), w.fixes)
        assertEquals(src.size + w.fixes, plan.fixes.size)
        val k = plan.fixes.indexOfFirst { it.t == w.relT }
        val detour = plan.fixes.subList(k + 1, k + 1 + w.fixes)
        val far = detour.maxOf { TrackStats.haversineM(w.lat, w.lon, it.lat, it.lon) }
        assertEquals(150.0, far, 0.5)
        // Left of north is west: longitude falls; latitude stays.
        assertTrue(detour.all { it.lon <= -122.5 + 1e-9 && Math.abs(it.lat - w.lat) < 1e-6 })
        assertEquals("ends back at the turn", 0.0, TrackStats.haversineM(w.lat, w.lon, detour.last().lat, detour.last().lon), 0.01)
        assertTrue("detour fixes are good", detour.all { it.acc == 4.0 })
        // Times run on 2 s apart through the detour; later fixes keep their spacing, shifted.
        for (j in 1 until plan.fixes.size) assertTrue("time order at $j", plan.fixes[j].t > plan.fixes[j - 1].t)
        assertEquals(0L, plan.fixes.first().t)
        assertEquals(src.last().t - src.first().t + w.fixes * 2000L, plan.durationMs)
        // The route is the source's good fixes, a straight line: two points after simplifying.
        assertEquals(2, plan.routeLat.size)
    }

    @Test
    fun noWrongTurnIsTheSourceAsItWas() {
        val src = source(50)
        val plan = Replay.plan(src, null, null)
        assertEquals(src.size, plan.fixes.size)
        assertEquals(src.map { it.lat }, plan.fixes.map { it.lat })
        assertEquals(null, plan.wrongTurn)
    }

    @Test
    fun aWrongTurnPastTheEndIsRefused() {
        try {
            Replay.plan(source(20), 5000.0, 150.0)
            fail("planned past the end")
        } catch (e: IllegalArgumentException) {
            assertTrue(e.message!!.contains("past"))
        }
    }

    @Test
    fun simplifyKeepsCornersWithin3m() {
        val lat = doubleArrayOf(0.0, 0.0, 0.0, 0.001, 0.002, 0.002)
        val lon = doubleArrayOf(0.0, 0.001, 0.002, 0.002, 0.002, 0.003)
        val keep = Replay.simplify(lat, lon, 3.0).toList()
        assertEquals(listOf(0, 2, 4, 5), keep)
    }
}
