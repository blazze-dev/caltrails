package com.reductivist.switchback.recorder

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PositionPickTest {
    @Test
    fun theFirstFixIsTaken() {
        assertTrue(PositionPick.take(null, null, null, 1_000, 50f, "fused"))
    }

    @Test
    fun theMoreAccurateFreshFixWinsAcrossSources() {
        assertFalse(PositionPick.take(10_000, 8f, "gps", 11_000, 40f, "fused"))
        assertTrue(PositionPick.take(10_000, 40f, "fused", 11_000, 8f, "gps"))
        assertFalse(PositionPick.take(10_000, 40f, "fused", 11_000, null, "gps"))
    }

    @Test
    fun aNewerFixReplacesItsOwnSourceOrAnOldOne() {
        assertTrue(PositionPick.take(10_000, 8f, "fused", 11_000, 40f, "fused"))
        assertTrue(PositionPick.take(10_000, 8f, "gps", 14_000, 40f, "fused"))
        assertFalse(PositionPick.take(10_000, 40f, "fused", 9_000, 5f, "gps"))
    }
}
