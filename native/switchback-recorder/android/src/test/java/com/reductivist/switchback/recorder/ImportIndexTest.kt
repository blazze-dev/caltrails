package com.reductivist.switchback.recorder

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Which earlier import makes a picked file a duplicate. */
class ImportIndexTest {

    private val hike = ImportIndex.Entry("i1", "abc:0", track = true)
    private val route = ImportIndex.Entry("r1", "abc:0", track = false)

    @Test
    fun aHikeAlreadyImportedDoesNotBlockTheRoute() {
        assertNull(ImportIndex.find(sequenceOf(hike), "abc:0", asTrack = false))
    }

    @Test
    fun aRouteAlreadyImportedDoesNotBlockTheHike() {
        assertNull(ImportIndex.find(sequenceOf(route), "abc:0", asTrack = true))
    }

    @Test
    fun theSameKindIsADuplicate() {
        assertEquals("i1", ImportIndex.find(sequenceOf(route, hike), "abc:0", asTrack = true))
        assertEquals("r1", ImportIndex.find(sequenceOf(hike, route), "abc:0", asTrack = false))
        assertNull(ImportIndex.find(sequenceOf(hike, route), "abc:1", asTrack = true))
    }
}
