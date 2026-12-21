package de.ostash.lotse

/** Kurze Sprachbefehle, die die App selbst versteht (ohne Claude): Ja und Nein zu einem Vorschlag, Projekt wechseln. */
object Commands {
    private fun words(t: String): List<String> =
        t.lowercase().replace(Regex("[^\\p{L}\\p{N}ß ]"), " ").split(Regex("\\s+")).filter { it.isNotEmpty() }

    private val YES = setOf("ja", "gut", "okay", "ok", "passt", "genau", "richtig", "klar", "senden", "schick", "schicken", "super", "perfekt")
    private val NO = setOf("nein", "nicht", "abbrechen", "stopp", "stop", "lass", "vergiss", "falsch")

    /** „Gut“, „Ja gut so“, „Passt“ … Kurz und ohne Einschränkung wie „aber“ oder „ändere“. */
    fun isYes(t: String): Boolean {
        val w = words(t)
        if (w.isEmpty() || w.size > 4) return false
        if (w.any { it in NO || it == "aber" || it.startsWith("änder") || it == "noch" }) return false
        return w.first() in YES
    }

    fun isNo(t: String): Boolean {
        val w = words(t)
        return w.isNotEmpty() && w.size <= 4 && w.any { it in NO }
    }

    /** „Wechsel zu Webseite“, „geh zu Spur“, „Projekt Baustellen“ → Name aus [projects] oder null. */
    fun projectSwitch(t: String, projects: List<String>): String? {
        val w = words(t)
        if (w.size < 2 || w.size > 8) return null
        val trigger = w.first() in setOf("wechsel", "wechsle", "wechseln", "gehe", "geh", "projekt", "öffne", "zeig", "zeige") ||
            (w.first() == "ins" || w.first() == "in")
        if (!trigger) return null
        val target = w.drop(1).filter { it !in setOf("zu", "zum", "zur", "nach", "auf", "ins", "in", "das", "den", "die", "projekt") }
        if (target.isEmpty()) return null
        for (p in projects) {
            val tokens = words(p).filter { it.length >= 4 || it == "spur" }
            if (tokens.any { tk -> target.any { it == tk || it.startsWith(tk.take(5)) && tk.length >= 5 } }) return p
        }
        return null
    }
}
