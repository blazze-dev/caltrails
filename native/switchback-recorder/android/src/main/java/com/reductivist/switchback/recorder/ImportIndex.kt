package com.reductivist.switchback.recorder

/** What has been imported before. No Android classes, so the JVM tests run it. */
object ImportIndex {
    /** One earlier import: its id, the piece of the file it came from, and whether it is a hike or a route. */
    data class Entry(val id: String, val key: String?, val track: Boolean)

    /** The earlier import of this piece and of the same kind: a hike never stands in for a route, nor a route for a hike. */
    fun find(entries: Sequence<Entry>, key: String, asTrack: Boolean): String? =
        entries.firstOrNull { it.track == asTrack && it.key == key }?.id
}
