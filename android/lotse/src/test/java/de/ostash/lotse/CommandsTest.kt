package de.ostash.lotse

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CommandsTest {
    @Test fun jaUndGut() {
        assertTrue(Commands.isYes("Gut"))
        assertTrue(Commands.isYes("Ja, gut so."))
        assertTrue(Commands.isYes("passt"))
        assertTrue(Commands.isYes("Okay"))
    }

    @Test fun jaMitEinschraenkungIstKeinJa() {
        assertFalse(Commands.isYes("Ja aber ändere das Wort"))
        assertFalse(Commands.isYes("Gut, schreib noch dazu dass wir Material mitbringen"))
        assertFalse(Commands.isYes("nicht gut"))
        assertFalse(Commands.isYes(""))
    }

    @Test fun nein() {
        assertTrue(Commands.isNo("Nein"))
        assertTrue(Commands.isNo("nicht senden"))
        assertFalse(Commands.isNo("Gut"))
    }

    @Test fun projektWechseln() {
        val p = Prefs.PROJECTS
        assertEquals("Webseite", Commands.projectSwitch("Wechsel zu Webseite", p))
        assertEquals("Spur und Lotse", Commands.projectSwitch("geh zu Spur", p))
        assertEquals("Baustellen", Commands.projectSwitch("Projekt Baustellen", p))
        assertEquals("Büro und Buchführung", Commands.projectSwitch("wechsle zum Büro", p))
        assertEquals("Zentrale", Commands.projectSwitch("wechsel zurück zur Zentrale", p))
        assertNull(Commands.projectSwitch("Wie spät ist es", p))
        assertNull(Commands.projectSwitch("Wechsel zu Unsinn", p))
    }
}
