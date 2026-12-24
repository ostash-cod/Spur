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

class CommandsAuswahlTest {
    @Test fun denZweiten() {
        assertEquals(1, Commands.pickIndex("den zweiten", 3))
        assertEquals(0, Commands.pickIndex("Nummer eins", 3))
        assertEquals(2, Commands.pickIndex("die dritte bitte", 3))
        assertEquals(1, Commands.pickIndex("2", 2))
        assertEquals(2, Commands.pickIndex("den letzten", 3))
    }

    @Test fun auswahlAusserhalbOderKeineAuswahl() {
        assertNull(Commands.pickIndex("den dritten", 2))
        assertNull(Commands.pickIndex("Gut", 3))
        assertNull(Commands.pickIndex("den zweiten", 1))
        assertNull(Commands.pickIndex("ich glaube der zweite war es nicht so wirklich", 3))
    }
}

class CommandsEndeTest {
    @Test fun tschuess() {
        assertTrue(Commands.isGoodbye("Tschüss"))
        assertTrue(Commands.isGoodbye("Tschüss Lotse"))
        assertTrue(Commands.isGoodbye("Gespräch beenden"))
        assertTrue(Commands.isGoodbye("Auf Wiedersehen"))
    }

    @Test fun keinAbschied() {
        assertFalse(Commands.isGoodbye("Schreib Herrn Bauer, dass ich nicht beende was ich begonnen habe"))
        assertFalse(Commands.isGoodbye("Ruf Herrn Bauer an"))
        assertFalse(Commands.isGoodbye("nicht beenden"))
        assertFalse(Commands.isGoodbye(""))
    }
}
