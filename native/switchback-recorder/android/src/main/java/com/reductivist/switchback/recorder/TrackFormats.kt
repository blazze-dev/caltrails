package com.reductivist.switchback.recorder

import java.io.InputStream
import java.util.Locale
import javax.xml.parsers.SAXParserFactory
import org.xml.sax.Attributes
import org.xml.sax.InputSource
import org.xml.sax.helpers.DefaultHandler

/**
 * Track files in and out, with no Android classes, so JVM unit tests cover them: GPX 1.1
 * writing, GPX (1.0 and 1.1) and KML reading, ISO 8601 times, and the recorder's own JSON line
 * per fix. Coordinates are written to 7 decimals, as the recorder writes them (about 1 cm).
 */
object TrackFormats {

    /**
     * One point of a track or route. `t` is epoch ms, null when the file gives no time. `acc` is
     * the fix's horizontal accuracy in metres, kept through GPX in the app's extension.
     */
    data class Point(val lat: Double, val lon: Double, val ele: Double? = null, val t: Long? = null, val acc: Double? = null)

    /** The namespace of the one GPX extension the app writes: each fix's accuracy. It keeps the codename. */
    const val SB_NS = "urn:switchback:gpx:1"

    /** A `trk`, `rte` or KML placemark. `kind` is "track" for trk and gx:Track, "route" otherwise. */
    data class Piece(val name: String?, val kind: String, val points: List<Point>) {
        /** True when every point has a time and they never go backwards: it can be a recorded track. */
        val timed: Boolean
            get() = points.isNotEmpty() && points.all { it.t != null } &&
                points.zipWithNext().all { (a, b) -> b.t!! >= a.t!! }
    }

    data class Parsed(val format: String, val name: String?, val pieces: List<Piece>)

    class FormatException(message: String) : Exception(message)

    // ---- times -------------------------------------------------------------------------------

    private val ISO = Regex("""^\s*(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?\s*$""")

    /** Days from 1970-01-01 to a civil date (proleptic Gregorian), after Howard Hinnant. */
    private fun daysFromCivil(y0: Int, m: Int, d: Int): Long {
        val y = if (m <= 2) y0 - 1 else y0
        val era = (if (y >= 0) y else y - 399) / 400
        val yoe = y - era * 400
        val doy = (153 * (m + (if (m > 2) -3 else 9)) + 2) / 5 + d - 1
        val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146097L + doe - 719468L
    }

    private fun civilFromDays(z0: Long): IntArray {
        val z = z0 + 719468
        val era = (if (z >= 0) z else z - 146096) / 146097
        val doe = z - era * 146097
        val yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365
        val y = yoe + era * 400
        val doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        val mp = (5 * doy + 2) / 153
        val d = doy - (153 * mp + 2) / 5 + 1
        val m = mp + (if (mp < 10) 3 else -9)
        return intArrayOf((y + (if (m <= 2) 1 else 0)).toInt(), m.toInt(), d.toInt())
    }

    /** Epoch ms of an ISO 8601 time; a time without a zone is read as UTC. Null if unreadable. */
    fun parseTime(text: String?): Long? {
        val m = ISO.matchEntire(text ?: return null) ?: return null
        val g = m.groupValues
        val year = g[1].toInt()
        val month = g[2].toInt()
        val day = g[3].toInt()
        val hour = g[4].ifEmpty { "0" }.toInt()
        val minute = g[5].ifEmpty { "0" }.toInt()
        val second = g[6].ifEmpty { "0" }.toInt()
        if (month !in 1..12 || day !in 1..31 || hour > 23 || minute > 59 || second > 60) return null
        val ms = if (g[7].isEmpty()) 0 else (g[7] + "00").substring(0, 3).toInt()
        var offsetMin = 0
        val zone = g[8]
        if (zone.isNotEmpty() && zone != "Z") {
            val sign = if (zone[0] == '-') -1 else 1
            val digits = zone.substring(1).replace(":", "")
            offsetMin = sign * (digits.substring(0, 2).toInt() * 60 + (if (digits.length >= 4) digits.substring(2, 4).toInt() else 0))
        }
        val days = daysFromCivil(year, month, day)
        return ((days * 24 + hour) * 60 + minute - offsetMin) * 60_000L + second * 1000L + ms
    }

