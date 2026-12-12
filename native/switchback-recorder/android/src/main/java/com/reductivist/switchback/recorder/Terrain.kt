package com.reductivist.switchback.recorder

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import java.io.ByteArrayInputStream
import java.io.Closeable
import java.io.File
import java.io.RandomAccessFile
import java.util.zip.GZIPInputStream
import org.json.JSONObject

/**
 * A PMTiles v3 archive read straight from a file: the header, gzip or plain directories, leaf
 * directories and Hilbert tile ids, after the reference reader (the `pmtiles` 4.5.0 package the
 * page uses). No Android classes, so PmtilesTest reads the real terrain pack on the Mac with it.
 * Brotli and zstd directories are refused: reading them would need a library HANDOFF does not name.
 */
class Pmtiles(file: File) : Closeable {

    class Entry(val tileId: Long, val offset: Long, val length: Int, val runLength: Long)

    private val raf = RandomAccessFile(file, "r")
    val rootOffset: Long
    val rootLength: Int
    val leafOffset: Long
    val tileDataOffset: Long
    val internalCompression: Int
    val tileCompression: Int
    val tileType: Int
    val minZoom: Int
    val maxZoom: Int
    private val root: List<Entry>
    private val leaves = object : LinkedHashMap<Long, List<Entry>>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Long, List<Entry>>?) = size > 64
    }

    init {
        val h = read(0, 127)
        require(String(h, 0, 7, Charsets.US_ASCII) == "PMTiles") { "not a PMTiles archive" }
        require(h[7].toInt() == 3) { "PMTiles spec version ${h[7]} is not 3" }
        rootOffset = u64(h, 8)
        rootLength = u64(h, 16).toInt()
        leafOffset = u64(h, 40)
        tileDataOffset = u64(h, 56)
        internalCompression = h[97].toInt() and 0xff
        tileCompression = h[98].toInt() and 0xff
        tileType = h[99].toInt() and 0xff
        minZoom = h[100].toInt() and 0xff
        maxZoom = h[101].toInt() and 0xff
        require(internalCompression == 1 || internalCompression == 2) { "directory compression $internalCompression is not plain or gzip" }
        root = directory(rootOffset, rootLength)
    }

    private fun read(offset: Long, length: Int): ByteArray {
        val b = ByteArray(length)
        synchronized(raf) {
            raf.seek(offset)
            raf.readFully(b)
        }
        return b
    }

    private fun u64(b: ByteArray, at: Int): Long {
        var v = 0L
        for (i in 7 downTo 0) v = (v shl 8) or (b[at + i].toLong() and 0xff)
        return v
    }

    private fun inflate(bytes: ByteArray, compression: Int): ByteArray = when (compression) {
        0, 1 -> bytes
        2 -> GZIPInputStream(ByteArrayInputStream(bytes)).use { it.readBytes() }
        else -> throw IllegalStateException("compression $compression is not plain or gzip")
    }

    private fun directory(offset: Long, length: Int): List<Entry> {
        val buf = inflate(read(offset, length), internalCompression)
        var pos = 0
        fun varint(): Long {
            var v = 0L
            var shift = 0
            while (true) {
                val b = buf[pos++].toLong() and 0xff
                v = v or ((b and 0x7f) shl shift)
                if (b < 0x80) return v
                shift += 7
                require(shift < 64) { "varint longer than 10 bytes" }
            }
        }
        val n = varint().toInt()
        val ids = LongArray(n)
        var last = 0L
        for (i in 0 until n) {
            last += varint()
            ids[i] = last
        }
        val runs = LongArray(n) { varint() }
        val lengths = IntArray(n) { varint().toInt() }
        val offsets = LongArray(n)
        for (i in 0 until n) {
            val v = varint()
            offsets[i] = if (v == 0L && i > 0) offsets[i - 1] + lengths[i - 1] else v - 1
        }
        return List(n) { Entry(ids[it], offsets[it], lengths[it], runs[it]) }
    }

    private fun find(entries: List<Entry>, tileId: Long): Entry? {
        var m = 0
        var n = entries.size - 1
        while (m <= n) {
            val k = (n + m) ushr 1
            val cmp = tileId - entries[k].tileId
            if (cmp > 0) m = k + 1 else if (cmp < 0) n = k - 1 else return entries[k]
        }
        if (n >= 0 && (entries[n].runLength == 0L || tileId - entries[n].tileId < entries[n].runLength)) return entries[n]
        return null
    }

    /** The tile's bytes, or null where the archive holds none. */
    fun tile(z: Int, x: Int, y: Int): ByteArray? {
        if (z < minZoom || z > maxZoom) return null
        val id = tileId(z, x, y)
        var dir = root
        for (depth in 0..3) {
            val e = find(dir, id) ?: return null
            if (e.runLength > 0) return inflate(read(tileDataOffset + e.offset, e.length), tileCompression)
            val key = leafOffset + e.offset
            dir = synchronized(leaves) { leaves[key] } ?: directory(key, e.length).also { synchronized(leaves) { leaves[key] = it } }
        }
        throw IllegalStateException("directory deeper than 3 levels")
    }

    /** Calls `fn` with the first `head` bytes of every distinct tile in the archive. */
    fun forEachTileHead(head: Int, fn: (ByteArray) -> Unit) {
        val seen = HashSet<Long>()
        fun walk(entries: List<Entry>, depth: Int) {
            require(depth <= 3) { "directory deeper than 3 levels" }
            for (e in entries) {
                if (e.runLength > 0) {
                    if (seen.add(e.offset)) fn(read(tileDataOffset + e.offset, Math.min(head, e.length)))
                } else walk(directory(leafOffset + e.offset, e.length), depth + 1)
            }
        }
        walk(root, 0)
    }

    override fun close() = raf.close()

    companion object {
        /** The reference reader's zxyToTileId, in Long arithmetic. */
        fun tileId(z: Int, x: Int, y: Int): Long {
            require(z in 0..26) { "zoom $z out of range" }
            require(x in 0 until (1 shl z) && y in 0 until (1 shl z)) { "tile $x/$y outside zoom $z" }
            var r = ((1L shl z) * (1L shl z) - 1) / 3
            if (z == 0) return r
            var n = z - 1
            var s = x.toLong()
            var i = y.toLong()
            var a = 1L shl n
            while (a > 0) {
                val c = s and a
                val l = i and a
                r += ((3 * c) xor l) * (1L shl n)
                if (l == 0L) {
                    if (c != 0L) {
                        val ns = a - 1 - i
                        val ni = a - 1 - s
                        s = ns
                        i = ni
                    } else {
                        val t = s
                        s = i
                        i = t
                    }
                }
                a = a shr 1
                n--
            }
            return r
        }
    }
}

