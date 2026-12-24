package com.reductivist.switchback.recorder

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Location
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.Locale
import java.util.concurrent.ConcurrentLinkedQueue
import kotlin.math.abs
import org.json.JSONObject

/** Where a good fix sits against the route (app/src/recorder.ts NavFix). */
data class NavFix(val progressM: Double?, val offM: Double?, val offRoute: Boolean, val next: Int?)

/** One fix as written to the track, plus the running totals after writing it. */
data class Fix(
    val hikeId: String,
    val t: Long,
    val lat: Double,
    val lon: Double,
    val alt: Double?,
    val acc: Double?,
    val spd: Double?,
    val brg: Double?,
    val hPa: Double?,
    val fixes: Int,
    /** File size before this line: the page's offset must equal it for the line to follow on. */
    val start: Long,
    val bytes: Long,
    /** Null without a route. */
    val nav: NavFix? = null,
)

/** The running recording as seen from outside the service. */
data class Snapshot(
    val hikeId: String,
    val startedAt: Long,
    val fixes: Int,
    val bytes: Long,
    val lastFix: Fix?,
    val writeErrors: Int,
)

/**
 * What the plugin hands the service with a start: Phase 3's options and, in debug, a replay.
 * Keyed by the hike it was made for: the service takes it only for that hike.
 */
class StartOptions(
    val hikeId: String,
    val activity: String? = null,
    val route: NavRoute? = null,
    val voice: Boolean? = null,
    val units: String? = null,
    val replay: ReplayRun? = null,
)

/** A debug replay to run in place of the GPS. `t0` is the written time of the plan's first fix. */
class ReplayRun(val plan: Replay.Plan, val speed: Double, val source: String?, val t0: Long, val routeFromSource: Boolean)

/**
 * Records a hike. A foreground service of type location asks fused location for a fix every
 * 2 s at high accuracy, reads the pressure sensor when the phone has one, and appends one JSON
 * line per fix to `tracks/<hikeId>.jsonl`, synced to disk after every line. The service owns the
 * file, so the track keeps growing with the screen off, the web view suspended or the activity
 * gone. A `tracks/<hikeId>.meta.json` beside it holds start and stop times and battery levels.
 *
 * Phase 3: every written fix also goes through the Kotlin port of the page's stats (with the
 * pack's terrain) and, while a route is set, the [Navigator]. Cues are spoken and the off-route
 * alert vibrates from here, so both work with the screen off; the lock-screen notification shows
 * distance, climb and the route's state. Sidecar files (app/src/recorder.ts): route.json,
 * marks.jsonl, events.jsonl. In debug builds a replay can stand in for the GPS.
 */
class RecorderService : Service() {

