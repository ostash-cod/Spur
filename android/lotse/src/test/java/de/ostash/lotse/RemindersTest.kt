package de.ostash.lotse

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RemindersTest {
    @Test fun zeitWirdBerlinZeit() {
        // 26.12.2026 07:00 in Berlin (Winterzeit, UTC+1) = 06:00 UTC
        assertEquals(java.time.Instant.parse("2026-12-26T06:00:00Z").toEpochMilli(), Reminders.millisOf("2026-12-26T07:00"))
    }

    @Test fun sommerzeitStimmt() {
        assertEquals(java.time.Instant.parse("2026-07-01T05:00:00Z").toEpochMilli(), Reminders.millisOf("2026-07-01T07:00"))
    }

    @Test fun kaputteZeitIstNull() {
        assertNull(Reminders.millisOf("morgen um 7"))
        assertNull(Reminders.millisOf(""))
    }

    @Test fun schoeneAnzeige() {
        assertEquals("26.12. um 07:00", Reminders.nice("2026-12-26T07:00"))
        assertEquals("kaputt", Reminders.nice("kaputt"))
    }
}