    /** "2026-11-28T20:02:03.720Z". */
    fun formatTime(epochMs: Long): String {
        val days = Math.floorDiv(epochMs, 86_400_000L)
        val msOfDay = Math.floorMod(epochMs, 86_400_000L)
        val (y, mo, d) = civilFromDays(days).let { Triple(it[0], it[1], it[2]) }
        val h = msOfDay / 3_600_000
        val mi = (msOfDay / 60_000) % 60
        val s = (msOfDay / 1000) % 60
        val ms = msOfDay % 1000
        return String.format(Locale.ROOT, "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ", y, mo, d, h, mi, s, ms)
    }

    // ---- GPX out -----------------------------------------------------------------------------

    fun escapeXml(s: String): String = buildString(s.length) {
        for (c in s) when (c) {
            '&' -> append("&amp;")
            '<' -> append("&lt;")
            '>' -> append("&gt;")
            '"' -> append("&quot;")
            '\'' -> append("&apos;")
            else -> if (c.code < 0x20 && c != '\n' && c != '\t' && c != '\r') append(' ') else append(c)
        }
    }

    private fun coord(v: Double) = String.format(Locale.ROOT, "%.7f", v)

    private fun ele(v: Double) = String.format(Locale.ROOT, "%.1f", v)

    /**
     * GPX 1.1 text. Timed points go out as a track (`trk`), untimed ones as a route (`rte`), so
     * a route made on the trail page reads as a route in other apps too. A track carries each
     * fix's accuracy as `<extensions><sb:acc>`, so a recording exported and imported again
     * counts the same fixes (the 30 m rule) and measures the same distance.
     */
    fun writeGpx(name: String?, points: List<Point>, asRoute: Boolean = false, time: Long? = null): String = buildString {
        append("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n")
        append("<gpx version=\"1.1\" creator=\"caltrails\" xmlns=\"http://www.topografix.com/GPX/1/1\"")
        if (!asRoute) append(" xmlns:sb=\"").append(SB_NS).append('"')
        append(">\n")
        append("  <metadata>")
        if (!name.isNullOrBlank()) append("<name>").append(escapeXml(name)).append("</name>")
        if (time != null) append("<time>").append(formatTime(time)).append("</time>")
        append("</metadata>\n")
        val tag = if (asRoute) "rte" else "trk"
        val pt = if (asRoute) "rtept" else "trkpt"
        append("  <").append(tag).append(">\n")
        if (!name.isNullOrBlank()) append("    <name>").append(escapeXml(name)).append("</name>\n")
        if (!asRoute) append("    <trkseg>\n")
        val indent = if (asRoute) "    " else "      "
        for (p in points) {
            append(indent).append('<').append(pt).append(" lat=\"").append(coord(p.lat)).append("\" lon=\"").append(coord(p.lon)).append('"')
            val acc = if (!asRoute && p.acc != null && p.acc.isFinite()) p.acc else null
            if (p.ele == null && p.t == null && acc == null) {
                append("/>\n")
                continue
            }
            append('>')
            if (p.ele != null && p.ele.isFinite()) append("<ele>").append(ele(p.ele)).append("</ele>")
            if (p.t != null) append("<time>").append(formatTime(p.t)).append("</time>")
            if (acc != null) append("<extensions><sb:acc>").append(ele(acc)).append("</sb:acc></extensions>")
            append("</").append(pt).append(">\n")
        }
        if (!asRoute) append("    </trkseg>\n")
        append("  </").append(tag).append(">\n")
        append("</gpx>\n")
    }

    // ---- GPX and KML in ----------------------------------------------------------------------

    private fun newReader(handler: DefaultHandler): (InputStream) -> Unit {
        val factory = SAXParserFactory.newInstance()
        factory.isNamespaceAware = true
        // No external entities or DTDs: a file from anywhere must not reach the network or disk.
        for ((feature, on) in listOf(
            "http://xml.org/sax/features/external-general-entities" to false,
            "http://xml.org/sax/features/external-parameter-entities" to false,
            "http://apache.org/xml/features/nonvalidating/load-external-dtd" to false,
        )) {
            try {
                factory.setFeature(feature, on)
            } catch (_: Exception) {
                // Android's parser does not know every feature; it never loads external entities.
            }
        }
        return { input ->
            val reader = factory.newSAXParser().xmlReader
            reader.contentHandler = handler
            reader.entityResolver = org.xml.sax.EntityResolver { _, _ -> InputSource(java.io.StringReader("")) }
            reader.parse(InputSource(input))
        }
    }

