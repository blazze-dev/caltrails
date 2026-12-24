package com.reductivist.switchback.recorder

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * Whether cues are spoken. Off until the hiker turns "Spoken updates" on. A `voice: true` stored
 * before that rule (no `voiceRev` beside it) does not count, so a hike resumed after the update
 * stays quiet. No Android classes, so the JVM tests run it.
 */
object VoiceRule {
    /** Written beside `voice` in a hike's meta file. */
    const val REV = 1

    fun resolve(option: Boolean?, metaVoice: Boolean?, metaRev: Int, storedVoice: Boolean?): Boolean =
        option ?: if (metaVoice != null) metaRev >= REV && metaVoice else storedVoice ?: false
}

/**
 * Speaks cues with Android's own text to speech, which works offline with the phone's installed
 * voice, and vibrates for the off-route alert. Lives in the recording service, so it works with
 * the screen off (PLAN.md decision 5). Speech asks for a short, ducking audio focus as a
 * navigation prompt does; `onSpoken` gets the words once the engine has finished saying them.
 */
class Voice(private val context: Context, private val onSpoken: (String) -> Unit) {

    private var tts: TextToSpeech? = null
    @Volatile
    private var ready = false
    /** The engine failed to start: nothing is said, and no audio focus is ever taken. */
    @Volatile
    private var dead = false
    private val main = Handler(Looper.getMainLooper())
    /** Gives focus back if the engine goes quiet without finishing (a dead engine says nothing). */
    private val watchdog = Runnable { synchronized(focusLock) { texts.clear(); releaseLocked() } }
    private val waiting = ArrayList<String>()
    private val texts = ConcurrentHashMap<String, String>()
    private val ids = AtomicInteger()
    private val audio = context.getSystemService(AudioManager::class.java)
    /** Touched from the recorder thread and the engine's callback threads: only under focusLock. */
    private val focusLock = Any()
    private var focus: AudioFocusRequest? = null

    private val attributes: AudioAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

    fun start() {
        if (tts != null) return
        tts = TextToSpeech(context.applicationContext) { status ->
            val engine = tts ?: return@TextToSpeech
            if (status != TextToSpeech.SUCCESS) {
                Log.e(RecorderService.TAG, "text to speech did not start ($status)")
                dead = true
                synchronized(waiting) { waiting.clear() }
                return@TextToSpeech
            }
            val lang = engine.setLanguage(Locale.US)
            if (lang == TextToSpeech.LANG_MISSING_DATA || lang == TextToSpeech.LANG_NOT_SUPPORTED) Log.e(RecorderService.TAG, "no offline US English voice ($lang)")
            engine.setAudioAttributes(attributes)
            engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String) {}

                override fun onDone(utteranceId: String) {
                    finished(utteranceId)?.let(onSpoken)
                }

                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String) {
                    finished(utteranceId)
                    Log.e(RecorderService.TAG, "text to speech failed on $utteranceId")
                }

                override fun onError(utteranceId: String, errorCode: Int) {
                    finished(utteranceId)
                    Log.e(RecorderService.TAG, "text to speech failed on $utteranceId ($errorCode)")
                }

                override fun onStop(utteranceId: String, interrupted: Boolean) {
                    finished(utteranceId)
                }
            })
            val queued = synchronized(waiting) { ArrayList(waiting).also { waiting.clear(); ready = true } }
            for (text in queued) say(text)
        }
    }

    /** One utterance over: its words, and the focus given back when nothing else is queued. */
    private fun finished(id: String): String? = synchronized(focusLock) {
        val text = texts.remove(id)
        if (texts.isEmpty()) releaseLocked()
        text
    }

    fun speak(text: String) {
        if (dead) return
        start()
        synchronized(waiting) {
            if (!ready) {
                if (waiting.size < 8) waiting.add(text)
                return
            }
        }
        say(text)
    }

    private fun say(text: String) {
        val engine = tts ?: return
        val id = "sb-${ids.incrementAndGet()}"
        synchronized(focusLock) {
            texts[id] = text
            takeLocked()
        }
        // A cue lasts a few seconds; if the engine has not finished within 30 s it is not going to.
        main.removeCallbacks(watchdog)
        main.postDelayed(watchdog, 30_000)
        if (engine.speak(text, TextToSpeech.QUEUE_ADD, null, id) != TextToSpeech.SUCCESS) {
            finished(id)
            Log.e(RecorderService.TAG, "text to speech refused: $text")
        }
    }

    /** Asks for a short ducking focus; only under focusLock. */
    private fun takeLocked() {
        val am = audio ?: return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || focus != null) return
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(attributes).build()
        focus = req
        am.requestAudioFocus(req)
    }

    /** Gives the focus back, so other audio stops ducking; only under focusLock. */
    private fun releaseLocked() {
        val am = audio ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) focus?.let { am.abandonAudioFocusRequest(it) }
        focus = null
        if (texts.isEmpty()) main.removeCallbacks(watchdog)
    }

    private fun vibrator(): Vibrator? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) context.getSystemService(VibratorManager::class.java)?.defaultVibrator
        else @Suppress("DEPRECATION") context.getSystemService(Vibrator::class.java)

    /**
     * Three long pulses when the walker leaves the route, two short ones on the way back. Sent as
     * an alarm, so it reaches a hiker with the screen off and the phone on silent.
     */
    fun vibrate(offRoute: Boolean) {
        val v = vibrator() ?: return
        if (!v.hasVibrator()) return
        val pattern = if (offRoute) longArrayOf(0, 450, 200, 450, 200, 450) else longArrayOf(0, 120, 120, 120)
        try {
            when {
                Build.VERSION.SDK_INT >= 33 ->
                    v.vibrate(VibrationEffect.createWaveform(pattern, -1), VibrationAttributes.createForUsage(VibrationAttributes.USAGE_ALARM))
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ->
                    @Suppress("DEPRECATION") v.vibrate(VibrationEffect.createWaveform(pattern, -1), AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
                else -> @Suppress("DEPRECATION") v.vibrate(pattern, -1)
            }
        } catch (e: Exception) {
            Log.e(RecorderService.TAG, "vibration refused", e)
        }
    }

    /** Spoken updates switched off: what is being said and what is queued both stop now. */
    fun hush() {
        synchronized(waiting) { waiting.clear() }
        main.removeCallbacks(watchdog)
        tts?.stop()
        synchronized(focusLock) {
            texts.clear()
            releaseLocked()
        }
    }

    fun shutdown() {
        main.removeCallbacks(watchdog)
        synchronized(focusLock) {
            texts.clear()
            releaseLocked()
        }
        tts?.stop()
        tts?.shutdown()
        tts = null
        ready = false
    }
}
