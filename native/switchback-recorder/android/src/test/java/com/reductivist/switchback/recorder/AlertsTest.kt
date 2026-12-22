package com.reductivist.switchback.recorder

import org.junit.Assert.assertEquals
import org.junit.Test

/** What the lock screen says while the track file refuses new fixes. */
class AlertsTest {

    @Test
    fun aFailingWriteReplacesTheUsualLine() {
        assertEquals("Not saving. Free up space on this phone.", Alerts.recordingText(writeFailing = true, usual = "Hike recording"))
    }

    @Test
    fun aWorkingWriteKeepsTheUsualLine() {
        assertEquals("Hike recording", Alerts.recordingText(writeFailing = false, usual = "Hike recording"))
    }
}