    /** Reads a GPX or KML file, telling them apart by the root element. */
    fun parse(input: InputStream): Parsed {
        val handler = Reader()
        try {
            newReader(handler)(input)
        } catch (e: StopParsing) {
            // not GPX or KML
        } catch (e: org.xml.sax.SAXException) {
            throw FormatException("not readable as XML: ${e.message}")
        }
        val format = handler.format ?: throw FormatException("not a GPX or KML file")
        return Parsed(format, handler.docName, handler.pieces.filter { it.points.isNotEmpty() })
    }

    private class StopParsing : org.xml.sax.SAXException("stop")

    private class Reader : DefaultHandler() {
        var format: String? = null
        var docName: String? = null
        val pieces = mutableListOf<Piece>()

        private val path = ArrayList<String>()
        private val text = StringBuilder()
        private var collecting = false

        // GPX
        private var pieceName: String? = null
        private var pieceKind = "track"
        private var points = ArrayList<Point>()
        private var lat = 0.0
        private var lon = 0.0
        private var pointEle: Double? = null
        private var pointTime: Long? = null
        private var pointAcc: Double? = null
        private var inPoint = false

        // KML
        private var placemarkName: String? = null
        private var kmlPoints = ArrayList<Point>()
        private var kmlKind = "route"
        private var whens = ArrayList<Long?>()
        private var coords = ArrayList<Point>()

        private fun parent(n: Int = 1) = if (path.size > n) path[path.size - 1 - n] else ""

        override fun startElement(uri: String?, localName: String?, qName: String?, atts: Attributes) {
            val name = localName?.ifEmpty { null } ?: qName?.substringAfter(':') ?: ""
            if (path.isEmpty()) {
                format = when (name.lowercase(Locale.ROOT)) {
                    "gpx" -> "gpx"
                    "kml" -> "kml"
                    else -> throw StopParsing()
                }
            }
            path.add(name)
            text.setLength(0)
            collecting = false
            if (format == "gpx") {
                when (name) {
                    "trk", "rte" -> {
                        pieceName = null
                        pieceKind = if (name == "trk") "track" else "route"
                        points = ArrayList()
                    }
                    "trkpt", "rtept" -> {
                        lat = atts.getValue("lat")?.trim()?.toDoubleOrNull() ?: Double.NaN
                        lon = atts.getValue("lon")?.trim()?.toDoubleOrNull() ?: Double.NaN
                        pointEle = null
                        pointTime = null
                        pointAcc = null
                        inPoint = true
                    }
                    "name", "ele", "time" -> collecting = true
                    "acc" -> collecting = inPoint && uri == SB_NS
                }
            } else {
                when (name) {
                    "Placemark" -> {
                        placemarkName = null
                        kmlPoints = ArrayList()
                        kmlKind = "route"
                    }
                    "Track" -> {
                        whens = ArrayList()
                        coords = ArrayList()
                    }
                    "name", "coordinates", "when", "coord" -> collecting = true
                }
            }
        }

        override fun characters(ch: CharArray, start: Int, length: Int) {
            if (collecting) text.append(ch, start, length)
        }

        override fun endElement(uri: String?, localName: String?, qName: String?) {
            val name = localName?.ifEmpty { null } ?: qName?.substringAfter(':') ?: ""
            val value = text.toString().trim()
            if (format == "gpx") gpxEnd(name, value, uri) else kmlEnd(name, value)
            if (path.isNotEmpty()) path.removeAt(path.size - 1)
            text.setLength(0)
            collecting = false
        }

