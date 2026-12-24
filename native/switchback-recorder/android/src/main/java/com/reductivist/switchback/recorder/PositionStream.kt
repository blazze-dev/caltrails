package com.reductivist.switchback.recorder

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.core.location.LocationListenerCompat
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import org.json.JSONObject

/** Which of two fixes to show, when fused location and raw GPS both answer. */
object PositionPick {
    /** After this long the held fix is no longer fresh, and any newer one replaces it. */
    const val FRESH_MS = 3_000L

    fun take(heldAtMs: Long?, heldAccM: Float?, heldSource: String?, atMs: Long, accM: Float?, source: String): Boolean {
        if (heldAtMs == null) return true
        if (atMs < heldAtMs) return false
        if (source == heldSource || atMs - heldAtMs > FRESH_MS) return true
        if (accM == null) return false
        return heldAccM == null || accM <= heldAccM
    }
}

/**
 * The page's position outside a recording (app/src/shared/position.ts). On the screen only: it
 * stops when the activity pauses, and asks for nothing while [RecorderService] records, when
 * the page uses the recorder's fixes. Fused location first; when it has been silent for a few
 * seconds, raw GPS is listened to as well. It never prompts. Main thread only inside; the
 * public calls post to it. Logs time to first fix, never a coordinate.
 */
class PositionStream(private val context: Context, private val emit: (JSONObject) -> Unit) {

    private companion object {
        const val INTERVAL_MS = 1_000L
        const val SILENT_MS = 5_000L
        /** A fix older than this does not count as the first fix, and a start this old is cold. */
        const val LIVE_MS = 10_000L
        const val WARM_MS = 120_000L
    }

    private class Held(val at: Long, val acc: Float?, val source: String)

    private val main = Handler(Looper.getMainLooper())
    private val fused by lazy { LocationServices.getFusedLocationProviderClient(context) }
    private val manager by lazy { context.getSystemService(LocationManager::class.java) }

    private var wanted = false
    private var paused = false
    private var fusedOn = false
    private var rawOn = false
    private var held: Held? = null
    private var lastFusedMs = 0L
    private var lastFusedAcc: Float? = null
    private var lastRawAcc: Float? = null
    /** When the current requests began, until their first fix is logged; then null. */
    private var timingFrom: Long? = null
    private var warm = false

