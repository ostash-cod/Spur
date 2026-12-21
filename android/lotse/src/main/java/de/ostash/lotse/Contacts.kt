package de.ostash.lotse

import android.content.Context
import android.provider.ContactsContract

/** Kontakte suchen und WhatsApp-Links bauen. Lotse liest die Kontakte nur auf Wladis Handy, nichts geht an den Server. */
object Contacts {
    data class Match(val name: String, val number: String)

    private val TITLES = setOf("herr", "herrn", "frau", "dr", "dr.", "prof", "prof.", "familie", "fam")

    /** Suchwörter in der Reihenfolge, in der sie probiert werden: ganzer Name, ohne Anrede, dann einzelne Wörter. */
    fun queries(spoken: String): List<String> {
        val words = spoken.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (words.isEmpty()) return emptyList()
        val noTitle = words.filter { it.lowercase() !in TITLES }
        val out = linkedSetOf(words.joinToString(" "))
        if (noTitle.isNotEmpty()) out += noTitle.joinToString(" ")
        for (w in noTitle.sortedByDescending { it.length }) if (w.length >= 3) out += w
        return out.toList()
    }

    /** Alle Treffer zum gesprochenen Namen (höchstens 5). Braucht die Berechtigung READ_CONTACTS. */
    fun find(ctx: Context, spoken: String): List<Match> {
        for (q in queries(spoken)) {
            val found = lookup(ctx, q)
            if (found.isNotEmpty()) return found
        }
        return emptyList()
    }

    private fun lookup(ctx: Context, part: String): List<Match> {
        val res = mutableListOf<Triple<String, String, Int>>()
        val cols = arrayOf(
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
            ContactsContract.CommonDataKinds.Phone.NUMBER,
            ContactsContract.CommonDataKinds.Phone.TYPE,
        )
        ctx.contentResolver.query(
            ContactsContract.CommonDataKinds.Phone.CONTENT_URI, cols,
            "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} LIKE ?", arrayOf("%$part%"), null,
        )?.use { c ->
            while (c.moveToNext()) {
                res += Triple(c.getString(0) ?: "", c.getString(1) ?: "", c.getInt(2))
            }
        }
        // Handynummern zuerst, dann nach Name; gleiche Nummern nur einmal
        return res.sortedWith(compareBy({ it.third != ContactsContract.CommonDataKinds.Phone.TYPE_MOBILE }, { it.first.lowercase() }))
            .distinctBy { whatsappNumber(it.second) }
            .map { Match(it.first, it.second) }
            .take(5)
    }

    /** Nummer für wa.me: nur Ziffern, mit Landesvorwahl. 0176… wird 49176…, +49… und 0049… werden 49… */
    fun whatsappNumber(raw: String): String {
        var s = raw.trim().filter { it.isDigit() || it == '+' }
        if (s.startsWith("+")) s = s.drop(1)
        else if (s.startsWith("00")) s = s.drop(2)
        else if (s.startsWith("0")) s = "49" + s.drop(1)
        return s.filter { it.isDigit() }
    }

    fun whatsappLink(number: String, text: String): String =
        "https://wa.me/${whatsappNumber(number)}?text=${java.net.URLEncoder.encode(text, "UTF-8").replace("+", "%20")}"
}
