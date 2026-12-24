package com.reductivist.switchback.recorder

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorManager
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.util.Base64
import android.util.Log
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.location.LocationManagerCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.WebViewListener
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.io.File
import java.io.RandomAccessFile
import kotlin.math.min
import org.json.JSONObject

/**
 * The page's handle on the recorder. `start(hikeId)`, `stop()`, `status()` and
 * `readSince(byteOffset)`; a `fix` event after every written fix while the page is on screen.
 * The page catches up on fixes it missed with `readSince`. Recording itself lives in
 * [RecorderService] and does not depend on this plugin or the web view being alive.
 *
 * Your hikes (job 2.12, [TrackLibrary]): `listTracks()`, `deleteTrack(hikeId)` into the trash for
 * 30 days, `restoreTrack(hikeId)`, `setTrackInfo(hikeId, title, notes, trimStart, trimEnd)`,
 * `importTrack(asRoute)` through the document picker, `listRoutes()`, `readRoute(routeId)`,
 * `deleteRoute(routeId)`, `shareText(text, title)` through the share sheet (Phase 4, a recap link),
 * `getUserData()` and `setUserData(data, expectRevision)`.
 *
 * The live hike (Phase 3, contract in app/src/recorder.ts): `start` takes activity, route, voice
 * and units; `setRoute`, `setActivity`, `setNavOptions`, `navState`, `routeLine`, `addWaypoint`,
 * `takePhoto`, `readMarks`, `readEvents`, `trackStats`; fix events carry `nav`, and a `nav` event
 * reports off route, back on route and route changes. Debug builds only: `replay`, `terrainAt`,
 * and `takePhoto({ debugJpegBase64 })`.
 *
 * Your position outside a recording ([PositionStream]): `positionStart`, `positionStop`,
 * `positionAsk` and a `position` event.
 *
 * `shareImage(name, base64, title)` sends a share card through the share sheet.
 */
@CapacitorPlugin(
    name = "Recorder",
    permissions = [
        Permission(alias = "location", strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION]),
        Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS]),
    ],
)
class RecorderPlugin : Plugin() {

    private companion object {
        val HIKE_ID = Regex("^[A-Za-z0-9_-]{1,64}$")
        const val PREF_BATTERY_ASKED = "batteryAsked"
        /** A photo whose camera is open: "hikeId|fileName|openedAt", kept until it is settled. */
        const val PREF_PENDING_PHOTO = "pendingPhoto"
        /** One readSince call returns at most this much; the page calls again while `more`. */
        const val MAX_READ = 1L shl 20
        const val MAX_IMAGE_BASE64 = 15 * 1024 * 1024
    }

    private val library by lazy { TrackLibrary(context) }
    private val positions by lazy { PositionStream(context) { notifyListeners("position", JSObject.fromJSONObject(it)) } }

    @Volatile
    private var pageOnScreen = true
    private var resumeChecked = false
    private val forward: (Fix) -> Unit = { fix -> if (pageOnScreen) notifyListeners("fix", fix.toJs()) }
    private val forwardNav: (JSONObject) -> Unit = { e -> if (pageOnScreen) notifyListeners("nav", JSObject.fromJSONObject(e)) }

    override fun load() {
        RecorderService.listener = forward
        RecorderService.navListener = forwardNav
        RecorderService.pageOnScreen = true
        bridge.addWebViewListener(object : WebViewListener() {
            // Unhandled, a dead renderer makes Android kill the whole process, recorder included,
            // and the service cannot come back from the background. Drop the dead page instead:
            // a fresh one if the app is on screen, none if not. The track keeps growing either way.
            override fun onRenderProcessGone(webView: WebView, detail: RenderProcessGoneDetail): Boolean {
                Log.e(RecorderService.TAG, "web view renderer gone, recording=${RecorderService.snapshot != null}, onScreen=$pageOnScreen")
                (webView.parent as? ViewGroup)?.removeView(webView)
                webView.destroy()
                val host = activity ?: return true
                if (pageOnScreen) host.recreate() else host.finish()
                return true
            }
        })
    }

    override fun handleOnStart() {
        pageOnScreen = true
        RecorderService.pageOnScreen = true
    }

    override fun handleOnStop() {
        // With the screen off the web view is paused; events would only queue up behind it.
        pageOnScreen = false
        RecorderService.pageOnScreen = false
    }

    override fun handleOnPause() {
        positions.pause()
    }

    override fun handleOnResume() {
        positions.resume()
        settlePendingPhoto(force = false)
        if (resumeChecked) return
        resumeChecked = true
        // A hike still marked active with no service running means the system killed the process
        // and could not restart the service from the background. The app is open now, so resume.
        // Options no start is waiting for are stale (a refused start): never let a resume see them.
        if (!RecorderService.starting) RecorderService.pendingStart = null
        val active = RecorderService.prefs(context).getString(RecorderService.PREF_ACTIVE, null) ?: return
        if (RecorderService.snapshot != null || !hasLocation()) return
        try {
            ContextCompat.startForegroundService(context, RecorderService.startIntent(context, active))
            Log.i(RecorderService.TAG, "resumed $active on app open")
        } catch (e: Exception) {
            Log.e(RecorderService.TAG, "resume on app open failed", e)
        }
    }

