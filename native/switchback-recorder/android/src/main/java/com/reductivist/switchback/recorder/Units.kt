package com.reductivist.switchback.recorder

import java.math.BigDecimal
import java.math.RoundingMode

/**
 * The lock screen's numbers, formatted exactly as app/src/shared/units.ts formats them on the
 * page (distanceParts with `small`, elevationParts, formatDuration), so the notification and the
 * live screen read the same. Voice cues use [spoken], which says the same numbers in words a
 * text-to-speech engine reads well. TrackStatsTest compares every string with the TypeScript.
 */
object Units {
    const val M_PER_MI = 1609.344
    const val M_PER_FT = 0.3048
    const val NBSP = " "

    data class Parts(val value: String, val unit: String) {
        override fun toString() = if (unit.isEmpty()) value else "$value$NBSP$unit"
    }

    fun imperial(units: String?) = units != "metric"

    /**
     * en-US grouping ("1,234") with exactly `digits` decimals. Intl.NumberFormat rounds the
     * exact binary value of the number, ties away from zero; BigDecimal(Double) is that exact value.
     */
    fun formatNumber(n: Double, digits: Int = 0): String {
        val rounded = BigDecimal(n).setScale(digits, RoundingMode.HALF_UP)
        val negative = rounded.signum() < 0
        val plain = rounded.abs().toPlainString()
        val intPart = plain.substringBefore('.')
        val frac = if (digits > 0) plain.substringAfter('.', "") else ""
        val grouped = StringBuilder()
        for ((i, c) in intPart.withIndex()) {
            if (i > 0 && (intPart.length - i) % 3 == 0) grouped.append(',')
            grouped.append(c)
        }
        val out = (if (negative) "-" else "") + grouped + (if (digits > 0) ".$frac" else "")
        return out
    }

    /** JavaScript's Math.round: halves go up (toward positive infinity). */
    private fun jsRound(x: Double): Double = Math.floor(x + 0.5)

    /** Decimals for a long distance: 2 under 1, 1 under 100, none from 100 up. */
    private fun longDigits(n: Double): Int {
        val a = Math.abs(n)
        if (jsRound(a * 100) / 100 < 1) return 2
        if (jsRound(a * 10) / 10 < 100) return 1
        return 0
    }

    fun distanceParts(m: Double, units: String?, small: Boolean = false): Parts {
        val imp = imperial(units)
        if (!m.isFinite()) return Parts("0", if (imp) "mi" else "km")
        if (imp) {
            val mi = m / M_PER_MI
            if (small && Math.abs(mi) < 0.1) return Parts(formatNumber(jsRound(m / M_PER_FT / 10) * 10), "ft")
            return Parts(formatNumber(mi, longDigits(mi)), "mi")
        }
        val km = m / 1000
        if (small && Math.abs(m) < 100) return Parts(formatNumber(jsRound(m / 5) * 5), "m")
        return Parts(formatNumber(km, longDigits(km)), "km")
    }

    fun elevationParts(m: Double, units: String?): Parts {
        val imp = imperial(units)
        if (!m.isFinite()) return Parts("0", if (imp) "ft" else "m")
        return if (imp) Parts(formatNumber(jsRound(m / M_PER_FT)), "ft") else Parts(formatNumber(jsRound(m)), "m")
    }

    /** "short" reads "2 h 30 min" or "45 min"; "clock" reads "1:56:24" or "12:05". */
    fun formatDuration(seconds: Double, clock: Boolean = false): String {
        val s = if (seconds.isFinite()) Math.max(0.0, seconds) else 0.0
        if (clock) {
            val whole = Math.floor(s).toLong()
            val h = whole / 3600
            val m = (whole % 3600) / 60
            val sec = whole % 60
            val mm = if (h > 0) m.toString().padStart(2, '0') else m.toString()
            return (if (h > 0) "$h:" else "") + mm + ":" + sec.toString().padStart(2, '0')
        }
        val minutes = jsRound(s / 60).toLong()
        val h = minutes / 60
        val m = minutes % 60
        if (h == 0L) return "$m${NBSP}min"
        return if (m > 0) "$h${NBSP}h $m${NBSP}min" else "$h${NBSP}h"
    }

    fun splitLengthM(units: String?) = if (imperial(units)) M_PER_MI else 1000.0

    // ---- words for the voice ------------------------------------------------------------------

    private fun plural(n: String, one: String, many: String) = if (n == "1") "$n $one" else "$n $many"

    /** A distance as spoken: "400 feet", "120 metres", "0.3 miles", "2 miles", "1 kilometre". */
    fun spokenDistance(m: Double, units: String?): String {
        val imp = imperial(units)
        if (imp) {
            val mi = m / M_PER_MI
            if (mi < 0.1) return plural(formatNumber(jsRound(m / M_PER_FT / 50) * 50), "foot", "feet").replace(",", "")
            val v = formatNumber(mi, if (mi < 10) 1 else 0).removeSuffix(".0").replace(",", "")
            return plural(v, "mile", "miles")
        }
        if (m < 1000) return plural(formatNumber(jsRound(m / 10) * 10), "metre", "metres").replace(",", "")
        val v = formatNumber(m / 1000, if (m < 10_000) 1 else 0).removeSuffix(".0").replace(",", "")
        return plural(v, "kilometre", "kilometres")
    }

    /** A height or climb as spoken: "820 feet", "250 metres". */
    fun spokenElevation(m: Double, units: String?): String {
        val p = elevationParts(m, units)
        val v = p.value.replace(",", "")
        return if (p.unit == "ft") plural(v, "foot", "feet") else plural(v, "metre", "metres")
    }

    /** A time as spoken: "48 minutes", "1 hour 4 minutes", "2 hours". */
    fun spokenDuration(seconds: Double): String {
        val minutes = jsRound(Math.max(0.0, seconds) / 60).toLong()
        val h = minutes / 60
        val m = minutes % 60
        val hs = if (h > 0) plural(h.toString(), "hour", "hours") else ""
        val ms = if (m > 0 || h == 0L) plural(m.toString(), "minute", "minutes") else ""
        return listOf(hs, ms).filter { it.isNotEmpty() }.joinToString(" ")
    }
}
