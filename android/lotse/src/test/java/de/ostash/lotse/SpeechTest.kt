package de.ostash.lotse

import org.junit.Assert.assertEquals
import org.junit.Test

class SpeechTest {
    @Test fun wladiWirdVladi() {
        assertEquals("Hallo Vladi, alles gut?", forSpeech("Hallo Wladi, alles gut?"))
    }

    @Test fun nurGanzeWoerter() {
        assertEquals("Wladimirstraße", forSpeech("Wladimirstraße"))
        assertEquals("Vladimir", forSpeech("Wladimir"))
    }

    @Test fun mitarbeiterUndFirma() {
        assertEquals("Michailo und Sergij von Ostasch", forSpeech("Mykhaylo und Serhii von Ostash"))
    }

    @Test fun andereTexteBleiben() {
        assertEquals("Pöcking, Vahl und Feichtetstraße", forSpeech("Pöcking, Vahl und Feichtetstraße"))
    }
}

class StoppTest {
    @Test fun stoppWirdErkannt() {
        org.junit.Assert.assertTrue(Commands.isStop("Stopp"))
        org.junit.Assert.assertTrue(Commands.isStop("Stopp, bitte"))
        org.junit.Assert.assertTrue(Commands.isStop("stop"))
    }

    @Test fun langeSaetzeZaehlenNicht() {
        org.junit.Assert.assertFalse(Commands.isStop("Wir haben die Fliesen am Stopp Schild vorbei geliefert"))
        org.junit.Assert.assertFalse(Commands.isStop("Hallo Wladi"))
        org.junit.Assert.assertFalse(Commands.isStop(""))
    }
}