    override fun handleOnDestroy() {
        positions.stop()
        if (RecorderService.listener === forward) RecorderService.listener = null
        if (RecorderService.navListener === forwardNav) RecorderService.navListener = null
        RecorderService.pageOnScreen = false
    }

    /** Starts the position stream. Never prompts. */
    @PluginMethod
    fun positionStart(call: PluginCall) {
        val manager = context.getSystemService(LocationManager::class.java)
        val state = when {
            // Never asked is not a refusal: the page says nothing until the user has answered.
            !hasLocation() -> if (getPermissionState("location") == PermissionState.PROMPT) "off" else "denied"
            manager == null || !LocationManagerCompat.isLocationEnabled(manager) -> "off"
            else -> "ok"
        }
        if (state != "ok") return call.resolve(JSObject().put("state", state).put("last", JSONObject.NULL))
        positions.start { last -> call.resolve(JSObject().put("state", state).put("last", last ?: JSONObject.NULL)) }
    }

    @PluginMethod
    fun positionStop(call: PluginCall) {
        positions.stop()
        call.resolve()
    }

    @PluginMethod
    fun positionAsk(call: PluginCall) {
        if (hasLocation()) return call.resolve(JSObject().put("granted", true))
        requestPermissionForAlias("location", call, "afterPositionAsk")
    }

    @PermissionCallback
    private fun afterPositionAsk(call: PluginCall) {
        call.resolve(JSObject().put("granted", hasLocation()))
    }

