package app.ytvr.extension

import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * The stream-URL cache's expiry policy, held to the behaviour measured on the device: googlevideo
 * accepts the first read of a spoofed URL and refuses later range requests on it (measured
 * 2026-12-14, seek -> 403 storm on a freshly-fetched stream; the same storm on 2026-11-22
 * recovered only after a fresh `/player` fetch). `SpoofStreams.urlCacheExpired` decides whether
 * the cached streaming data must be re-fetched before it is re-assigned to a prepare.
 *
 * The boundary semantics are deliberate: an entry fetched exactly `MAX_URL_AGE_MS` ago is still
 * trusted (`>` not `>=`), and an entry with no timestamp at all stays -- the timestamp is only
 * ever missing for a legacy cache left by an older build, and re-fetching on it would add a
 * spurious startup request.
 */
class SpoofStreamsUrlCacheTest {

    private val now = 1_000_000L

    @Test
    fun `an entry with no timestamp never expires`() {
        assertFalse(SpoofStreams.urlCacheExpired(now, null))
    }

    @Test
    fun `a fresh entry is kept`() {
        assertFalse(SpoofStreams.urlCacheExpired(now, now - 1_000L))
    }

    @Test
    fun `an entry fetched exactly at the threshold is still trusted`() {
        assertFalse(SpoofStreams.urlCacheExpired(now, now - SpoofStreams.MAX_URL_AGE_MS))
    }

    @Test
    fun `an entry one millisecond past the threshold is re-fetched`() {
        assertTrue(SpoofStreams.urlCacheExpired(now, now - SpoofStreams.MAX_URL_AGE_MS - 1L))
    }

    @Test
    fun `a far-past entry is re-fetched`() {
        assertTrue(SpoofStreams.urlCacheExpired(now, now - SpoofStreams.MAX_URL_AGE_MS * 10L))
    }

    @Test
    fun `the threshold is minutes not hours - a refetch must stay affordable`() {
        // One unauthenticated /player request per threshold of continuous playback: keep it
        // small enough to recover a seek quickly, large enough not to hammer the endpoint.
        assertTrue(
            SpoofStreams.MAX_URL_AGE_MS in 60_000L..600_000L,
            "MAX_URL_AGE_MS = ${SpoofStreams.MAX_URL_AGE_MS}: outside the 1-10 minute band",
        )
    }
}