    private val fusedCallback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            val location = result.lastLocation ?: return
            if (!fusedOn) return
            if (ageMs(location) < LIVE_MS) {
                lastFusedMs = SystemClock.elapsedRealtime()
                lastFusedAcc = accuracy(location)
            }
            offer(location, "fused")
        }
    }

    private val rawListener = LocationListenerCompat { location ->
        if (!rawOn) return@LocationListenerCompat
        lastRawAcc = accuracy(location)
        offer(location, "gps")
    }

    private val tick = object : Runnable {
        override fun run() {
            sync()
            if (wanted && !paused) main.postDelayed(this, INTERVAL_MS)
        }
    }

    /** [done] gets the last known position, or null. */
    fun start(done: (JSONObject?) -> Unit) {
        main.post {
            wanted = true
            run()
            lastKnown(done)
        }
    }

    fun stop() {
        main.post {
            wanted = false
            run()
        }
    }

    fun pause() {
        main.post {
            paused = true
            run()
        }
    }

    fun resume() {
        main.post {
            paused = false
            run()
        }
    }

    private fun run() {
        main.removeCallbacks(tick)
        tick.run()
    }

    private fun granted(permission: String) = ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED

    @SuppressLint("MissingPermission")
    private fun sync() {
        val fine = granted(Manifest.permission.ACCESS_FINE_LOCATION)
        val allowed = fine || granted(Manifest.permission.ACCESS_COARSE_LOCATION)
        if (!wanted || paused || !allowed || RecorderService.snapshot != null) return quiet()
        val now = SystemClock.elapsedRealtime()
        if (!fusedOn) {
            fusedOn = true
            lastFusedMs = now
            timingFrom = now
            warm = held?.let { System.currentTimeMillis() - it.at < WARM_MS } ?: false
            val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, INTERVAL_MS).build()
            fused.requestLocationUpdates(request, fusedCallback, Looper.getMainLooper())
                .addOnFailureListener { e -> Log.e(RecorderService.TAG, "position updates refused", e) }
        }
        val silent = now - lastFusedMs > SILENT_MS
        if (silent && !rawOn && fine && manager?.allProviders?.contains(LocationManager.GPS_PROVIDER) == true) {
            rawOn = true
            lastRawAcc = null
            manager?.requestLocationUpdates(LocationManager.GPS_PROVIDER, INTERVAL_MS, 0f, rawListener, Looper.getMainLooper())
        } else if (rawOn && !silent && (lastFusedAcc ?: Float.MAX_VALUE) <= (lastRawAcc ?: Float.MAX_VALUE)) {
            stopRaw()
        }
    }

    private fun stopRaw() {
        if (!rawOn) return
        rawOn = false
        manager?.removeUpdates(rawListener)
    }

    private fun quiet() {
        stopRaw()
        if (!fusedOn) return
        fusedOn = false
        timingFrom = null
        fused.removeLocationUpdates(fusedCallback)
    }

    private fun offer(location: Location, source: String) {
        val age = ageMs(location)
        val at = System.currentTimeMillis() - age
        if (!PositionPick.take(held?.at, held?.acc, held?.source, at, accuracy(location), source)) return
        held = Held(at, accuracy(location), source)
        val from = timingFrom
        if (from != null && age < LIVE_MS) {
            timingFrom = null
            val line = JSONObject()
                .put("ms", SystemClock.elapsedRealtime() - from)
                .put("start", if (warm) "warm" else "cold")
                .put("source", source)
                .put("accuracyM", accuracy(location)?.toDouble() ?: JSONObject.NULL)
            Log.i(RecorderService.TAG, "SB_TTFF $line")
        }
        emit(json(location, at, source))
    }

    @SuppressLint("MissingPermission")
    private fun lastKnown(done: (JSONObject?) -> Unit) {
        val recording = RecorderService.snapshot
        if (recording != null) {
            val f = recording.lastFix ?: return done(null)
            return done(
                JSONObject()
                    .put("lon", f.lon).put("lat", f.lat)
                    .put("accuracyM", f.acc ?: JSONObject.NULL).put("headingDeg", f.brg ?: JSONObject.NULL)
                    .put("speedMs", f.spd ?: JSONObject.NULL).put("altM", f.alt ?: JSONObject.NULL)
                    .put("at", f.t).put("source", "recorder"),
            )
        }
        val fine = granted(Manifest.permission.ACCESS_FINE_LOCATION)
        if (!fine && !granted(Manifest.permission.ACCESS_COARSE_LOCATION)) return done(null)
        val finish = { fromFused: Location? ->
            val gps = if (fine) manager?.getLastKnownLocation(LocationManager.GPS_PROVIDER) else null
            val best = listOfNotNull(fromFused, gps).minByOrNull { ageMs(it) }
            if (best != null && ageMs(best) < WARM_MS) warm = true
            done(best?.let { json(it, System.currentTimeMillis() - ageMs(it), "last-known") })
        }
        fused.lastLocation.addOnCompleteListener { task -> finish(if (task.isSuccessful) task.result else null) }
    }

    private fun ageMs(location: Location) = ((SystemClock.elapsedRealtimeNanos() - location.elapsedRealtimeNanos) / 1_000_000L).coerceAtLeast(0L)

    private fun accuracy(location: Location): Float? = if (location.hasAccuracy()) location.accuracy else null

    private fun json(l: Location, at: Long, source: String): JSONObject =
        JSONObject()
            .put("lon", l.longitude).put("lat", l.latitude)
            .put("accuracyM", accuracy(l)?.toDouble() ?: JSONObject.NULL)
            .put("headingDeg", if (l.hasBearing()) l.bearing.toDouble() else JSONObject.NULL)
            .put("speedMs", if (l.hasSpeed()) l.speed.toDouble() else JSONObject.NULL)
            .put("altM", if (l.hasAltitude()) l.altitude else JSONObject.NULL)
            .put("at", at).put("source", source)
}