/**
 * Terrain heights from the region's terrain pack, sampled exactly as app/src/shared/terrain.ts
 * samples them: zoom 12, pixel centres, bilinear inside one tile with its edge pixels held,
 * heights kept as 32-bit floats as the page's Float32Array keeps them. Tiles load synchronously
 * (the page awaits them), so every good fix gets a height whenever the pack covers it.
 */
class TerrainSampler(
    private val tiles: (Int, Int, Int) -> ByteArray?,
    private val decode: (ByteArray) -> Tile?,
    val zoom: Int = 12,
    private val maxTiles: Int = 8,
) {
    class Tile(val width: Int, val data: FloatArray)

    private val cache = object : LinkedHashMap<String, Tile?>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Tile?>?) = size > maxTiles
    }

    private fun project(lat: Double, lon: Double): DoubleArray {
        val n = StrictMath.pow(2.0, zoom.toDouble())
        val r = lat * Math.PI / 180
        return doubleArrayOf(
            (lon + 180) / 360 * n,
            (1 - StrictMath.log(StrictMath.tan(r) + 1 / StrictMath.cos(r)) / Math.PI) / 2 * n,
        )
    }

    private fun tileAt(tx: Int, ty: Int): Tile? {
        val key = "$tx/$ty"
        synchronized(cache) {
            if (cache.containsKey(key)) return cache[key]
        }
        val bytes = try {
            tiles(zoom, tx, ty)
        } catch (e: Exception) {
            null
        }
        val tile = if (bytes == null || bytes.isEmpty()) null else decode(bytes)
        synchronized(cache) { cache[key] = tile }
        return tile
    }

    /** Height in metres, or null where the pack has no tile. */
    fun at(lat: Double, lon: Double): Double? {
        val (fx, fy) = project(lat, lon).let { it[0] to it[1] }
        val tx = Math.floor(fx).toInt()
        val ty = Math.floor(fy).toInt()
        if (tx < 0 || ty < 0 || tx >= (1 shl zoom) || ty >= (1 shl zoom)) return null
        val tile = tileAt(tx, ty) ?: return null
        val w = tile.width
        val px = Math.min(Math.max((fx - tx) * w - 0.5, 0.0), (w - 1).toDouble())
        val py = Math.min(Math.max((fy - ty) * w - 0.5, 0.0), (w - 1).toDouble())
        val x0 = Math.floor(px).toInt()
        val y0 = Math.floor(py).toInt()
        val x1 = Math.min(x0 + 1, w - 1)
        val y1 = Math.min(y0 + 1, w - 1)
        val dx = px - x0
        val dy = py - y0
        val d = tile.data
        val top = d[y0 * w + x0].toDouble() * (1 - dx) + d[y0 * w + x1].toDouble() * dx
        val bottom = d[y1 * w + x0].toDouble() * (1 - dx) + d[y1 * w + x1].toDouble() * dx
        return top * (1 - dy) + bottom * dy
    }

    companion object {
        /** One Terrarium tile from its bytes into heights, the page's formula, stored as floats. */
        fun terrarium(width: Int, height: Int, argb: IntArray): Tile {
            val data = FloatArray(width * height)
            for (i in data.indices) {
                val c = argb[i]
                val r = (c shr 16) and 0xff
                val g = (c shr 8) and 0xff
                val b = c and 0xff
                data[i] = (r * 256.0 + g + b / 256.0 - 32768).toFloat()
            }
            return Tile(width, data)
        }
    }
}

