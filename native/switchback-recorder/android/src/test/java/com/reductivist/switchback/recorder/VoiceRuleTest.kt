package com.reductivist.switchback.recorder

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Spoken updates are off until the hiker turns them on. */
class VoiceRuleTest {

    @Test
    fun aNewInstallIsQuiet() {
        assertFalse(VoiceRule.resolve(option = null, metaVoice = null, metaRev = 0, storedVoice = null))
    }

    @Test
    fun aHikeResumedFromBeforeTheUpdateIsQuiet() {
        assertFalse(VoiceRule.resolve(option = null, metaVoice = true, metaRev = 0, storedVoice = null))
    }

    @Test
    fun aChoiceMadeAfterTheUpdateIsKept() {
        assertTrue(VoiceRule.resolve(option = null, metaVoice = true, metaRev = VoiceRule.REV, storedVoice = null))
        assertTrue(VoiceRule.resolve(option = null, metaVoice = null, metaRev = 0, storedVoice = true))
        assertTrue(VoiceRule.resolve(option = true, metaVoice = false, metaRev = VoiceRule.REV, storedVoice = false))
        assertFalse(VoiceRule.resolve(option = false, metaVoice = true, metaRev = VoiceRule.REV, storedVoice = true))
    }
}
