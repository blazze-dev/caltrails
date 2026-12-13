package com.reductivist.switchback.recorder

import java.io.File
import java.nio.file.Files
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class UserDataFileTest {
    private fun file(): File = File(Files.createTempDirectory("ud").toFile().also { it.deleteOnExit() }, "userdata.json")
    private fun save(f: File, k: String, expect: Int? = null) = UserDataFile.set(f, JSONObject().put("k", k), expect, 1 shl 20, 1L)

    @Test
    fun aMissingDocumentReadsEmptyAndSavesAtRevisionOne() {
        val f = file()
        assertEquals(0, UserDataFile.get(f).getInt("revision"))
        assertFalse(UserDataFile.get(f).has("unreadable"))
        val doc = save(f, "a")
        assertEquals(1, doc.getInt("revision"))
        assertEquals(1, doc.getInt("schema"))
    }

    @Test
    fun aBadFileFallsBackToTheBackupAndKeepsIt() {
        val f = file()
        save(f, "one")
        save(f, "two") // the backup now holds "one"
        f.writeText("{broken")
        assertEquals("one", UserDataFile.get(f).getJSONObject("data").getString("k"))
        save(f, "three")
        assertEquals("one", JSONObject(File(f.parentFile, "userdata.json.bak").readText()).getJSONObject("data").getString("k"))
    }

    @Test
    fun whenBothAreUnreadableASaveRefusesAndLeavesTheFiles() {
        val f = file()
        f.writeText("{broken")
        File(f.parentFile, "userdata.json.bak").writeText("also broken")
        assertTrue(UserDataFile.get(f).optBoolean("unreadable"))
        try {
            save(f, "x")
            fail("expected a refusal")
        } catch (e: TrackLibrary.Refusal) {
            assertEquals("UNREADABLE", e.code)
        }
        assertEquals("{broken", f.readText())
        assertEquals("{broken", File(f.parentFile, "userdata.json.corrupt").readText())
    }

    @Test
    fun aNewerSchemaIsNotOverwritten() {
        val f = file()
        f.writeText("""{"schema":2,"data":{},"revision":3,"savedAt":1}""")
        try {
            save(f, "x")
            fail("expected a refusal")
        } catch (e: TrackLibrary.Refusal) {
            assertEquals("NEWER", e.code)
        }
    }

    @Test
    fun aStaleRevisionConflicts() {
        val f = file()
        save(f, "a")
        try {
            save(f, "b", expect = 0)
            fail("expected a conflict")
        } catch (e: TrackLibrary.Refusal) {
            assertEquals("CONFLICT", e.code)
        }
    }
}