    @PluginMethod
    fun start(call: PluginCall) {
        val hikeId = call.getString("hikeId")
        if (hikeId == null || !HIKE_ID.matches(hikeId)) {
            call.reject("hikeId must be 1 to 64 letters, digits, dashes or underscores", "INVALID")
            return
        }
        val current = RecorderService.snapshot
        if (current != null) {
            if (current.hikeId == hikeId) call.resolve(statusObject()) else call.reject("Already recording ${current.hikeId}", "BUSY")
            return
        }
        if (RecorderService.starting) return call.reject("A recording is already starting", "BUSY")
        // A bad route is refused before any permission or battery screen opens.
        try {
            startOptions(call)
        } catch (e: IllegalArgumentException) {
            return call.reject(e.message ?: "invalid options", "INVALID")
        }
        // With location switched off the service would run and never get a fix.
        val locationManager = context.getSystemService(LocationManager::class.java)
        if (locationManager == null || !LocationManagerCompat.isLocationEnabled(locationManager)) {
            call.reject("Location is switched off", "LOCATION_OFF")
            return
        }
        if (!hasFine()) {
            val aliases = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) arrayOf("location", "notifications") else arrayOf("location")
            requestPermissionForAliases(aliases, call, "afterPermission")
            return
        }
        askBatteryThenBegin(call)
    }

    @PermissionCallback
    private fun afterPermission(call: PluginCall) {
        if (!hasFine()) {
            call.reject(if (hasLocation()) "Precise location is off" else "Location access is off", "DENIED")
            return
        }
        askBatteryThenBegin(call)
    }

    /** Asks once, on the first start, to leave the app out of battery optimisation. */
    private fun askBatteryThenBegin(call: PluginCall) {
        val prefs = RecorderService.prefs(context)
        if (!batteryExempt() && !prefs.getBoolean(PREF_BATTERY_ASKED, false)) {
            prefs.edit().putBoolean(PREF_BATTERY_ASKED, true).apply()
            val intent = android.content.Intent(
                Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:${context.packageName}"),
            )
            try {
                startActivityForResult(call, intent, "afterBattery")
                return
            } catch (e: ActivityNotFoundException) {
                Log.e(RecorderService.TAG, "battery exemption screen missing", e)
            }
        }
        begin(call)
    }

    @ActivityCallback
    private fun afterBattery(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        begin(call)
        bridge.releaseCall(call)
    }

    /** Phase 3 options of a start call; throws IllegalArgumentException on a bad one. */
    private fun startOptions(call: PluginCall): StartOptions {
        val activity = call.getString("activity")?.also { require(it in RecorderService.ACTIVITIES) { "activity must be one of ${RecorderService.ACTIVITIES.joinToString()}" } }
        val units = call.getString("units")?.also { require(it == "imperial" || it == "metric") { "units must be imperial or metric" } }
        val route = call.data.optJSONObject("route")?.let { NavRoute.fromJson(it) }
        val voice = if (call.data.has("voice") && !call.data.isNull("voice")) call.getBoolean("voice") else null
        return StartOptions(call.getString("hikeId") ?: "", activity, route, voice, units)
    }

    private fun begin(call: PluginCall) {
        val hikeId = call.getString("hikeId") ?: return call.reject("hikeId is missing", "INVALID")
        val options = try {
            startOptions(call)
        } catch (e: IllegalArgumentException) {
            return call.reject(e.message ?: "invalid options", "INVALID")
        }
        // Checked again here: a permission or battery screen may have sat open while another
        // start or a replay began.
        if (!RecorderService.claimStart()) return call.reject("Already recording or starting", "BUSY")
        RecorderService.pendingStart = options
        try {
            // Started while the activity is on screen, as Android 14 and later require for a
            // location service, so no background location permission is needed.
            ContextCompat.startForegroundService(context, RecorderService.startIntent(context, hikeId))
        } catch (e: Exception) {
            RecorderService.starting = false
            RecorderService.pendingStart = null
            call.reject("The recorder did not start", "FAILED", e)
            return
        }
        val result = JSObject()
        result.put("hikeId", hikeId)
        result.put("path", RecorderService.trackFile(context, hikeId).absolutePath)
        result.put("batteryExempt", batteryExempt())
        call.resolve(result)
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        if (RecorderService.snapshot == null && !RecorderService.starting) {
            call.reject("Not recording", "NOT_RECORDING")
            return
        }
        val answer: (Snapshot?) -> Unit = { last ->
            if (last == null) {
                call.reject("Not recording", "NOT_RECORDING")
            } else {
                val result = JSObject()
                result.put("hikeId", last.hikeId)
                result.put("startedAt", last.startedAt)
                result.put("fixes", last.fixes)
                result.put("bytes", last.bytes)
                call.resolve(result)
            }
        }
        try {
            RecorderService.requestStop(context, answer)
        } catch (e: Exception) {
            call.reject("The recorder did not stop", "FAILED", e)
        }
    }

    @PluginMethod
    fun status(call: PluginCall) {
        call.resolve(statusObject())
    }

    /**
     * Returns the complete lines written after `byteOffset` (at most 1 MiB), and `nextOffset`
     * to pass next time. A line still being written is left for the next call.
     */
    @PluginMethod
    fun readSince(call: PluginCall) {
        val offset = (call.data.opt("byteOffset") as? Number)?.toLong() ?: 0L
        val hikeId = call.getString("hikeId")
            ?: RecorderService.snapshot?.hikeId
            ?: RecorderService.prefs(context).getString(RecorderService.PREF_LAST, null)
        if (hikeId == null || !HIKE_ID.matches(hikeId)) {
            call.reject("No track to read", "NO_TRACK")
            return
        }
        val file = RecorderService.trackFile(context, hikeId)
        if (!file.isFile) {
            call.reject("No track to read", "NO_TRACK")
            return
        }
        if (offset < 0) {
            call.reject("byteOffset must be 0 or more", "INVALID")
            return
        }
        // Capacitor rethrows anything a plugin method throws, which would take the recorder down
        // with the app, so every file error becomes a rejection.
        try {
            readLines(call, hikeId, file, offset)
        } catch (e: Exception) {
            call.reject("The track could not be read", "READ_FAILED", e)
        }
    }

    private fun readLines(call: PluginCall, hikeId: String, file: java.io.File, offset: Long) {
        RandomAccessFile(file, "r").use { raf ->
            val size = raf.length()
            if (offset > size) {
                call.reject("byteOffset is past the end of the track", "PAST_END")
                return
            }
            val want = min(size - offset, MAX_READ).toInt()
            val buffer = ByteArray(want)
            raf.seek(offset)
            raf.readFully(buffer)
            val end = buffer.lastIndexOf('\n'.code.toByte()) + 1
            val result = JSObject()
            result.put("hikeId", hikeId)
            result.put("text", String(buffer, 0, end, Charsets.UTF_8))
            result.put("lines", buffer.count { it == '\n'.code.toByte() })
            result.put("fromOffset", offset)
            result.put("nextOffset", offset + end)
            result.put("size", size)
            result.put("more", offset + want < size)
            call.resolve(result)
        }
    }

    // ---- your hikes (job 2.12) ----------------------------------------------------------------

    /** Runs a library step; a refusal becomes its own code, anything else FAILED. Never throws. */
    private inline fun guarded(call: PluginCall, block: () -> Unit) {
        try {
            block()
        } catch (r: TrackLibrary.Refusal) {
            call.reject(r.message ?: r.code, r.code)
        } catch (e: Exception) {
            Log.e(RecorderService.TAG, "${call.methodName} failed", e)
            call.reject(e.message ?: "${call.methodName} failed", "FAILED", e)
        }
    }

    @PluginMethod
    fun listTracks(call: PluginCall) = guarded(call) { call.resolve(JSObject.fromJSONObject(library.list())) }

    @PluginMethod
    fun deleteTrack(call: PluginCall) = guarded(call) { call.resolve(JSObject.fromJSONObject(library.delete(call.getString("hikeId")))) }

    @PluginMethod
    fun restoreTrack(call: PluginCall) = guarded(call) { call.resolve(JSObject.fromJSONObject(library.restore(call.getString("hikeId")))) }

    @PluginMethod
    fun setTrackInfo(call: PluginCall) = guarded(call) {
        val info = JSONObject(call.data.toString())
        info.remove("hikeId")
        call.resolve(JSObject.fromJSONObject(library.setInfo(call.getString("hikeId"), info)))
    }

    /** Opens the document picker for GPX and KML files, many at once. */
    @PluginMethod
    fun importTrack(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            // GPX and KML have no MIME type every app agrees on, so generic XML and unknown
            // binary are offered too; the file's root element decides what it is.
            .putExtra(
                Intent.EXTRA_MIME_TYPES,
                arrayOf(
                    "application/gpx+xml",
                    "application/vnd.google-earth.kml+xml",
                    "application/xml",
                    "text/xml",
                    "text/plain",
                    "application/octet-stream",
                ),
            )
        try {
            startActivityForResult(call, intent, "afterImport")
        } catch (e: ActivityNotFoundException) {
            call.reject("No document picker on this phone", "UNAVAILABLE", e)
        }
    }

    @ActivityCallback
    private fun afterImport(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null) {
            call.resolve(JSObject().put("cancelled", true).put("results", org.json.JSONArray()))
            bridge.releaseCall(call)
            return
        }
        val uris = mutableListOf<Uri>()
        data.clipData?.let { clip -> for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let(uris::add) }
        if (uris.isEmpty()) data.data?.let(uris::add)
        val asRoute = call.getBoolean("asRoute", false) ?: false
        // Reading and parsing can take a while; keep it off the main thread.
        bridge.execute {
            guarded(call) {
                val results = library.importUris(uris, asRoute)
                call.resolve(JSObject().put("cancelled", false).put("results", results))
            }
            bridge.releaseCall(call)
        }
    }


    @PluginMethod
    fun listRoutes(call: PluginCall) = guarded(call) { call.resolve(JSObject().put("routes", library.listRoutes())) }

    @PluginMethod
    fun readRoute(call: PluginCall) = guarded(call) { call.resolve(JSObject.fromJSONObject(library.readRoute(call.getString("routeId")))) }

    @PluginMethod
    fun deleteRoute(call: PluginCall) = guarded(call) { call.resolve(JSObject.fromJSONObject(library.deleteRoute(call.getString("routeId")))) }

    /**
     * Text such as a recap link (Phase 4) through Android's share sheet: ACTION_SEND with
     * text/plain in a chooser, `title` as the preview's title. No file is written.
     */
    @PluginMethod
    fun shareText(call: PluginCall) = guarded(call) {
        val text = call.getString("text")?.trim()
        if (text.isNullOrEmpty()) throw TrackLibrary.Refusal("text is needed", "INVALID")
        if (text.length > 100_000) throw TrackLibrary.Refusal("text is longer than 100,000 characters", "TOO_LARGE")
        val title = call.getString("title")?.trim()?.takeIf { it.isNotEmpty() }
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
        if (title != null) send.putExtra(Intent.EXTRA_TITLE, title).putExtra(Intent.EXTRA_SUBJECT, title)
        val chooser = Intent.createChooser(send, title)
        val host = activity ?: throw TrackLibrary.Refusal("The app is not on screen", "UNAVAILABLE")
        // Answered only once the chooser is up, so a failure reaches the page and its Copy fallback runs.
        host.runOnUiThread {
            try {
                host.startActivity(chooser)
                call.resolve(JSObject().put("shared", true))
            } catch (e: Exception) {
                Log.e(RecorderService.TAG, "share sheet did not open", e)
                call.reject("The share sheet did not open", "UNAVAILABLE", e)
            }
        }
    }

    /** The share card: `base64` PNG bytes, written to the cache and handed to the share sheet. */
    @PluginMethod
    fun shareImage(call: PluginCall) = guarded(call) {
        val data = call.getString("base64")
        if (data.isNullOrEmpty()) throw TrackLibrary.Refusal("base64 is needed", "INVALID")
        if (data.length > MAX_IMAGE_BASE64) throw TrackLibrary.Refusal("the image is too large", "TOO_LARGE")
        val stem = (call.getString("name") ?: "").lowercase().removeSuffix(".png")
            .replace(Regex("[^a-z0-9-]+"), "-").trim('-').take(80).ifEmpty { "hike" }
        val bytes = try {
            Base64.decode(data, Base64.DEFAULT)
        } catch (e: IllegalArgumentException) {
            throw TrackLibrary.Refusal("base64 does not decode", "INVALID")
        }
        val host = activity ?: throw TrackLibrary.Refusal("The app is not on screen", "UNAVAILABLE")
        val title = call.getString("title")?.trim()?.takeIf { it.isNotEmpty() }
        try {
            val file = File(File(context.cacheDir, "exports").apply { mkdirs() }, "$stem.png")
            file.writeBytes(bytes)
            // Earlier cards go; this one stays, as the receiving app reads it after we return.
            file.parentFile?.listFiles()?.forEach { if (it.name != file.name) it.delete() }
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.switchback.share", file)
            val send = Intent(Intent.ACTION_SEND).setType("image/png").putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            send.clipData = ClipData.newRawUri(title, uri)
            if (title != null) send.putExtra(Intent.EXTRA_TITLE, title)
            val chooser = Intent.createChooser(send, title)
            host.runOnUiThread {
                try {
                    host.startActivity(chooser)
                    call.resolve(JSObject().put("shared", true))
                } catch (e: Exception) {
                    Log.e(RecorderService.TAG, "share sheet did not open", e)
                    call.reject("The share sheet did not open", "UNAVAILABLE", e)
                }
            }
        } catch (e: Exception) {
            Log.e(RecorderService.TAG, "share image not written", e)
            call.reject("The share sheet did not open", "UNAVAILABLE", e)
        }
    }

    @PluginMethod
    fun getUserData(call: PluginCall) = guarded(call) { call.resolve(JSObject.fromJSONObject(library.getUserData())) }

    /** Replaces lists and settings: `data` (an object) or `json` (its text), optional `expectRevision`. */
    @PluginMethod
    fun setUserData(call: PluginCall) = guarded(call) {
        val data = call.getObject("data")?.let { JSONObject(it.toString()) }
            ?: call.getString("json")?.let {
                try {
                    JSONObject(it)
                } catch (e: Exception) {
                    throw TrackLibrary.Refusal("json is not a JSON object", "INVALID")
                }
            }
            ?: throw TrackLibrary.Refusal("data or json is needed", "INVALID")
        val expect = if (call.data.has("expectRevision") && !call.data.isNull("expectRevision")) call.getInt("expectRevision") else null
        call.resolve(JSObject.fromJSONObject(library.setUserData(data, expect)))
    }

    // ---- the live hike (Phase 3) -------------------------------------------------------------

    /** Runs a command on the recorder thread and answers the call from there. */
    private fun command(call: PluginCall, block: (RecorderService) -> JSONObject) {
        val posted = RecorderService.post { svc ->
            try {
                call.resolve(JSObject.fromJSONObject(block(svc)))
            } catch (r: TrackLibrary.Refusal) {
                call.reject(r.message ?: r.code, r.code)
            } catch (e: IllegalArgumentException) {
                call.reject(e.message ?: "invalid", "INVALID")
            } catch (e: Exception) {
                Log.e(RecorderService.TAG, "${call.methodName} failed", e)
                call.reject(e.message ?: "${call.methodName} failed", "FAILED", e)
            }
        }
        if (!posted) call.reject("Not recording", "NOT_RECORDING")
    }

    @PluginMethod
    fun setRoute(call: PluginCall) {
        val route = try {
            if (!call.data.has("route") || call.data.isNull("route")) null
            else NavRoute.fromJson(call.data.optJSONObject("route") ?: throw IllegalArgumentException("route must be an object or null"))
        } catch (e: IllegalArgumentException) {
            return call.reject(e.message ?: "invalid route", "INVALID")
        }
        command(call) { it.setRoute(route) }
    }

    @PluginMethod
    fun setActivity(call: PluginCall) {
        val a = call.getString("activity")
        if (a == null || a !in RecorderService.ACTIVITIES) return call.reject("activity must be one of ${RecorderService.ACTIVITIES.joinToString()}", "INVALID")
        command(call) { it.setActivity(a) }
    }

    @PluginMethod
    fun setNavOptions(call: PluginCall) {
        val units = call.getString("units")
        if (units != null && units != "imperial" && units != "metric") return call.reject("units must be imperial or metric", "INVALID")
        val voice = if (call.data.has("voice") && !call.data.isNull("voice")) call.getBoolean("voice") else null
        // Remembered for the next start even while nothing records.
        val prefs = RecorderService.prefs(context).edit()
        if (voice != null) prefs.putBoolean("navVoice", voice)
        if (units != null) prefs.putString("navUnits", units)
        prefs.apply()
        if (RecorderService.snapshot == null && !RecorderService.starting) return call.resolve(JSObject.fromJSONObject(RecorderService.idleNavJson(context)))
        command(call) { it.setNavOptions(voice, units) }
    }

    @PluginMethod
    fun navState(call: PluginCall) {
        val json = RecorderService.navJson
        call.resolve(JSObject.fromJSONObject(if (json != null) JSONObject(json) else RecorderService.idleNavJson(context)))
    }

    @PluginMethod
    fun routeLine(call: PluginCall) {
        if (RecorderService.snapshot == null) return call.resolve(JSObject().put("route", JSONObject.NULL))
        command(call) { JSONObject().put("route", it.routeLine() ?: JSONObject.NULL) }
    }

    @PluginMethod
    fun addWaypoint(call: PluginCall) {
        val name = call.getString("name")
        command(call) { it.addMark("waypoint", name, null) }
    }

    /**
     * Opens Android's camera with ACTION_IMAGE_CAPTURE, writing straight into the hike's photos
     * folder through the plugin's FileProvider. No CAMERA permission is declared: declaring it
     * would make the intent need it granted. The mark takes the last good fix when the camera
     * comes back.
     */
    @PluginMethod
    fun takePhoto(call: PluginCall) {
        val snap = RecorderService.snapshot ?: return call.reject("Not recording", "NOT_RECORDING")
        if (snap.lastFix == null) return call.reject("No GPS fix yet", "NO_FIX")
        val hikeId = snap.hikeId
        val stamp = java.text.SimpleDateFormat("yyyyMMdd-HHmmss", java.util.Locale.ROOT).format(java.util.Date())
        val dir = RecorderService.photosDir(context, hikeId).also { it.mkdirs() }
        var file = java.io.File(dir, "$stamp.jpg")
        var n = 2
        while (file.exists()) file = java.io.File(dir, "$stamp-${n++}.jpg")
        val debugJpeg = call.getString("debugJpegBase64")
        if (debugJpeg != null) {
            if (!BuildConfig.DEBUG) return call.reject("Debug builds only", "DEBUG_ONLY")
            try {
                file.writeBytes(android.util.Base64.decode(debugJpeg, android.util.Base64.DEFAULT))
            } catch (e: Exception) {
                return call.reject("debugJpegBase64 is not base64", "INVALID")
            }
            return finishPhoto(call, hikeId, file)
        }
        val uri = try {
            FileProvider.getUriForFile(context, "${context.packageName}.switchback.share", file)
        } catch (e: Exception) {
            return call.reject("The photo file could not be shared with the camera", "FAILED", e)
        }
        val intent = Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE)
            .putExtra(android.provider.MediaStore.EXTRA_OUTPUT, uri)
            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        intent.clipData = ClipData.newRawUri(file.name, uri)
        RecorderService.prefs(context).edit().putString(PREF_PENDING_PHOTO, "$hikeId|${file.name}|${System.currentTimeMillis()}").apply()
        try {
            startActivityForResult(call, intent, "afterPhoto")
        } catch (e: ActivityNotFoundException) {
            RecorderService.prefs(context).edit().remove(PREF_PENDING_PHOTO).apply()
            call.reject("No camera app on this phone", "UNAVAILABLE", e)
        }
    }

    @ActivityCallback
    private fun afterPhoto(call: PluginCall?, result: ActivityResult) {
        val pending = RecorderService.prefs(context).getString(PREF_PENDING_PHOTO, null)
        val parts = pending?.split('|')
        if (parts == null || parts.size != 3) {
            call?.resolve(JSObject().put("cancelled", true))
            call?.let { bridge.releaseCall(it) }
            return
        }
        val file = java.io.File(RecorderService.photosDir(context, parts[0]), parts[1])
        if (result.resultCode != Activity.RESULT_OK || !file.isFile || file.length() == 0L) {
            file.delete()
            RecorderService.prefs(context).edit().remove(PREF_PENDING_PHOTO).apply()
            call?.resolve(JSObject().put("cancelled", true))
            call?.let { bridge.releaseCall(it) }
            return
        }
        if (call == null) {
            // The activity was recreated and the call is gone: settle the photo anyway.
            settlePendingPhoto(force = true)
            return
        }
        finishPhoto(call, parts[0], file)
        bridge.releaseCall(call)
    }

    /** Saves the mark for a photo on disk: through the recorder when it runs, else from the track. */
    private fun finishPhoto(call: PluginCall, hikeId: String, file: java.io.File) {
        RecorderService.prefs(context).edit().remove(PREF_PENDING_PHOTO).apply()
        // The photo file's own time stands for the shutter on every path.
        val posted = RecorderService.snapshot?.hikeId == hikeId && RecorderService.post { svc ->
            try {
                call.resolve(JSObject().put("cancelled", false).put("mark", JSObject.fromJSONObject(svc.addMark("photo", null, file.name, file.lastModified()))))
            } catch (e: Exception) {
                call.reject(e.message ?: "The photo was not saved", (e as? TrackLibrary.Refusal)?.code ?: "FAILED")
            }
        }
        if (posted) return
        guarded(call) {
            val mark = library.finishPhoto(hikeId, file.name, file.lastModified()) ?: throw TrackLibrary.Refusal("No GPS fix for the photo", "NO_FIX")
            call.resolve(JSObject().put("cancelled", false).put("mark", JSObject.fromJSONObject(mark)))
        }
    }

    /** A photo left pending by a killed activity: keep it if the camera wrote it, else drop it. */
    private fun settlePendingPhoto(force: Boolean) {
        val prefs = RecorderService.prefs(context)
        val parts = prefs.getString(PREF_PENDING_PHOTO, null)?.split('|') ?: return
        if (parts.size != 3) {
            prefs.edit().remove(PREF_PENDING_PHOTO).apply()
            return
        }
        // A resume within 2 s of opening the camera is the camera still starting; the result path settles it.
        if (!force && System.currentTimeMillis() - (parts[2].toLongOrNull() ?: 0L) < 2_000) return
        val file = java.io.File(RecorderService.photosDir(context, parts[0]), parts[1])
        prefs.edit().remove(PREF_PENDING_PHOTO).apply()
        if (!file.isFile || file.length() == 0L) {
            file.delete()
            return
        }
        val posted = RecorderService.snapshot?.hikeId == parts[0] && RecorderService.post { svc ->
            try {
                svc.addMark("photo", null, file.name, file.lastModified())
            } catch (e: Exception) {
                Log.e(RecorderService.TAG, "pending photo not saved", e)
            }
        }
        if (!posted) try {
            library.finishPhoto(parts[0], file.name, file.lastModified())
        } catch (e: Exception) {
            Log.e(RecorderService.TAG, "pending photo not saved", e)
        }
    }

    @PluginMethod
    fun readMarks(call: PluginCall) = guarded(call) { call.resolve(JSObject.fromJSONObject(library.readMarks(call.getString("hikeId")))) }

    /** One waypoint out by its time: through the service while that hike records, else from the library. */
    @PluginMethod
    fun removeWaypoint(call: PluginCall) {
        val hikeId = call.getString("hikeId")
        val t = call.getLong("t") ?: return call.reject("t is required", "INVALID")
        if (hikeId != null && RecorderService.snapshot?.hikeId == hikeId) command(call) { it.removeWaypoint(t) }
        else guarded(call) { call.resolve(JSObject.fromJSONObject(library.removeWaypoint(hikeId, t))) }
    }

    @PluginMethod
    fun readEvents(call: PluginCall) = guarded(call) { call.resolve(JSObject.fromJSONObject(library.readEvents(call.getString("hikeId")))) }

    /** The Kotlin stats over a whole track file, with the pack's terrain, off the plugin thread. */
    @PluginMethod
    fun trackStats(call: PluginCall) {
        val accept = if (call.data.has("acceptMissingAccuracy") && !call.data.isNull("acceptMissingAccuracy")) call.getBoolean("acceptMissingAccuracy") else null
        bridge.execute {
            guarded(call) {
                val opened = PackTerrain.open(context.getExternalFilesDir("packs"), 24)
                try {
                    call.resolve(JSObject.fromJSONObject(library.trackStats(call.getString("hikeId"), accept, opened?.first)))
                } finally {
                    opened?.second?.close()
                }
            }
        }
    }

    /** Debug builds only: terrain heights from the Kotlin sampler, for the parity check. */
    @PluginMethod
    fun terrainAt(call: PluginCall) {
        if (!BuildConfig.DEBUG) return call.reject("Debug builds only", "DEBUG_ONLY")
        val points = call.data.optJSONArray("points") ?: return call.reject("points is missing", "INVALID")
        bridge.execute {
            guarded(call) {
                val file = PackTerrain.terrainFile(context.getExternalFilesDir("packs"))
                val opened = PackTerrain.open(context.getExternalFilesDir("packs"), 24)
                try {
                    val heights = org.json.JSONArray()
                    for (i in 0 until points.length()) {
                        val p = points.optJSONArray(i)
                        val h = if (p == null) null else opened?.first?.at(p.optDouble(1), p.optDouble(0))
                        heights.put(h ?: JSONObject.NULL)
                    }
                    call.resolve(JSObject().put("heights", heights).put("file", file?.absolutePath ?: JSONObject.NULL))
                } finally {
                    opened?.second?.close()
                }
            }
        }
    }

    /**
     * Debug builds only (HANDOFF section 6): records a new test hike from a track replayed through
     * the service as if live, with an optional wrong turn. The source is read, never moved.
     */
    @PluginMethod
    fun replay(call: PluginCall) {
        if (!BuildConfig.DEBUG) return call.reject("Debug builds only", "DEBUG_ONLY")
        if (RecorderService.snapshot != null || RecorderService.starting) return call.reject("Already recording ${RecorderService.snapshot?.hikeId ?: ""}".trim(), "BUSY")
        val hikeId = call.getString("hikeId")
        if (hikeId == null || !HIKE_ID.matches(hikeId)) return call.reject("hikeId must be 1 to 64 letters, digits, dashes or underscores", "INVALID")
        if (RecorderService.trackFile(context, hikeId).exists()) return call.reject("A track $hikeId already exists", "EXISTS")
        val speed = (call.data.opt("speed") as? Number)?.toDouble() ?: 1.0
        if (!(speed > 0 && speed <= 200)) return call.reject("speed must be above 0 and at most 200", "INVALID")
        bridge.execute {
            try {
                val source = call.getString("source")
                val fixes: List<TrackFormats.Fix> = when {
                    source != null -> {
                        if (!HIKE_ID.matches(source)) throw IllegalArgumentException("source must be a hike id")
                        val f = RecorderService.trackFile(context, source)
                        if (!f.isFile) throw TrackLibrary.Refusal("No track $source", "NO_TRACK")
                        f.useLines { lines -> lines.mapNotNull { TrackFormats.parseFix(it) }.toList() }
                    }
                    call.data.optJSONArray("fixes") != null -> {
                        val arr = call.data.getJSONArray("fixes")
                        List(arr.length()) { i ->
                            val o = arr.getJSONObject(i)
                            val d = { k: String -> if (o.has(k) && !o.isNull(k)) o.optDouble(k).takeIf { it.isFinite() } else null }
                            TrackFormats.Fix(o.getLong("t"), o.getDouble("lat"), o.getDouble("lon"), d("alt"), d("acc"), d("spd"), d("brg"), d("hPa"))
                        }
                    }
                    else -> throw IllegalArgumentException("source or fixes is needed")
                }
                val wrong = call.data.optJSONObject("wrongTurn")
                val plan = Replay.plan(fixes, wrong?.optDouble("atM")?.takeIf { it.isFinite() }, wrong?.optDouble("outM")?.takeIf { it.isFinite() })
                val fromSource = call.data.opt("route") == "source"
                val base = startOptions(call)
                val t0 = System.currentTimeMillis() + 1_500
                val options = StartOptions(hikeId, base.activity, base.route, base.voice, base.units, ReplayRun(plan, speed, source, t0, fromSource))
                ContextCompat.getMainExecutor(context).execute {
                    // Checked again after the parse: a start may have begun meanwhile.
                    if (!RecorderService.claimStart()) {
                        call.reject("Already recording or starting", "BUSY")
                        return@execute
                    }
                    try {
                        RecorderService.pendingStart = options
                        ContextCompat.startForegroundService(context, RecorderService.startIntent(context, hikeId))
                    } catch (e: Exception) {
                        RecorderService.starting = false
                        RecorderService.pendingStart = null
                        call.reject("The replay did not start", "FAILED", e)
                        return@execute
                    }
                    val w = plan.wrongTurn
                    call.resolve(JSObject()
                        .put("hikeId", hikeId)
                        .put("fixes", plan.fixes.size)
                        .put("durationS", plan.durationMs / speed / 1000.0)
                        .put("wrongTurn", w?.let { JSObject().put("lat", it.lat).put("lon", it.lon).put("t", t0 + it.relT).put("atM", it.atM) } ?: JSONObject.NULL))
                }
            } catch (r: TrackLibrary.Refusal) {
                call.reject(r.message ?: r.code, r.code)
            } catch (e: IllegalArgumentException) {
                call.reject(e.message ?: "invalid replay", "INVALID")
            } catch (e: Exception) {
                Log.e(RecorderService.TAG, "replay failed", e)
                call.reject(e.message ?: "replay failed", "FAILED", e)
            }
        }
    }

    private fun statusObject(): JSObject {
        val snap = RecorderService.snapshot
        // Between a resolved start (or replay) and the service's first moment, the start is in
        // flight: reported as recording that hike, or the page reads "not recording" and never
        // shows the live screen (seen on the phone, 2026-11-29).
        val pending = if (snap == null && RecorderService.starting) RecorderService.pendingStart else null
        val prefs = RecorderService.prefs(context)
        val hikeId = snap?.hikeId ?: pending?.hikeId ?: prefs.getString(RecorderService.PREF_LAST, null)
        val sensor = context.getSystemService(SensorManager::class.java)?.getDefaultSensor(Sensor.TYPE_PRESSURE)
        val result = JSObject()
        result.put("recording", snap != null || pending != null)
        result.put("hikeId", hikeId ?: JSONObject.NULL)
        result.put("startedAt", snap?.startedAt ?: JSONObject.NULL)
        result.put("fixes", snap?.fixes ?: 0)
        result.put("bytes", snap?.bytes ?: (hikeId?.let { RecorderService.trackFile(context, it).length() } ?: 0L))
        result.put("writeErrors", snap?.writeErrors ?: 0)
        result.put("lastFix", snap?.lastFix?.toJs() ?: JSONObject.NULL)
        result.put("path", hikeId?.let { RecorderService.trackFile(context, it).absolutePath } ?: JSONObject.NULL)
        result.put("intervalMs", RecorderService.INTERVAL_MS)
        result.put("barometer", sensor?.name ?: JSONObject.NULL)
        result.put("batteryExempt", batteryExempt())
        result.put("location", if (hasFine()) "precise" else if (hasLocation()) "approximate" else "off")
        result.put("backgroundLocation", granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION))
        // The phone's own 24-hour switch, which the WebView's Intl does not see (design plan D.4).
        result.put("clock24", android.text.format.DateFormat.is24HourFormat(context))
        // Battery saver: the moving theme backgrounds hold still while it is on (design plan D.5).
        result.put("powerSave", context.getSystemService(android.os.PowerManager::class.java)?.isPowerSaveMode ?: false)
        return result
    }

    private fun Fix.toJs(): JSObject {
        val js = JSObject()
        js.put("hikeId", hikeId)
        js.put("t", t)
        js.put("lat", lat)
        js.put("lon", lon)
        js.put("alt", alt ?: JSONObject.NULL)
        js.put("acc", acc ?: JSONObject.NULL)
        js.put("spd", spd ?: JSONObject.NULL)
        js.put("brg", brg ?: JSONObject.NULL)
        js.put("hPa", hPa ?: JSONObject.NULL)
        js.put("fixes", fixes)
        js.put("start", start)
        js.put("bytes", bytes)
        js.put("nav", nav?.let {
            JSObject().put("progressM", it.progressM ?: JSONObject.NULL).put("offM", it.offM ?: JSONObject.NULL)
                .put("offRoute", it.offRoute).put("next", it.next ?: JSONObject.NULL)
        } ?: JSONObject.NULL)
        return js
    }

    private fun granted(permission: String) =
        ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED

    private fun hasFine() = granted(Manifest.permission.ACCESS_FINE_LOCATION)

    private fun hasLocation() = hasFine() || granted(Manifest.permission.ACCESS_COARSE_LOCATION)

    private fun batteryExempt(): Boolean =
        context.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) ?: false
}
