package com.reductivist.switchback.recorder

import com.reductivist.switchback.recorder.TrackFormats.Point
import java.io.File
import kotlin.math.roundToLong
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Job 2.12 gate: GPX written then read gives the same coordinates to 7 decimals. Run with
 * `gradlew :switchback-recorder:testDebugUnitTest`; add `-PswitchbackTrack=<file.jsonl>` to also
 * run a real recorded track through it (read only).
 */
class TrackFormatsTest {

    private fun e7(v: Double) = (v * 1e7).roundToLong()

    private fun assertSame7(want: List<Point>, got: List<Point>, label: String) {
        assertEquals("$label: point count", want.size, got.size)
        for (i in want.indices) {
            assertEquals("$label: lat at $i", e7(want[i].lat), e7(got[i].lat))
            assertEquals("$label: lon at $i", e7(want[i].lon), e7(got[i].lon))
            assertEquals("$label: time at $i", want[i].t, got[i].t)
            val we = want[i].ele
            val ge = got[i].ele
            if (we == null) assertNull("$label: ele at $i", ge) else assertEquals("$label: ele at $i", (we * 10).roundToLong(), (ge!! * 10).roundToLong())
        }
    }

    private fun resource(name: String) = javaClass.classLoader!!.getResource(name)!!.readText()

    @Test
    fun gpxRoundTripKeepsSevenDecimals() {
        val rnd = Random(42)
        var t = 1_795_896_123_720L
        val points = List(20_000) {
            t += 1 + rnd.nextLong(0, 9_000)
            Point(
                lat = (rnd.nextDouble(-90.0, 90.0) * 1e7).roundToLong() / 1e7,
                lon = (rnd.nextDouble(-180.0, 180.0) * 1e7).roundToLong() / 1e7,
                ele = if (rnd.nextInt(5) == 0) null else (rnd.nextDouble(-100.0, 4500.0) * 10).roundToLong() / 10.0,
                t = t,
            )
        }
        val gpx = TrackFormats.writeGpx("Random <&> track", points, time = points.first().t)
        val parsed = TrackFormats.parse(gpx.byteInputStream())
        assertEquals("gpx", parsed.format)
        assertEquals("Random <&> track", parsed.name)
        assertEquals(1, parsed.pieces.size)
        val piece = parsed.pieces[0]
        assertEquals("track", piece.kind)
        assertTrue(piece.timed)
        assertSame7(points, piece.points, "random")
        println("gpx round trip: ${points.size} points, ${gpx.length} bytes, coordinates equal to 7 decimals")
    }

    @Test
    fun routeRoundTrip() {
        val pts = listOf(Point(37.9061, -122.5503, 72.4), Point(37.8985456, -122.5642123), Point(-0.0000001, 0.0000001, 0.0))
        val parsed = TrackFormats.parse(TrackFormats.writeGpx("A route", pts, asRoute = true).byteInputStream())
        assertEquals("route", parsed.pieces[0].kind)
        assertFalse(parsed.pieces[0].timed)
        assertSame7(pts, parsed.pieces[0].points, "route")
    }

    // The same inputs as app/src/shared/test/check-gpx.mjs.
    private val jsRoute = listOf(
        Point(37.9061, -122.5503, 72.4),
        Point(37.8985456, -122.5642123, 240.0),
        Point(37.8946, -122.5967),
        Point(37.8996, -122.6355, 1.25),
        Point(37.0000001, -122.0000001, -3.5),
    )
    private val jsTrack = (0..3).map { i ->
        Point(37.1000076 + i * 1e-7, -122.1000078 - i * 3e-7, if (i == 2) null else -16.9 + i, 1795896123720L + i * 2017, if (i == 1) null else listOf(3.9, 0.0, 12.25, 48.0)[i])
    }

    @Test
    fun kotlinWriterMatchesThePageWriterByteForByte() {
        assertEquals(resource("route-from-js.gpx"), TrackFormats.writeGpx("Dipsea & Steep Ravine <loop>", jsRoute, asRoute = true))
        assertEquals(resource("track-from-js.gpx"), TrackFormats.writeGpx("Morning hike", jsTrack, time = jsTrack.first().t))
    }

