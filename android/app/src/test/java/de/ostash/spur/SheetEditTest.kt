package de.ostash.spur

import androidx.compose.runtime.mutableStateListOf
import org.junit.Assert.assertEquals
import org.junit.Test

class SheetEditTest {
    private val m = 60_000L
    private fun t(min: Int) = min * m

    private fun day() = mutableStateListOf(
        SheetLine("travel", "Fahrt", null, t(0), t(30), null),
        SheetLine("work", "Lager", 1L, t(30), t(60), null),
        SheetLine("travel", "Fahrt", null, t(60), t(190), null),
        SheetLine("work", "Firma", 2L, t(190), t(220), null),
    )

    @Test fun langeFahrtWirdInDreiTeileGeteilt() {
        val l = day()
        l.overwriteRange(t(90), t(160), "work", "Marc, Berg", 7L, "privat")
        assertEquals(listOf("Fahrt", "Lager", "Fahrt", "Marc, Berg", "Fahrt", "Firma"), l.map { it.label })
        assertEquals(listOf(0L, 30L, 60L, 90L, 160L, 190L).map { t(it.toInt()) }, l.map { it.from })
        assertEquals(l.map { it.to }.dropLast(1), l.map { it.from }.drop(1)) // keine Lücken, keine Überlappung
        assertEquals(t(220), l.last().to)
    }

    @Test fun ganzeZeileWirdUmbenannt() {
        val l = day()
        l.overwriteRange(t(60), t(190), "work", "Marc, Berg", 7L, "privat")
        assertEquals(listOf("Fahrt", "Lager", "Marc, Berg", "Firma"), l.map { it.label })
        assertEquals(7L, l[2].siteId)
    }

    @Test fun zeitraumUeberMehrereZeilen() {
        val l = day()
        l.overwriteRange(t(45), t(200), "break", "Pause", null, "privat")
        assertEquals(listOf("Fahrt", "Lager", "Pause", "Firma"), l.map { it.label })
        assertEquals(t(45), l[2].from); assertEquals(t(200), l[2].to)
        assertEquals(t(45), l[1].to); assertEquals(t(200), l[3].from)
    }

    @Test fun ausserhalbDesTagesWirdBegrenzt() {
        val l = day()
        l.overwriteRange(t(-20), t(10), "work", "X", 9L, "privat")
        assertEquals(t(0), l.first().from)
        assertEquals(t(220), l.last().to)
    }
}