    companion object {
        const val TAG = "SwitchbackRecorder"
        const val ACTION_START = "com.reductivist.switchback.recorder.START"
        const val ACTION_STOP = "com.reductivist.switchback.recorder.STOP"
        const val EXTRA_HIKE = "hikeId"
        const val INTERVAL_MS = 2_000L
        const val PREF_ACTIVE = "activeHike"
        const val PREF_LAST = "lastHike"
        val ACTIVITIES = listOf("hike", "walk", "run", "bike", "ride")
        private const val PREFS = "switchback_recorder"
        private const val CHANNEL = "switchback_recording"
        private const val NOTIFICATION_ID = 2207
        /** A pressure reading further than this from the fix is not written beside it. */
        private const val PRESSURE_MAX_AGE_NS = 10_000_000_000L
        /** The battery level goes into the meta file every 150 fixes, about every 5 minutes. */
        private const val META_EVERY = 150
        /** The lock-screen numbers change at most this often, unless the route's state changes. */
        private const val NOTIFY_EVERY_MS = 5_000L
        private val REPLAY_TOKEN = Any()

        /** Null when nothing is recording. Read by the plugin from any thread. */
        @Volatile
        var snapshot: Snapshot? = null
            private set

        /** Set by the plugin while it exists. Called on the recorder thread after each write. */
        @Volatile
        var listener: ((Fix) -> Unit)? = null

        /** Set by the plugin: a "nav" event (NavEvent fields plus `state`) for the page. */
        @Volatile
        var navListener: ((JSONObject) -> Unit)? = null

        /** Set by the plugin from the activity's start and stop; written into every event. */
        @Volatile
        var pageOnScreen = false

        /** True from the plugin's start call until the service has begun or given up. */
        @Volatile
        var starting = false

        /**
         * Claims the one start allowed at a time: false while a hike records or a start (or a
         * debug replay) is in flight. The claim ends when the service has begun or given up.
         */
        @Synchronized
        fun claimStart(): Boolean {
            if (snapshot != null || starting) return false
            starting = true
            return true
        }

        /** Handed over by the plugin just before it starts the service. */
        @Volatile
        var pendingStart: StartOptions? = null

        /** The NavState (app/src/recorder.ts) as JSON text, republished after every change. */
        @Volatile
        var navJson: String? = null
            private set

        @Volatile
        private var instance: RecorderService? = null

        /** Callers of [requestStop] waiting for the final totals. */
        private val stopWaiters = ConcurrentLinkedQueue<(Snapshot?) -> Unit>()

        fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

        /** The stored "Spoken updates" choice. One stored before voice was off by default is dropped, once. */
        fun storedVoice(context: Context): Boolean? {
            val p = prefs(context)
            if (!p.getBoolean("voiceOffReset", false)) p.edit().remove("navVoice").putBoolean("voiceOffReset", true).apply()
            return if (p.contains("navVoice")) p.getBoolean("navVoice", false) else null
        }

        /** App-specific external storage, so `adb pull` can read a track on any build. */
        fun tracksDir(context: Context): File {
            val dir = context.getExternalFilesDir("tracks") ?: File(context.filesDir, "tracks")
            if (!dir.isDirectory) dir.mkdirs()
            return dir
        }

        fun trackFile(context: Context, hikeId: String) = File(tracksDir(context), "$hikeId.jsonl")

        fun metaFile(context: Context, hikeId: String) = File(tracksDir(context), "$hikeId.meta.json")

        fun routeFile(context: Context, hikeId: String) = File(tracksDir(context), "$hikeId.route.json")

        fun marksFile(context: Context, hikeId: String) = File(tracksDir(context), "$hikeId.marks.jsonl")

        fun eventsFile(context: Context, hikeId: String) = File(tracksDir(context), "$hikeId.events.jsonl")

        fun photosDir(context: Context, hikeId: String) = File(File(tracksDir(context), "photos"), hikeId)

        fun startIntent(context: Context, hikeId: String): Intent =
            Intent(context, RecorderService::class.java).setAction(ACTION_START).putExtra(EXTRA_HIKE, hikeId)

        /**
         * Runs `block` on the recorder thread of the running service. False when no recording
         * service exists, so the caller can answer NOT_RECORDING.
         */
        fun post(block: (RecorderService) -> Unit): Boolean {
            val svc = instance ?: return false
            if (svc.hikeId == null && snapshot == null && !starting) return false
            return svc.handler.post { block(svc) }
        }

        /** The state while nothing records. */
        fun idleNavJson(context: Context): JSONObject {
            val p = prefs(context)
            return JSONObject()
                .put("recording", false).put("hikeId", JSONObject.NULL).put("route", JSONObject.NULL)
                .put("progressM", JSONObject.NULL).put("offM", JSONObject.NULL).put("offRoute", false).put("next", JSONObject.NULL)
                .put("stats", JSONObject.NULL)
                .put("activity", p.getString("navActivity", "hike")).put("voice", storedVoice(context) ?: false)
                .put("units", p.getString("navUnits", "imperial"))
        }

        /**
         * Ends the recording. Goes through an intent so Android delivers it after any start still
         * in flight; [done] gets the final totals (null if nothing was recording) once the file
         * is closed. Throws if the service cannot be reached.
         */
        fun requestStop(context: Context, done: (Snapshot?) -> Unit) {
            stopWaiters.add(done)
            try {
                context.startService(Intent(context, RecorderService::class.java).setAction(ACTION_STOP))
            } catch (e: Exception) {
                stopWaiters.remove(done)
                throw e
            }
        }

        private fun answerStopWaiters(last: Snapshot?) {
            var waiter = stopWaiters.poll()
            while (waiter != null) {
                waiter(last)
                waiter = stopWaiters.poll()
            }
        }

        fun activityLabel(a: String) = a.replaceFirstChar { it.uppercase(Locale.ROOT) }
    }

    private lateinit var thread: HandlerThread
    lateinit var handler: Handler
        private set
    private lateinit var fused: FusedLocationProviderClient
    private var sensors: SensorManager? = null
    private var pressureSensor: Sensor? = null

    // Touched only on the recorder thread.
    private var out: FileOutputStream? = null
    @Volatile
    var hikeId: String? = null
        private set
    private var startedAt = 0L
    private var fixes = 0
    private var bytes = 0L
    private var writeErrors = 0
    /** The last fix did not reach the track file; cleared by the next one that does. */
    private var writeFailing = false
    private var lastFix: Fix? = null
    private var lastGood: Fix? = null
    /** Wall time the last fix was written, for [trackNow]. */
    private var lastFixWall: Long? = null
    private var meta = JSONObject()
    private var hPa = Float.NaN
    private var hPaAtNs = 0L

    // Phase 3, also only on the recorder thread.
    private var stats = TrackStats()
    private var navigator: Navigator? = null
    private var splits = SplitCues("imperial")
    private var activity = "hike"
    private var voiceOn = false
    private var units = "imperial"
    private var voice: Voice? = null
    private var terrain: TerrainSampler? = null
    private var terrainArchive: Pmtiles? = null
    private var terrainTried = false
    private var replay: ReplayRun? = null
    private var lastNotifyAt = 0L
    private var lastNotifyKey = ""