    @Test
    fun pageGpxReadsBackTheSameCoordinates() {
        val route = TrackFormats.parse(resource("route-from-js.gpx").byteInputStream()).pieces.single()
        assertEquals("Dipsea & Steep Ravine <loop>", route.name)
        // 1.25 m is written as 1.3, to 0.1 m.
        assertSame7(jsRoute.map { if (it.ele == 1.25) it.copy(ele = 1.3) else it }, route.points, "page route")
        val track = TrackFormats.parse(resource("track-from-js.gpx").byteInputStream()).pieces.single()
        assertSame7(jsTrack, track.points, "page track")
        // Accuracy comes back to 0.1 m; 12.25 is written as 12.3 by both writers.
        assertEquals(listOf(3.9, null, 12.3, 48.0), track.points.map { it.acc })
    }

    @Test
    fun timesInEveryCommonShape() {
        assertEquals(1795896123720L, TrackFormats.parseTime("2026-11-28T20:02:03.720Z"))
        assertEquals(1795896123000L, TrackFormats.parseTime("2026-11-28T20:02:03Z"))
        assertEquals(1795896123000L, TrackFormats.parseTime("2026-11-28T12:02:03-08:00"))
        assertEquals(1795896123000L, TrackFormats.parseTime("2026-11-28T21:02:03+0100"))
        assertEquals(1795896123700L, TrackFormats.parseTime("2026-11-28T20:02:03.7Z"))
        assertEquals(1795896123123L, TrackFormats.parseTime("2026-11-28T20:02:03.123456Z"))
        assertEquals(1795896123000L, TrackFormats.parseTime("2026-11-28T20:02:03"))
        assertEquals(0L, TrackFormats.parseTime("1970-01-01T00:00:00Z"))
        assertEquals(951782400000L, TrackFormats.parseTime("2000-02-29T00:00:00Z"))
        assertNull(TrackFormats.parseTime("yesterday"))
        assertNull(TrackFormats.parseTime("2026-13-01T00:00:00Z"))
        for (ms in listOf(0L, 951782400000L, 1795896123720L, 4102444799999L)) assertEquals(ms, TrackFormats.parseTime(TrackFormats.formatTime(ms)))
        assertEquals("2026-11-28T20:02:03.720Z", TrackFormats.formatTime(1795896123720L))
    }

    @Test
    fun kmlLineStringAndGxTrack() {
        val kml = """<?xml version="1.0" encoding="UTF-8"?>
            <kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
              <Document><name>Doc</name>
                <Placemark><name>Line</name><LineString><coordinates>
                  -122.5503,37.9061,72.4 -122.5642123,37.8985456
                  -122.5967,37.8946,10
                </coordinates></LineString></Placemark>
                <Placemark><name>Recorded</name><gx:Track>
                  <when>2026-11-28T20:02:03.720Z</when><when>2026-11-28T20:02:05Z</when>
                  <gx:coord>-122.1000078 37.1000076 -16.9</gx:coord><gx:coord>-122.1000081 37.1000077 -15.9</gx:coord>
                </gx:Track></Placemark>
                <Placemark><name>Just a point</name><Point><coordinates>-122,37</coordinates></Point></Placemark>
              </Document>
            </kml>"""
        val parsed = TrackFormats.parse(kml.byteInputStream())
        assertEquals("kml", parsed.format)
        assertEquals("Doc", parsed.name)
        assertEquals(2, parsed.pieces.size)
        val line = parsed.pieces[0]
        assertEquals("Line", line.name)
        assertEquals("route", line.kind)
        assertSame7(listOf(Point(37.9061, -122.5503, 72.4), Point(37.8985456, -122.5642123), Point(37.8946, -122.5967, 10.0)), line.points, "kml line")
        val track = parsed.pieces[1]
        assertEquals("track", track.kind)
        assertTrue(track.timed)
        assertSame7(listOf(Point(37.1000076, -122.1000078, -16.9, 1795896123720L), Point(37.1000077, -122.1000081, -15.9, 1795896125000L)), track.points, "gx track")
    }

