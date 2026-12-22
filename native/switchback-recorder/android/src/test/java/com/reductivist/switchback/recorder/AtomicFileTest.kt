package com.reductivist.switchback.recorder

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** The recorder's file replace and its torn-line repair on resume. */
class AtomicFileTest {

    private fun dir(): File = Files.createTempDirectory("atomic").toFile().also { it.deleteOnExit() }

    @Test
    fun writeReplacesTheTargetAndLeavesNoTempFile() {
        val d = dir()
        val f = File(d, "a.meta.json")
        f.writeText("old")
        AtomicFile.write(f, "new")
        assertEquals("new", f.readText())
        assertFalse(File(d, "a.meta.json.tmp").exists())
    }

    @Test
    fun aFailedRenameKeepsTheOldFileAndThrows() {
        val d = dir()
        // A non-empty directory in the target's place: rename onto it fails.
        val target = File(d, "x")
        target.mkdir()
        File(target, "keep").writeText("1")
        try {
            AtomicFile.write(target, "new")
            fail("expected an IOException")
        } catch (e: java.io.IOException) {
            assertTrue(target.isDirectory)
            assertTrue(File(target, "keep").exists())
            assertFalse(File(d, "x.tmp").exists())
        }
    }

    @Test
    fun trimLeavesAWholeFileAlone() {
        val f = File(dir(), "t.jsonl")
        f.writeText("{\"t\":1}\n{\"t\":2}\n")
        assertEquals(0L, AtomicFile.trimToLastNewline(f))
        assertEquals("{\"t\":1}\n{\"t\":2}\n", f.readText())
    }

    @Test
    fun trimCutsATornLastLine() {
        val f = File(dir(), "t.jsonl")
        f.writeText("{\"t\":1}\n{\"t\":2}\n{\"t\":3,\"la")
        assertEquals(10L, AtomicFile.trimToLastNewline(f))
        assertEquals("{\"t\":1}\n{\"t\":2}\n", f.readText())
    }

    @Test
    fun trimEmptiesAFileThatHoldsOnlyATornLine() {
        val f = File(dir(), "t.jsonl")
        f.writeText("{\"t\":1,")
        assertEquals(7L, AtomicFile.trimToLastNewline(f))
        assertEquals(0L, f.length())
    }

    @Test
    fun trimFindsANewlineMoreThanOneChunkBack() {
        val f = File(dir(), "t.jsonl")
        val torn = "x".repeat(10_000)
        f.writeText("a\n$torn")
        assertEquals(10_000L, AtomicFile.trimToLastNewline(f))
        assertEquals("a\n", f.readText())
    }

    @Test
    fun trimIgnoresAMissingOrEmptyFile() {
        val d = dir()
        assertEquals(0L, AtomicFile.trimToLastNewline(File(d, "none")))
        val e = File(d, "e")
        e.writeText("")
        assertEquals(0L, AtomicFile.trimToLastNewline(e))
    }

    @Test
    fun anAppendAfterATornLineDoesNotGlueToIt() {
        val f = File(dir(), "h.marks.jsonl")
        f.writeText("{\"name\":\"Waypoint 1\"}\n{\"name\":\"Way")
        AtomicFile.appendLine(f, "{\"name\":\"Waypoint 2\"}")
        assertEquals("{\"name\":\"Waypoint 1\"}\n{\"name\":\"Waypoint 2\"}\n", f.readText())
    }

    @Test
    fun anAppendCreatesAMissingFile() {
        val f = File(dir(), "h.events.jsonl")
        AtomicFile.appendLine(f, "{}")
        assertEquals("{}\n", f.readText())
    }
}