    private val locationCallback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            for (location in result.locations) write(location)
        }
    }

    private val pressureListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) {
            hPa = event.values[0]
            hPaAtNs = event.timestamp
        }

        override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) {}
    }

    override fun onCreate() {
        super.onCreate()
        thread = HandlerThread("switchback-recorder").also { it.start() }
        handler = Handler(thread.looper)
        fused = LocationServices.getFusedLocationProviderClient(this)
        sensors = getSystemService(SensorManager::class.java)
        pressureSensor = sensors?.getDefaultSensor(Sensor.TYPE_PRESSURE)
        instance = this
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            // Queued behind any begin() a start intent already posted, so a stop never overtakes it.
            handler.post {
                val last = snapshot
                finish()
                stopNow(startId)
                answerStopWaiters(last)
            }
            return START_NOT_STICKY
        }
        // A null intent is a restart by the system after it killed the process: carry on with
        // the hike that was recording, appending to the same file.
        val requested = intent?.getStringExtra(EXTRA_HIKE)
        val id = requested ?: prefs(this).getString(PREF_ACTIVE, null)
        if (id == null) {
            starting = false
            pendingStart = null
            stopSelf()
            return START_NOT_STICKY
        }
        if (!goForeground()) {
            // Android 14 and later refuse a location service started from the background. The
            // hike stays marked active, so opening the app starts it again (RecorderPlugin).
            starting = false
            pendingStart = null
            stopSelf()
            return START_NOT_STICKY
        }
        // Options are taken only by the hike they were made for, so a resume of the owner's
        // hike can never pick up a replay's options left behind by a refused start.
        val options = pendingStart?.takeIf { it.hikeId == id && requested != null }
        pendingStart = null
        handler.post { begin(id, options) }
        return START_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        Log.i(TAG, "task removed, still recording")
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        // Destroyed without a stop: release the GPS and the file, keep the hike marked active.
        handler.post {
            val last = snapshot
            release()
            voice?.shutdown()
            voice = null
            try {
                terrainArchive?.close()
            } catch (_: IOException) {
            }
            answerStopWaiters(last)
        }
        thread.quitSafely()
        if (instance === this) instance = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun goForeground(): Boolean =
        try {
            val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(), type)
            true
        } catch (e: Exception) {
            Log.e(TAG, "foreground start refused", e)
            false
        }

    private fun begin(id: String, options: StartOptions?) {
        try {
            open(id, options)
        } catch (e: Exception) {
            // Nothing thrown on the recorder thread may take the process, and the track, down.
            Log.e(TAG, "start of $id failed", e)
        } finally {
            starting = false
        }
    }

    @SuppressLint("MissingPermission")
    private fun open(id: String, options: StartOptions?) {
        if (hikeId == id) return
        if (hikeId != null) finish()
        val fine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarse = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (!fine && !coarse) {
            Log.e(TAG, "no location permission")
            stopNow()
            return
        }
        val p = prefs(this)
        val existing = readMeta(metaFile(this, id))
        // Resume is decided by state, not by what started the service: the active hike with a
        // started meta file carries on with its own route, activity, voice and units, whether
        // the system restarted the service or opening the app did (RecorderPlugin).
        val resuming = existing?.has("startedAt") == true && p.getString(PREF_ACTIVE, null) == id
        val run = options?.replay?.takeIf { BuildConfig.DEBUG }
        if (resuming && run == null && existing.has("replay")) {
            // A debug replay brought back without its replay: real GPS must never go into a
            // test track, so the hike ends here.
            existing.put("stoppedAt", System.currentTimeMillis()).put("replayEnded", "restarted without its replay; finished, nothing recorded")
            writeAtomic(metaFile(this, id), existing.toString(2))
            p.edit().remove(PREF_ACTIVE).apply()
            Log.i(TAG, "replay $id restarted without its replay: finished")
            stopNow()
            return
        }
        val file = trackFile(this, id)
        try {
            // A line torn by a dead battery or a kill would glue itself to the first new fix.
            if (resuming) {
                val cut = AtomicFile.trimToLastNewline(file)
                if (cut > 0) Log.w(TAG, "cut $cut bytes of a torn last line from $id")
            }
            out = FileOutputStream(file, true)
        } catch (e: IOException) {
            Log.e(TAG, "track file did not open", e)
            stopNow()
            return
        }
        hikeId = id
        bytes = file.length()
        fixes = if (bytes > 0) countLines(file) else 0
        lastFix = null
        lastGood = null
        lastFixWall = null
        meta = existing ?: JSONObject()
        writeErrors = meta.optInt("writeErrors")
        writeFailing = false
        replay = run
        if (!meta.has("startedAt")) {
            meta.put("hikeId", id)
                .put("startedAt", System.currentTimeMillis())
                .put("intervalMs", INTERVAL_MS)
                .put("batteryStart", battery())
                .put("pluggedStart", plugged())
                .put("barometer", pressureSensor?.name ?: JSONObject.NULL)
                .put("device", "${Build.MANUFACTURER} ${Build.MODEL}")
                .put("sdk", Build.VERSION.SDK_INT)
                .put("restarts", 0)
        } else {
            meta.put("restarts", meta.optInt("restarts") + 1)
            meta.remove("stoppedAt")
        }
        startedAt = meta.getLong("startedAt")
        if (run != null) {
            // Written before the hike is marked active: a death after that mark finds a replay
            // and finishes it (above) instead of recording real GPS into the test track.
            meta.put("replay", JSONObject().put("source", run.source ?: JSONObject.NULL).put("speed", run.speed).put("t0", run.t0).put("wrongTurn", run.plan.wrongTurn?.let {
                JSONObject().put("atM", it.atM).put("outM", it.outM).put("lat", it.lat).put("lon", it.lon).put("t", run.t0 + it.relT).put("fixes", it.fixes).put("speedMps", it.speedMps)
            } ?: JSONObject.NULL))
        }
        writeMeta()
        // A replay is a test: it never becomes the owner's last hike (PREF_LAST stays theirs).
        if (run != null) p.edit().putString(PREF_ACTIVE, id).apply()
        else p.edit().putString(PREF_ACTIVE, id).putString(PREF_LAST, id).apply()
        stats = TrackStats(TrackStats.Options(startedAt = startedAt))
        navigator = null
        publish()

        // Fixes first: the GPS (or the replay) is asked for before any live-hike work, and its
        // fixes queue on this thread behind the rebuild below.
        if (run != null) {
            startReplay(run)
        } else {
            pressureSensor?.let { sensors?.registerListener(pressureListener, it, 1_000_000, handler) }
            val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, INTERVAL_MS)
                .setMinUpdateIntervalMillis(INTERVAL_MS)
                .setMaxUpdateDelayMillis(0)
                .build()
            fused.requestLocationUpdates(request, locationCallback, thread.looper)
                .addOnFailureListener { e -> Log.e(TAG, "location updates refused", e) }
        }
        try {
            setUpLiveHike(id, file, options, run, resuming)
        } catch (e: Exception) {
            Log.e(TAG, "live hike set-up failed; the recording goes on without it", e)
        }
        Log.i(TAG, "recording $id, resuming=$resuming, fixes=$fixes, bytes=$bytes, barometer=${pressureSensor?.name}, route=${navigator?.route?.name}, replay=${run != null}")
    }

    /** Route, activity, voice and units from the start call, else from a resumed hike's files. */
    private fun setUpLiveHike(id: String, file: File, options: StartOptions?, run: ReplayRun?, resuming: Boolean) {
        val p = prefs(this)
        activity = options?.activity?.takeIf { it in ACTIVITIES } ?: meta.optString("activity").takeIf { it in ACTIVITIES } ?: "hike"
        voiceOn = VoiceRule.resolve(options?.voice, if (meta.has("voice")) meta.optBoolean("voice") else null, meta.optInt("voiceRev"), storedVoice(this))
        units = options?.units?.takeIf { it == "metric" || it == "imperial" } ?: meta.optString("units").takeIf { it == "metric" || it == "imperial" } ?: (p.getString("navUnits", null) ?: "imperial")
        var route: NavRoute? = options?.route
        var fresh = route != null
        if (run != null) {
            if (run.routeFromSource && run.plan.routeLon.size >= 2) {
                route = NavRoute("route", run.source, if (run.source != null) "Replay of ${run.source}" else "Replay route", run.plan.routeLon, run.plan.routeLat, emptyList())
                fresh = true
            }
        }
        // Fixes from this time on follow the route; a resumed route keeps the time it was set.
        var setAt = trackNow()
        if (route == null && resuming) readRoute(id)?.let { (r, at) ->
            route = r
            setAt = at
        }
        meta.put("activity", activity).put("voice", voiceOn).put("voiceRev", VoiceRule.REV).put("units", units)
        val r = route
        if (r != null) {
            meta.put("route", r.info())
            if (fresh) writeRoute(id, r, setAt)
        }
        writeMeta()
        rememberForNextStart()
        navigator = r?.let { Navigator(it).also { n -> n.units = units } }
        splits = SplitCues(units)
        openTerrain()
        if (fixes > 0) rebuild(file, setAt)
        if (voiceOn) voice().start()
        if (!resuming && r != null) event(NavEvent(trackNow(), "route-set", text = r.name), true)
        publishNav()
        notifyNow(force = true)
    }

    /**
     * Runs the lines already in the file back through the stats and, from the time the route was
     * set, the route, without a word. The navigator's window keeps it cheap.
     */
    private fun rebuild(file: File, routeFrom: Long) {
        try {
            file.useLines { lines ->
                for (line in lines) {
                    val f = TrackFormats.parseFix(line) ?: continue
                    val good = TrackStats.isGood(f.acc)
                    stats.push(TrackStats.In(f.t, f.lat, f.lon, f.alt, f.acc, f.hPa), if (good) terrain?.at(f.lat, f.lon) else null)
                    if (f.t >= routeFrom) navigator?.update(f.t, f.lat, f.lon, f.acc, quiet = true)
                    val fx = Fix(hikeId!!, f.t, f.lat, f.lon, f.alt, f.acc, f.spd, f.brg, f.hPa, 0, 0, 0)
                    lastFix = fx
                    if (good) lastGood = fx
                }
            }
        } catch (e: IOException) {
            Log.e(TAG, "could not read the track back after a restart", e)
        }
    }

    private fun openTerrain() {
        if (terrainTried) return
        terrainTried = true
        PackTerrain.open(getExternalFilesDir("packs"))?.let { (sampler, archive) ->
            terrain = sampler
            terrainArchive = archive
        }
        if (terrain == null) Log.i(TAG, "no terrain pack: climb from the barometer alone")
    }

    private fun voice(): Voice = voice ?: Voice(this) { text ->
        handler.post {
            try {
                event(NavEvent(trackNow(), "spoken", text = text), false)
            } catch (e: Exception) {
                Log.e(TAG, "spoken event not written", e)
            }
        }
    }.also { voice = it }

    // ---- writing fixes ------------------------------------------------------------------------

    private fun write(location: Location) {
        val pressure = if (!hPa.isNaN() && abs(location.elapsedRealtimeNanos - hPaAtNs) <= PRESSURE_MAX_AGE_NS) hPa.toDouble() else null
        write(
            TrackFormats.Fix(
                t = location.time,
                lat = location.latitude,
                lon = location.longitude,
                alt = if (location.hasAltitude()) location.altitude else null,
                acc = if (location.hasAccuracy()) location.accuracy.toDouble() else null,
                spd = if (location.hasSpeed()) location.speed.toDouble() else null,
                brg = if (location.hasBearing()) location.bearing.toDouble() else null,
                hPa = pressure,
            ),
            wall = null,
        )
    }

    private fun write(raw: TrackFormats.Fix, wall: Long?) {
        val id = hikeId ?: return
        val stream = out ?: return
        // The line as written, read back: the stats, the route and the page see exactly the
        // rounded values the file holds (accuracy 0.1 m, pressure 0.01 hPa), as the hike page will.
        val text = TrackFormats.recorderLine(raw, wall)
        val f = TrackFormats.parseFix(text) ?: return
        val fix = Fix(id, f.t, f.lat, f.lon, f.alt, f.acc, f.spd, f.brg, f.hPa, fixes, bytes, bytes)
        val line = (text + "\n").toByteArray(Charsets.UTF_8)
        try {
            stream.write(line)
            stream.flush()
            stream.fd.sync()
            bytes = stream.channel.size()
        } catch (e: IOException) {
            writeErrors++
            Log.e(TAG, "write failed", e)
            // Cut off any part of the line that did reach the file, so the next line starts clean.
            try {
                stream.channel.truncate(fix.start)
            } catch (t: IOException) {
                Log.e(TAG, "truncate failed", t)
            }
            bytes = fix.start
            writeFailing = true
            publish()
            notifyNow(force = false)
            return
        }
        writeFailing = false
        fixes++
        val nav = try {
            follow(fix)
        } catch (e: Exception) {
            // The fix is on disk; the live hike's numbers or cues failing must not lose the next one.
            Log.e(TAG, "live hike step failed", e)
            null
        }
        val written = fix.copy(fixes = fixes, bytes = bytes, nav = nav)
        lastFix = written
        lastFixWall = System.currentTimeMillis()
        if (TrackStats.isGood(written.acc)) lastGood = written
        publish()
        if (fixes % META_EVERY == 0) {
            meta.put("batteryLast", battery()).put("batteryLastAt", System.currentTimeMillis()).put("fixes", fixes)
            writeMeta()
        }
        try {
            listener?.invoke(written)
        } catch (e: Exception) {
            Log.e(TAG, "fix event failed", e)
        }
    }

    /** Stats, route and cues for one written fix. */
    private fun follow(fix: Fix): NavFix? {
        val good = TrackStats.isGood(fix.acc)
        stats.push(TrackStats.In(fix.t, fix.lat, fix.lon, fix.alt, fix.acc, fix.hPa), if (good) terrain?.at(fix.lat, fix.lon) else null)
        val events = ArrayList<NavEvent>()
        var changed = false
        val nav = navigator?.let { n ->
            val before = n.offRoute
            val step = n.update(fix.t, fix.lat, fix.lon, fix.acc)
            events.addAll(step.events)
            changed = before != step.offRoute
            NavFix(step.progressM, step.offM, step.offRoute, step.next)
        }
        if (good) splits.after(stats.distanceM, (fix.t - startedAt) / 1000.0, stats.climbM)?.let {
            events.add(NavEvent(fix.t, "split-cue", fix.lat, fix.lon, nav?.offM, nav?.progressM, it))
        }
        publishNav()
        for (e in events) {
            val n = navigator
            val withText = when (e.type) {
                "off-route" -> e.copy(text = n?.offText(e.offM ?: 0.0) ?: "Off route.")
                "on-route" -> e.copy(text = "Back on the route.")
                else -> e
            }
            event(withText, e.type == "off-route" || e.type == "on-route")
            when (e.type) {
                "off-route" -> voice().vibrate(true)
                "on-route" -> voice().vibrate(false)
            }
            if (voiceOn && withText.text != null) voice().speak(withText.text)
        }
        notifyNow(force = changed)
        return nav
    }

    /**
     * Now in the track's own time base, for events not tied to a fix (spoken, route set, a mark):
     * the last fix's time plus the wall time since it was written, scaled by a replay's speed.
     * For a real recording that is the wall clock.
     */
    private fun trackNow(wall: Long = System.currentTimeMillis()): Long {
        val run = replay ?: return wall
        val last = lastFix
        val lastAt = lastFixWall
        return if (last != null && lastAt != null) last.t + ((wall - lastAt) * run.speed).toLong()
        else run.t0 + ((wall - run.t0) * run.speed).toLong()
    }

    /** The owner's choices for the next start. A replay never changes them. */
    private fun rememberForNextStart() {
        if (replay != null) return
        prefs(this).edit().putString("navActivity", activity).putBoolean("navVoice", voiceOn).putString("navUnits", units).apply()
    }

    /** Writes an event beside the track (t in the track's time, w the wall clock) and, for state changes, tells the page. */
    private fun event(e: NavEvent, tellPage: Boolean) {
        val id = hikeId ?: return
        val off = !pageOnScreen
        val json = e.toJson(off, System.currentTimeMillis())
        appendLine(eventsFile(this, id), json.toString())
        Log.i(TAG, "event ${e.type} ${e.text ?: ""} offM=${e.offM} pageOff=$off")
        if (tellPage) navListener?.invoke(JSONObject(json.toString()).put("state", JSONObject(navJson ?: "{}")))
    }

    private fun appendLine(file: File, text: String) {
        try {
            AtomicFile.appendLine(file, text)
        } catch (e: IOException) {
            Log.e(TAG, "could not append to ${file.name}", e)
        }
    }

    // ---- commands from the plugin (always on the recorder thread) ---------------------------

    /** The route file is written before the navigator changes, so a failed write changes nothing. */
    fun setRoute(route: NavRoute?): JSONObject {
        val id = hikeId ?: throw TrackLibrary.Refusal("Not recording", "NOT_RECORDING")
        val setAt = trackNow()
        if (route != null) writeRouteOrThrow(id, route, setAt)
        else if (routeFile(this, id).exists() && !routeFile(this, id).delete()) throw IOException("could not remove the route file")
        navigator = route?.let { Navigator(it).also { n -> n.units = units } }
        meta.put("route", route?.info() ?: JSONObject.NULL)
        writeMeta()
        publishNav()
        event(NavEvent(setAt, if (route != null) "route-set" else "route-cleared", text = route?.name), true)
        notifyNow(force = true)
        return navState()
    }

    fun setActivity(a: String): JSONObject {
        hikeId ?: throw TrackLibrary.Refusal("Not recording", "NOT_RECORDING")
        activity = a
        meta.put("activity", a)
        writeMeta()
        rememberForNextStart()
        publishNav()
        event(NavEvent(trackNow(), "activity", text = a), false)
        notifyNow(force = true)
        return navState()
    }

    fun setNavOptions(voiceIn: Boolean?, unitsIn: String?): JSONObject {
        hikeId ?: throw TrackLibrary.Refusal("Not recording", "NOT_RECORDING")
        if (voiceIn != null) {
            voiceOn = voiceIn
            if (voiceOn) voice().start() else voice?.hush()
        }
        if (unitsIn != null) {
            units = unitsIn
            navigator?.units = unitsIn
            splits.units = unitsIn
        }
        meta.put("voice", voiceOn).put("voiceRev", VoiceRule.REV).put("units", units)
        writeMeta()
        rememberForNextStart()
        publishNav()
        notifyNow(force = true)
        return navState()
    }

    fun routeLine(): JSONObject? = navigator?.route?.toJson()

    /**
     * A waypoint at the last good fix (the last fix when none was good yet), or a photo at the
     * time and position of its shutter: the photo file's own time and the track's good fix
     * nearest it (RecorderPlugin passes the file's time).
     */
    fun addMark(kind: String, name: String?, fileName: String?, t: Long = System.currentTimeMillis()): JSONObject {
        val id = hikeId ?: throw TrackLibrary.Refusal("Not recording", "NOT_RECORDING")
        val markT: Long
        val (lat, lon, accAlt) = if (kind == "photo") {
            // `t` is the photo file's wall time; the fix is the one written nearest that wall
            // time, and the mark's time is moved into the track's time base (a replay runs fast).
            val f = Marks.nearestFix(trackFile(this, id), t) ?: throw TrackLibrary.Refusal("No GPS fix yet", "NO_FIX")
            markT = Marks.trackTime(f, t, replay?.speed ?: 1.0)
            Triple(f.lat, f.lon, f.acc to f.alt)
        } else {
            val at = lastGood ?: lastFix ?: throw TrackLibrary.Refusal("No GPS fix yet", "NO_FIX")
            markT = trackNow(t)
            Triple(at.lat, at.lon, at.acc to at.alt)
        }
        val mark = Marks.make(marksFile(this, id), kind, name, lat, lon, accAlt.first, accAlt.second, markT, fileName)
        appendLine(marksFile(this, id), mark.toString())
        event(NavEvent(markT, "mark", lat, lon, text = mark.optString("name")), false)
        return Marks.resolve(mark, photosDir(this, id))
    }

    /** Takes a waypoint of the hike being recorded out, on the service thread like addMark. */
    fun removeWaypoint(t: Long): JSONObject {
        val id = hikeId ?: throw TrackLibrary.Refusal("Not recording", "NOT_RECORDING")
        return JSONObject().put("removed", Marks.removeWaypoint(marksFile(this, id), t))
    }

    fun navState(): JSONObject = JSONObject(navJson ?: idleNavJson(this).toString())

    // ---- replay (debug builds only) ---------------------------------------------------------

    private fun startReplay(run: ReplayRun) {
        val fixes = run.plan.fixes
        if (fixes.isEmpty()) return
        val delay0 = Math.max(0L, run.t0 - System.currentTimeMillis())
        val up0 = SystemClock.uptimeMillis() + delay0
        fun step(i: Int) {
            if (replay !== run || hikeId == null) return
            val f = fixes[i]
            write(f.copy(t = run.t0 + f.t), System.currentTimeMillis())
            if (i + 1 < fixes.size) handler.postAtTime({ step(i + 1) }, REPLAY_TOKEN, up0 + (fixes[i + 1].t / run.speed).toLong())
            else Log.i(TAG, "replay done, ${fixes.size} fixes")
        }
        handler.postAtTime({ step(0) }, REPLAY_TOKEN, up0)
        Log.i(TAG, "replay of ${run.source ?: "inline fixes"}: ${fixes.size} fixes at ${run.speed}x, wrong turn ${run.plan.wrongTurn?.atM?.toInt()} m")
    }

    // ---- ending -------------------------------------------------------------------------------

    /** Ends the hike for good: closes the file, writes the stop fields, clears the active mark. */
    private fun finish() {
        if (hikeId == null) return
        meta.put("stoppedAt", System.currentTimeMillis())
            .put("batteryStop", battery())
            .put("pluggedStop", plugged())
        release()
        prefs(this).edit().remove(PREF_ACTIVE).apply()
    }

    /** Stops listening and closes the file. Leaves the active mark alone. */
    private fun release() {
        if (hikeId == null) return
        handler.removeCallbacksAndMessages(REPLAY_TOKEN)
        if (replay == null) {
            fused.removeLocationUpdates(locationCallback)
            sensors?.unregisterListener(pressureListener)
        }
        replay = null
        try {
            out?.fd?.sync()
            out?.close()
        } catch (e: IOException) {
            Log.e(TAG, "close failed", e)
        }
        out = null
        meta.put("fixes", fixes).put("bytes", bytes).put("writeErrors", writeErrors)
        writeMeta()
        Log.i(TAG, "closed $hikeId, fixes=$fixes, bytes=$bytes")
        hikeId = null
        lastFix = null
        lastGood = null
        lastFixWall = null
        navigator = null
        snapshot = null
        navJson = null
    }

    /** With a start id, stops only if no newer start came in since that command. */
    private fun stopNow(startId: Int? = null) {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        if (startId == null) stopSelf() else stopSelf(startId)
    }

    private fun publish() {
        val id = hikeId
        snapshot = if (id == null) null else Snapshot(id, startedAt, fixes, bytes, lastFix, writeErrors)
    }

    private fun publishNav() {
        val id = hikeId ?: run {
            navJson = null
            return
        }
        val s = stats.snapshot()
        val n = navigator
        val o = JSONObject()
            .put("recording", true).put("hikeId", id)
            .put("route", n?.route?.info() ?: JSONObject.NULL)
            .put("progressM", n?.progressM ?: JSONObject.NULL)
            .put("offM", n?.offM ?: JSONObject.NULL)
            .put("offRoute", n?.offRoute ?: false)
            .put("next", n?.next ?: JSONObject.NULL)
            .put("stats", JSONObject()
                .put("distanceM", s.distanceM).put("movingS", s.movingS).put("climbM", s.climbM).put("descentM", s.descentM)
                .put("fixes", s.fixes).put("goodFixes", s.goodFixes).put("elevationSource", s.elevationSource))
            .put("activity", activity).put("voice", voiceOn).put("units", units)
        navJson = o.toString()
    }

    private fun num(value: Double?, places: Int): String =
        if (value == null || !value.isFinite()) "null" else String.format(Locale.ROOT, "%.${places}f", value)

    private fun countLines(file: File): Int {
        var count = 0
        try {
            file.inputStream().buffered().use { input ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    for (i in 0 until read) if (buffer[i] == '\n'.code.toByte()) count++
                }
            }
        } catch (e: IOException) {
            Log.e(TAG, "could not count the lines already in the track", e)
        }
        return count
    }

    private fun battery(): Int =
        getSystemService(BatteryManager::class.java)?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1

    /** True on any charger. A plugged-in run says nothing about battery use. */
    private fun plugged(): Boolean {
        val status = ContextCompat.registerReceiver(this, null, IntentFilter(Intent.ACTION_BATTERY_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED)
        return (status?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0
    }

    private fun readMeta(file: File): JSONObject? =
        try {
            if (file.isFile) JSONObject(file.readText()) else null
        } catch (e: Exception) {
            Log.e(TAG, "meta unreadable, starting a new one", e)
            null
        }

    private fun writeMeta() {
        val id = hikeId ?: return
        writeAtomic(metaFile(this, id), meta.toString(2))
    }

    /** The route and, as `setAt`, the time from which fixes follow it (a restart rebuilds from there). */
    private fun routeText(route: NavRoute, setAt: Long) = route.toJson().put("setAt", setAt).toString()

    private fun writeRoute(id: String, route: NavRoute, setAt: Long) = writeAtomic(routeFile(this, id), routeText(route, setAt))

    private fun writeRouteOrThrow(id: String, route: NavRoute, setAt: Long) =
        AtomicFile.write(routeFile(this, id), routeText(route, setAt))

    private fun readRoute(id: String): Pair<NavRoute, Long>? =
        try {
            routeFile(this, id).takeIf { it.isFile }?.let {
                val o = JSONObject(it.readText())
                NavRoute.fromJson(o) to o.optLong("setAt", 0L)
            }
        } catch (e: Exception) {
            Log.e(TAG, "route file unreadable; following nothing", e)
            null
        }

    /** A failed write is logged and the hike goes on; the old file stays whole. */
    private fun writeAtomic(target: File, text: String) {
        try {
            AtomicFile.write(target, text)
        } catch (e: IOException) {
            Log.e(TAG, "${target.name} write failed", e)
        }
    }

    // ---- the lock-screen notification --------------------------------------------------------

    /** Rebuilds the notification when 5 s have passed or the route's state changed. */
    private fun notifyNow(force: Boolean) {
        if (hikeId == null) return
        val now = SystemClock.elapsedRealtime()
        val n = navigator
        val key = "${n?.route?.name}|${n?.offRoute}|$activity|$units|$writeFailing"
        if (!force && key == lastNotifyKey && now - lastNotifyAt < NOTIFY_EVERY_MS) return
        lastNotifyAt = now
        lastNotifyKey = key
        try {
            getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification())
        } catch (e: Exception) {
            Log.e(TAG, "notification update failed", e)
        }
    }

    /** Title: distance and climb. Text: following and what is left, off route and how far, or the activity. */
    fun notificationText(): Pair<String, String> {
        val s = stats
        val title = "${Units.distanceParts(s.distanceM, units)}, ${Units.elevationParts(s.climbM, units)} climb"
        val n = navigator
        val text = when {
            n == null -> "${activityLabel(activity)} recording"
            n.offRoute -> "Off route, ${Units.distanceParts(n.offM ?: 0.0, units, small = true)} from the route"
            else -> {
                val left = Math.max(0.0, n.route.lengthM - (n.progressM ?: 0.0))
                "Following ${n.route.name}, ${Units.distanceParts(left, units)} left"
            }
        }
        return title to Alerts.recordingText(writeFailing, text)
    }

    private fun notification(): Notification {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL, "Hike recording", NotificationManager.IMPORTANCE_LOW)
            channel.setShowBadge(false)
            channel.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
        val open = packageManager.getLaunchIntentForPackage(packageName)
        val tap = open?.let {
            PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
        val recording = hikeId != null
        val (title, text) = if (recording) notificationText() else ("Recording a hike" to "Open CalTrails to stop recording")
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.switchback_recorder_trail)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(tap)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setUsesChronometer(true)
            .setWhen(if (recording) startedAt else System.currentTimeMillis())
            .setShowWhen(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }
}
