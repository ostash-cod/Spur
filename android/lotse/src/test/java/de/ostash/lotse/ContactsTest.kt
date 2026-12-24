package de.ostash.lotse

import org.junit.Assert.assertEquals
import org.junit.Test

class ContactsTest {
    @Test fun nummernFuerWhatsapp() {
        assertEquals("491762379073", Contacts.whatsappNumber("0176 2379073"))
        assertEquals("491762379073", Contacts.whatsappNumber("+49 176 2379073"))
        assertEquals("491762379073", Contacts.whatsappNumber("0049-176-2379073"))
        assertEquals("43660123456", Contacts.whatsappNumber("+43 660 123456"))
    }

    @Test fun linkMitText() {
        assertEquals(
            "https://wa.me/491762379073?text=Wir%20sind%20in%202%20Stunden%20da.%20Gr%C3%BC%C3%9Fe",
            Contacts.whatsappLink("0176 2379073", "Wir sind in 2 Stunden da. Grüße"),
        )
    }

    @Test fun suchwoerter() {
        assertEquals(listOf("Herr Bauer", "Bauer"), Contacts.queries("Herr Bauer"))
        assertEquals(listOf("Frau Polack Pöcking", "Polack Pöcking", "Pöcking", "Polack"), Contacts.queries("Frau Polack Pöcking"))
        assertEquals(emptyList<String>(), Contacts.queries("  "))
    }
}

class ContactsMailTest {
    @Test fun mailAdressen() {
        assertEquals(true, Contacts.looksLikeEmail("bauer@architekt.de"))
        assertEquals(false, Contacts.looksLikeEmail("bauer@"))
        assertEquals(false, Contacts.looksLikeEmail("kein mail"))
    }

    @Test fun vorlesenDerAuswahl() {
        val m = listOf(Contacts.Match("Herr Bauer", "0176 111111"), Contacts.Match("Bauer Architekten", "089 222222"))
        assertEquals("1, Herr Bauer. 2, Bauer Architekten", Contacts.spokenChoices(m))
        val same = listOf(Contacts.Match("Bauer", "0176 111111"), Contacts.Match("bauer", "089 222222"))
        assertEquals("1, Bauer mit Endung 1111. 2, bauer mit Endung 2222", Contacts.spokenChoices(same))
    }
}
