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

    private val ORDINALS = mapOf(
        "erste" to 0, "ersten" to 0, "erster" to 0, "eins" to 0, "1" to 0,
        "zweite" to 1, "zweiten" to 1, "zweiter" to 1, "zwei" to 1, "zwo" to 1, "2" to 1,
        "dritte" to 2, "dritten" to 2, "dritter" to 2, "drei" to 2, "3" to 2,
        "vierte" to 3, "vierten" to 3, "vierter" to 3, "vier" to 3, "4" to 3,
        "fünfte" to 4, "fünften" to 4, "fünfter" to 4, "fünf" to 4, "5" to 4,
        "letzte" to -1, "letzten" to -1, "letzter" to -1,
    )

    /** „Den zweiten“, „Nummer drei“, „die letzte“ → Platz in der Liste (ab 0) oder null. */
    fun pickIndex(t: String, size: Int): Int? {
        val w = words(t)
        if (w.isEmpty() || w.size > 5 || size < 2) return null
        for (word in w) {
            val i = ORDINALS[word] ?: continue
            val idx = if (i < 0) size - 1 else i
            return idx.takeIf { it in 0 until size }
        }
        return null
    }

    /** „Stopp“ mitten in Lotses Antwort. Nur ganz kurze Sätze zählen, damit Lotse sich nicht selbst unterbricht. */
    fun isStop(t: String): Boolean {
        val w = words(t)
        return w.isNotEmpty() && w.size <= 4 && w.any { it == "stopp" || it == "stop" }
    }

    private val BYE = setOf("tschüss", "tschüs", "tschau", "ciao", "bye", "beenden", "ende", "feierabend")

    /** „Tschüss“, „Gespräch beenden“ … beendet den Gesprächsmodus. Nur kurze Sätze zählen. */
    fun isGoodbye(t: String): Boolean {
        val w = words(t)
        if (w.isEmpty() || w.size > 4) return false
        if (w.any { it == "nicht" || it == "kein" }) return false
        return w.any { it in BYE } || (w.contains("auf") && w.contains("wiedersehen"))
    }
}