    @Test
    fun gpxTenWithSeveralPiecesEntitiesAndBom() {
        val gpx = "﻿" + """<?xml version="1.0"?>
            <gpx version="1.0" creator="x" xmlns="http://www.topografix.com/GPX/1/0">
              <name>Old &amp; gold</name>
              <wpt lat="1" lon="2"><name>ignored</name></wpt>
              <trk><name>One</name>
                <trkseg><trkpt lat="37.1" lon="-122.1"><time>2026-11-28T20:00:00Z</time></trkpt></trkseg>
                <trkseg><trkpt lat="37.2" lon="-122.2"><time>2026-11-28T20:00:02Z</time></trkpt>
                        <trkpt lat="999" lon="-122.2"><time>2026-11-28T20:00:03Z</time></trkpt></trkseg>
              </trk>
              <rte><name>Two</name><rtept lat="38" lon="-121"/><rtept lat="38.1" lon="-121.1"/></rte>
            </gpx>"""
        val parsed = TrackFormats.parse(gpx.toByteArray(Charsets.UTF_8).inputStream())
        assertEquals("Old & gold", parsed.name)
        assertEquals(listOf("One", "Two"), parsed.pieces.map { it.name })
        assertEquals("segments join, the point at lat 999 is dropped", 2, parsed.pieces[0].points.size)
        assertEquals("route", parsed.pieces[1].kind)
    }

    @Test
    fun refusesWhatIsNotGpxOrKml() {
        for (text in listOf("<html><body>x</body></html>", "not xml at all", "<gpx><trk>")) {
            try {
                TrackFormats.parse(text.byteInputStream())
                fail("parsed: $text")
            } catch (e: TrackFormats.FormatException) {
                // expected
            }
        }
    }

    @Test
    fun externalEntitiesAreNeverRead() {
        val secret = File.createTempFile("switchback", ".txt").apply { writeText("SECRET"); deleteOnExit() }
        val gpx = """<?xml version="1.0"?><!DOCTYPE gpx [<!ENTITY x SYSTEM "file://${secret.absolutePath}">]>
            <gpx version="1.1"><trk><name>a&x;b</name><trkseg>
            <trkpt lat="1" lon="2"/><trkpt lat="1.1" lon="2.1"/></trkseg></trk></gpx>"""
        val name = try {
            TrackFormats.parse(gpx.byteInputStream()).pieces.firstOrNull()?.name
        } catch (e: TrackFormats.FormatException) {
            null // refusing the file is fine too
        }
        assertFalse("entity text leaked: $name", name?.contains("SECRET") == true)
    }

    @Test
    fun recorderLinesReadAndWriteBack() {
        val line = """{"t":1795896123720,"lat":37.1000076,"lon":-122.1000078,"alt":-16.9,"acc":15.8,"spd":null,"brg":null,"hPa":1013.02}"""
        val p = TrackFormats.parseFixLine(line)!!
        assertEquals(Point(37.1000076, -122.1000078, -16.9, 1795896123720L, 15.8), p)
        assertEquals(
            """{"t":1795896123720,"lat":37.1000076,"lon":-122.1000078,"alt":-16.9,"acc":15.8,"spd":null,"brg":null,"hPa":null}""",
            TrackFormats.fixLine(p),
        )
        assertEquals(
            """{"t":1795896123720,"lat":37.1000076,"lon":-122.1000078,"alt":-16.9,"acc":null,"spd":null,"brg":null,"hPa":null}""",
            TrackFormats.fixLine(p.copy(acc = null)),
        )
        val full = TrackFormats.parseFix(line)!!
        assertEquals(TrackFormats.Fix(1795896123720L, 37.1000076, -122.1000078, -16.9, 15.8, null, null, 1013.02), full)
        assertNull(TrackFormats.parseFixLine("""{"lat":1,"lon":2}"""))
        val trimmed = TrackFormats.readFixes(sequenceOf(line, "", TrackFormats.fixLine(p.copy(t = p.t!! + 5000))), from = p.t + 1)
        assertEquals(1, trimmed.size)
    }

