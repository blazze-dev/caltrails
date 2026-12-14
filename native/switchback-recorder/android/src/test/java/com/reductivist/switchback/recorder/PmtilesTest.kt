package com.reductivist.switchback.recorder

import java.io.File
import java.security.MessageDigest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Phase 3: the service reads the terrain pack itself, so the lock screen's climb uses the same
 * terrain as the page. Tile ids and tile bytes must equal the reference reader's (the `pmtiles`
 * 4.5.0 package the page uses; fixture pmtiles-expected.txt). The real-pack test runs when the
 * pack is built (pipeline/out/norcal); sampling is checked on a made-up tile.
 */
class PmtilesTest {

    private fun lines() = javaClass.classLoader!!.getResource("pmtiles-expected.txt")!!.readText().lines().filter { it.isNotBlank() && !it.startsWith("#") }

    @Test
    fun tileIdsMatchTheReferenceReader() {
        var n = 0
        for (l in lines().filter { it.startsWith("id ") }) {
            val p = l.split(' ')
            assertEquals(l, p[4].toLong(), Pmtiles.tileId(p[1].toInt(), p[2].toInt(), p[3].toInt()))
            n++
        }
        assertEquals(11, n)
    }

    @Test
    fun tilesFromTheRealTerrainPackMatchTheReferenceReader() {
        val path = System.getProperty("switchback.terrain").orEmpty()
        assumeTrue("no terrain pack at $path", path.isNotEmpty() && File(path).isFile)
        // build.gradle passes the canonical path, so a link to another region's pack shows its real name.
        assumeTrue("$path is a stand-in, not the NorCal pack the fixture came from", File(path).name == "norcal-terrain.pmtiles")
        Pmtiles(File(path)).use { archive ->
            assertEquals("directories gzip", 2, archive.internalCompression)
            assertEquals("tiles stored plain", 1, archive.tileCompression)
            assertEquals("tiles are WebP", 4, archive.tileType)
            var found = 0
            var lossless = 0
            for (l in lines().filter { it.startsWith("tile ") }) {
                val p = l.split(' ')
                val bytes = archive.tile(p[1].toInt(), p[2].toInt(), p[3].toInt())
                if (p[4] == "null") {
                    assertNull(l, bytes)
                    continue
                }
                assertEquals("$l size", p[4].toInt(), bytes!!.size)
                val sha = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
                assertEquals("$l sha256", p[5], sha)
                if (String(bytes, 12, 4, Charsets.US_ASCII) == "VP8L") lossless++
                found++
            }
            println("terrain pack: $found tiles equal the reference reader byte for byte, $lossless lossless WebP")
            assertEquals("every tile is lossless WebP", found, lossless)
            // Every tile in the pack: simple lossless WebP (VP8L). An ICC profile needs the
            // extended VP8X container, so none of them can carry one.
            var all = 0
            var simple = 0
            archive.forEachTileHead(16) { h ->
                all++
                if (String(h, 0, 4, Charsets.US_ASCII) == "RIFF" && String(h, 8, 8, Charsets.US_ASCII) == "WEBPVP8L") simple++
            }
            println("terrain pack: $simple of $all tiles simple lossless WebP, no VP8X, so no ICCP chunk")
            assertEquals(all, simple)
        }
    }

    @Test
    fun samplingIsTheSameBilinearAsThePage() {
        // A 4 x 4 tile whose height is 10 x column + 100 x row, decoded by a stand-in.
        val tile = TerrainSampler.Tile(4, FloatArray(16) { i -> (10 * (i % 4) + 100 * (i / 4)).toFloat() })
        val s = TerrainSampler({ _, _, _ -> ByteArray(1) }, { tile }, zoom = 1)
        // Tile (0, 0) at zoom 1 spans lon -180..0 and lat 85.05..0.
        fun lonAt(fx: Double) = fx * 360 / 2 - 180
        fun latAt(fy: Double) = Math.toDegrees(Math.atan(Math.sinh(Math.PI * (1 - 2 * fy / 2))))
        // Pixel centre (1, 2): 10 + 200.
        assertEquals(210.0, s.at(latAt(2.5 / 4), lonAt(1.5 / 4))!!, 1e-6)
        // Halfway between columns 1 and 2 on row 0: 15.
        assertEquals(15.0, s.at(latAt(0.5 / 4), lonAt(2.0 / 4))!!, 1e-6)
        // Past the last pixel centre the edge pixel holds: column 3, row 3.
        assertEquals(330.0, s.at(latAt(3.9 / 4), lonAt(3.9 / 4))!!, 1e-6)
        // Before the first pixel centre: column 0, row 0.
        assertEquals(0.0, s.at(latAt(0.1 / 4), lonAt(0.1 / 4))!!, 1e-6)
        // Terrarium: R 128 G 0 B 128 is 0.5 m.
        assertEquals(0.5f, TerrainSampler.terrarium(1, 1, intArrayOf((0xff shl 24) or (128 shl 16) or 128)).data[0])
    }
}