        private fun gpxEnd(name: String, value: String, uri: String?) {
            when (name) {
                "name" -> when (parent()) {
                    "trk", "rte" -> pieceName = value.ifEmpty { null }
                    "metadata" -> docName = value.ifEmpty { null }
                    "gpx" -> if (docName == null) docName = value.ifEmpty { null } // GPX 1.0
                }
                "ele" -> if (inPoint) pointEle = value.toDoubleOrNull()?.takeIf { it.isFinite() }
                "time" -> if (inPoint) pointTime = parseTime(value)
                "acc" -> if (inPoint && uri == SB_NS) pointAcc = value.toDoubleOrNull()?.takeIf { it.isFinite() && it >= 0 }
                "trkpt", "rtept" -> {
                    inPoint = false
                    if (lat.isFinite() && lon.isFinite() && lat in -90.0..90.0 && lon in -180.0..180.0) {
                        points.add(Point(lat, lon, pointEle, pointTime, pointAcc))
                    }
                }
                "trk", "rte" -> pieces.add(Piece(pieceName, pieceKind, points))
            }
        }

        private fun kmlEnd(name: String, value: String) {
            when (name) {
                "name" -> when (parent()) {
                    "Placemark" -> placemarkName = value.ifEmpty { null }
                    "Document", "Folder" -> if (docName == null) docName = value.ifEmpty { null }
                }
                "coordinates" -> if (path.contains("LineString")) {
                    for (tuple in value.split(Regex("\\s+"))) {
                        val parts = tuple.split(',')
                        if (parts.size < 2) continue
                        val lo = parts[0].toDoubleOrNull() ?: continue
                        val la = parts[1].toDoubleOrNull() ?: continue
                        if (la !in -90.0..90.0 || lo !in -180.0..180.0) continue
                        kmlPoints.add(Point(la, lo, parts.getOrNull(2)?.toDoubleOrNull()?.takeIf { it.isFinite() }, null))
                    }
                }
                "when" -> whens.add(parseTime(value))
                "coord" -> {
                    val parts = value.split(Regex("\\s+"))
                    val lo = parts.getOrNull(0)?.toDoubleOrNull()
                    val la = parts.getOrNull(1)?.toDoubleOrNull()
                    if (lo != null && la != null && la in -90.0..90.0 && lo in -180.0..180.0) {
                        coords.add(Point(la, lo, parts.getOrNull(2)?.toDoubleOrNull()?.takeIf { it.isFinite() }, null))
                    } else coords.add(Point(Double.NaN, Double.NaN))
                }
                "Track" -> {
                    // gx:Track pairs the n-th when with the n-th coord.
                    kmlKind = "track"
                    for (i in coords.indices) {
                        val c = coords[i]
                        if (c.lat.isNaN()) continue
                        kmlPoints.add(c.copy(t = whens.getOrNull(i)))
                    }
                }
                "Placemark" -> pieces.add(Piece(placemarkName, kmlKind, kmlPoints))
            }
        }
    }

    // ---- the recorder's own lines ------------------------------------------------------------

    private fun num(value: Double?, places: Int): String =
        if (value == null || !value.isFinite()) "null" else String.format(Locale.ROOT, "%.${places}f", value)

    /**
     * One fix line in the recorder's format, for an imported point: no speed or pressure, and
     * accuracy only when the file carried the app's extension.
     */
    fun fixLine(p: Point): String = buildString {
        append("{\"t\":").append(p.t ?: 0L)
        append(",\"lat\":").append(num(p.lat, 7))
        append(",\"lon\":").append(num(p.lon, 7))
        append(",\"alt\":").append(num(p.ele, 1))
        append(",\"acc\":").append(num(p.acc, 1))
        append(",\"spd\":null,\"brg\":null,\"hPa\":null}")
    }

    /**
     * The recorder's own line for a fix (RecorderService writes exactly this). `wall`, the wall
     * time of a debug replay's write, is added only for replayed fixes.
     */
    fun recorderLine(f: Fix, wall: Long? = null): String = buildString {
        append("{\"t\":").append(f.t)
        append(",\"lat\":").append(num(f.lat, 7))
        append(",\"lon\":").append(num(f.lon, 7))
        append(",\"alt\":").append(num(f.alt, 1))
        append(",\"acc\":").append(num(f.acc, 1))
        append(",\"spd\":").append(num(f.spd, 2))
        append(",\"brg\":").append(num(f.brg, 1))
        append(",\"hPa\":").append(num(f.hPa, 2))
        if (wall != null) append(",\"w\":").append(wall)
        append('}')
    }