    @Test
    fun trashIsPurgedOnlyWithADeletionTimeOver30DaysOld() {
        val now = 1_800_000_000_000L
        val day = 86_400_000L
        assertFalse("no deletion time: never", TrackFormats.purgeable(null, now))
        assertFalse("zero: never", TrackFormats.purgeable(0L, now))
        assertFalse("in the future: never", TrackFormats.purgeable(now + day, now))
        assertFalse("29 days: kept", TrackFormats.purgeable(now - 29 * day, now))
        assertFalse("exactly 30 days: kept", TrackFormats.purgeable(now - 30 * day, now))
        assertTrue("31 days: purged", TrackFormats.purgeable(now - 31 * day, now))
    }

    @Test
    fun liveFixesAreRoundedExactlyAsTheFileHoldsThem() {
        // The service writes recorderLine and reads it back before the stats and the route see
        // the fix, so a 30.04 m fix is good live and after, and 30.06 m is bad both times.
        val raw = TrackFormats.Fix(1795896123720L, 37.10000764999, -122.10000775001, 12.349, 30.04, 1.234567, 359.96, 1013.016)
        val line = TrackFormats.recorderLine(raw)
        assertEquals("""{"t":1795896123720,"lat":37.1000076,"lon":-122.1000078,"alt":12.3,"acc":30.0,"spd":1.23,"brg":360.0,"hPa":1013.02}""", line)
        val live = TrackFormats.parseFix(line)!!
        assertFalse("raw 30.04 m is past 30 m", TrackStats.isGood(raw.acc))
        assertTrue("written as 30.0 m: good", TrackStats.isGood(live.acc))
        assertEquals(30.0, live.acc!!, 0.0)
        assertEquals(1013.02, live.hPa!!, 0.0)
        val bad = TrackFormats.parseFix(TrackFormats.recorderLine(raw.copy(acc = 30.06)))!!
        assertFalse(TrackStats.isGood(bad.acc))
        assertTrue(TrackFormats.recorderLine(raw, wall = 42L).endsWith(",\"w\":42}"))
    }

    @Test
    fun aPhotoTakesTheGoodFixNearestItsTime() {
        val f = File.createTempFile("switchback", ".jsonl").apply { deleteOnExit() }
        f.writeText(listOf(
            TrackFormats.Fix(1_000, 37.0, -122.0, null, 5.0),
            TrackFormats.Fix(3_000, 37.1, -122.0, null, 80.0),
            TrackFormats.Fix(5_000, 37.2, -122.0, null, 4.0),
            TrackFormats.Fix(9_000, 37.3, -122.0, null, 6.0),
        ).joinToString("\n") { TrackFormats.recorderLine(it) } + "\n")
        assertEquals(37.2, Marks.nearestFix(f, 3_400)!!.lat, 0.0) // 3,000 is nearer but poor
        assertEquals(37.0, Marks.nearestFix(f, 0)!!.lat, 0.0)
        assertEquals(37.3, Marks.nearestFix(f, 20_000)!!.lat, 0.0)
        assertEquals(3_400L, Marks.trackTime(Marks.nearestFix(f, 3_400)!!, 3_400, 1.0))
    }

    @Test
    fun aWaypointIsRemovedByItsTimeAndNothingElseMoves() {
        val dir = kotlin.io.path.createTempDirectory("switchback").toFile().apply { deleteOnExit() }
        val f = File(dir, "h.marks.jsonl")
        val a = Marks.make(f, "waypoint", null, 37.0, -122.0, 5.0, null, 1_000, null)
        f.appendText("$a\n")
        val b = Marks.make(f, "waypoint", null, 37.1, -122.0, 5.0, null, 2_000, null)
        f.appendText("$b\n")
        val p = Marks.make(f, "photo", null, 37.2, -122.0, 5.0, null, 2_000, "x.jpg")
        f.appendText("$p\n")
        assertFalse(Marks.removeWaypoint(f, 9_999))
        assertTrue(Marks.removeWaypoint(f, 2_000)) // the waypoint, never the photo at the same time
        val left = f.readLines().filter { it.isNotBlank() }.map { org.json.JSONObject(it) }
        assertEquals(listOf("Waypoint 1", "Photo 1"), left.map { it.getString("name") })
        assertFalse(File(dir, "h.marks.jsonl.tmp").exists())
    }

