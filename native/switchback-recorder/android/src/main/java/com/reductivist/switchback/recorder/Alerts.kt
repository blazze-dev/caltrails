package com.reductivist.switchback.recorder

/** What the lock screen must say instead of its usual line. No Android classes, so the JVM tests run it. */
object Alerts {
    private const val NOT_SAVING = "Not saving. Free up space on this phone."

    /** While the track file refuses new fixes, the hiker is told: the path is being lost. */
    fun recordingText(writeFailing: Boolean, usual: String): String = if (writeFailing) NOT_SAVING else usual
}