    /**
     * Every field of a recorder line, for the stats and the debug replay. `w` is only on a
     * replayed line: the wall time it was written, while its `t` runs at the replay's speed.
     */
    data class Fix(
        val t: Long,
        val lat: Double,
        val lon: Double,
        val alt: Double? = null,
        val acc: Double? = null,
        val spd: Double? = null,
        val brg: Double? = null,
        val hPa: Double? = null,
        val w: Long? = null,
    )

    private val FIELD = Regex(""""(t|lat|lon|alt|acc)"\s*:\s*(-?[0-9.eE+-]+|null)""")
    private val FIELD_ALL = Regex(""""(t|lat|lon|alt|acc|spd|brg|hPa|w)"\s*:\s*(-?[0-9.eE+-]+|null)""")

    /** Reads one recorder line with every field; null for a line without t, lat and lon. */
    fun parseFix(line: String): Fix? {
        var t: Long? = null
        var w: Long? = null
        val v = HashMap<String, Double>()
        for (m in FIELD_ALL.findAll(line)) {
            val s = m.groupValues[2]
            if (s == "null") continue
            when (m.groupValues[1]) {
                "t" -> t = s.toLongOrNull() ?: s.toDoubleOrNull()?.toLong()
                "w" -> w = s.toLongOrNull() ?: s.toDoubleOrNull()?.toLong()
                else -> s.toDoubleOrNull()?.takeIf { it.isFinite() }?.let { v[m.groupValues[1]] = it }
            }
        }
        val lat = v["lat"] ?: return null
        val lon = v["lon"] ?: return null
        return Fix(t ?: return null, lat, lon, v["alt"], v["acc"], v["spd"], v["brg"], v["hPa"], w)
    }

    /** Reads one recorder line back to a point; null for a line without t, lat and lon. */
    fun parseFixLine(line: String): Point? {
        var t: Long? = null
        var lat: Double? = null
        var lon: Double? = null
        var alt: Double? = null
        var acc: Double? = null
        for (m in FIELD.findAll(line)) {
            val v = m.groupValues[2]
            if (v == "null") continue
            when (m.groupValues[1]) {
                "t" -> t = v.toLongOrNull() ?: v.toDoubleOrNull()?.toLong()
                "lat" -> lat = v.toDoubleOrNull()
                "lon" -> lon = v.toDoubleOrNull()
                "alt" -> alt = v.toDoubleOrNull()
                "acc" -> acc = v.toDoubleOrNull()
            }
        }
        if (t == null || lat == null || lon == null) return null
        return Point(lat, lon, alt, t, acc)
    }

    /** Points of a recorder track file, kept within [from, to] when given (a trim). */
    fun readFixes(lines: Sequence<String>, from: Long? = null, to: Long? = null): List<Point> =
        lines.mapNotNull { if (it.isBlank()) null else parseFixLine(it) }
            .filter { (from == null || it.t!! >= from) && (to == null || it.t!! <= to) }
            .toList()

    /** Metres between two points on the mean Earth radius, as track-report.mjs. */
    fun haversine(a: Point, b: Point): Double {
        val r = 6371008.8
        val rad = Math.PI / 180
        val dLat = (b.lat - a.lat) * rad
        val dLon = (b.lon - a.lon) * rad
        val h = Math.sin(dLat / 2).let { it * it } + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2).let { it * it }
        return 2 * r * Math.asin(Math.min(1.0, Math.sqrt(h)))
    }

    fun lengthM(points: List<Point>): Double = points.zipWithNext().sumOf { (a, b) -> haversine(a, b) }

    /**
     * The only rule under which a track file is ever removed: it is in the trash with a deletion
     * time (written after its move into the trash succeeded), that time is not in the future, and
     * it is more than `days` days old. No deletion time, no purge.
     */
    fun purgeable(deletedAt: Long?, now: Long, days: Int = 30): Boolean =
        deletedAt != null && deletedAt > 0 && deletedAt <= now && now - deletedAt > days * 86_400_000L
}