    @Test
    fun aReplayedPhotoTakesTheFixWrittenNearestItsWallTime() {
        // A replay at 10x: t runs 20 s a fix while the lines are written 2 s apart (w).
        val f = File.createTempFile("switchback", ".jsonl").apply { deleteOnExit() }
        f.writeText((0 until 5).joinToString("\n") { i ->
            TrackFormats.recorderLine(TrackFormats.Fix(100_000L + i * 20_000L, 37.0 + i * 0.001, -122.0, null, 4.0), wall = 1_000_000L + i * 2_000L)
        } + "\n")
        assertEquals(1_004_000L, TrackFormats.parseFix(f.readLines()[2])!!.w)
        // Taken at wall 1,004,900: the fix written at 1,004,000 (t 140,000), not the one whose t is near.
        val fix = Marks.nearestFix(f, 1_004_900)!!
        assertEquals(37.002, fix.lat, 1e-9)
        // Its time in the track's base: 140,000 plus 900 ms of wall at 10x.
        assertEquals(149_000L, Marks.trackTime(fix, 1_004_900, 10.0))
    }

    @Test
    fun accuracyGoesThroughGpxSoAReimportCountsTheSameFixes() {
        val pts = listOf(
            Point(37.1, -122.1, 10.0, 1_000L, 4.0),
            Point(37.1001, -122.1, 11.0, 3_000L, 64.0),
            Point(37.1002, -122.1, null, 5_000L, null),
        )
        val gpx = TrackFormats.writeGpx("Acc", pts, time = 1_000L)
        assertTrue(gpx.contains("xmlns:sb=\"urn:switchback:gpx:1\""))
        assertTrue(gpx.contains("<extensions><sb:acc>64.0</sb:acc></extensions>"))
        val back = TrackFormats.parse(gpx.byteInputStream()).pieces.single().points
        assertEquals(listOf(4.0, 64.0, null), back.map { it.acc })
        // Routes never carry the namespace or accuracy.
        val route = TrackFormats.writeGpx("R", pts, asRoute = true)
        assertFalse(route.contains("sb:"))
        // Another app's element named acc in its own namespace is not ours.
        val foreign = """<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1" xmlns:x="urn:other"><trk><trkseg>
            <trkpt lat="1" lon="2"><time>2026-11-28T20:00:00Z</time><extensions><x:acc>3</x:acc></extensions></trkpt>
            <trkpt lat="1.1" lon="2"><time>2026-11-28T20:00:02Z</time></trkpt></trkseg></trk></gpx>"""
        assertEquals(listOf<Double?>(null, null), TrackFormats.parse(foreign.byteInputStream()).pieces.single().points.map { it.acc })
    }

    /** The owner's recorded track, read only, when -PswitchbackTrack points at it. */
    @Test
    fun realTrackRoundTrip() {
        val path = System.getProperty("switchback.track").orEmpty()
        assumeTrue("no -PswitchbackTrack given", path.isNotEmpty() && File(path).isFile)
        val points = File(path).useLines { TrackFormats.readFixes(it) }
        val gpx = TrackFormats.writeGpx("Real track", points, time = points.first().t)
        val back = TrackFormats.parse(gpx.byteInputStream()).pieces.single()
        assertSame7(points, back.points, "real track")
        // Accuracy comes back too, so an imported copy counts the same fixes as the recording.
        assertEquals("real track accuracy", points.map { it.acc }, back.points.map { it.acc })
        // And through the recorder's line format again, as an import writes it.
        val again = back.points.map { TrackFormats.parseFixLine(TrackFormats.fixLine(it))!! }
        assertSame7(points, again, "real track as import lines")
        println("real track ${File(path).name}: ${points.size} points through GPX and back, coordinates equal to 7 decimals, times exact")
    }
}