/** The terrain pack on the phone, opened from the packs folder's manifest. */
object PackTerrain {

    /**
     * Decodes a WebP tile with Android's decoder, not premultiplied. No colour space is asked
     * for, so a tile is never converted (the page decodes with colorSpaceConversion "none"); the
     * pack's tiles are simple lossless WebP (VP8L), which cannot carry an ICC profile at all
     * (PmtilesTest checks every tile).
     */
    fun decodeAndroid(bytes: ByteArray): TerrainSampler.Tile? {
        val opts = BitmapFactory.Options().apply {
            inPremultiplied = false
            inPreferredConfig = Bitmap.Config.ARGB_8888
            inScaled = false
        }
        val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) ?: return null
        return try {
            val px = IntArray(bmp.width * bmp.height)
            bmp.getPixels(px, 0, bmp.width, 0, 0, bmp.width, bmp.height)
            TerrainSampler.terrarium(bmp.width, bmp.height, px)
        } finally {
            bmp.recycle()
        }
    }

    /** The terrain file the manifest in `packsDir` names, or null. */
    fun terrainFile(packsDir: File?): File? {
        if (packsDir == null) return null
        val manifest = File(packsDir, "manifest.json")
        if (!manifest.isFile) return null
        return try {
            val files = JSONObject(manifest.readText()).optJSONArray("files") ?: return null
            for (i in 0 until files.length()) {
                val f = files.optJSONObject(i) ?: continue
                if (f.optString("kind") != "terrain") continue
                val name = f.optString("name")
                if (name.isEmpty() || name.contains('/') || name.contains("..")) return null
                val file = File(packsDir, name)
                return if (file.isFile) file else null
            }
            null
        } catch (e: Exception) {
            null
        }
    }

    /** A sampler over the pack's terrain file, or null when there is none. */
    fun open(packsDir: File?, maxTiles: Int = 8): Pair<TerrainSampler, Pmtiles>? {
        val file = terrainFile(packsDir) ?: return null
        val archive = try {
            Pmtiles(file)
        } catch (e: Exception) {
            android.util.Log.e(RecorderService.TAG, "terrain pack unreadable: ${e.message}")
            return null
        }
        return TerrainSampler({ z, x, y -> archive.tile(z, x, y) }, ::decodeAndroid, 12, maxTiles) to archive
    }
}
