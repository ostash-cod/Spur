package de.ostash.lotse

import android.content.Context

/** Kleine Ablage auf dem Handy: Serveradresse, Lotse-Schlüssel, Projekt, Schalter und das aktuelle Gespräch. */
object Prefs {
    const val DEFAULT_SERVER = "https://178-105-41-58.sslip.io"
    val PROJECTS = listOf("Zentrale", "Baustellen", "Spur und Lotse", "Büro und Buchführung", "Akquise", "Webseite")

    private fun sp(c: Context) = c.getSharedPreferences("lotse", Context.MODE_PRIVATE)

    fun serverUrl(c: Context): String = sp(c).getString("server", DEFAULT_SERVER) ?: DEFAULT_SERVER

    fun setServerUrl(c: Context, raw: String) {
        var url = raw.trim().trimEnd('/')
        if (url.isNotEmpty() && !url.startsWith("http://") && !url.startsWith("https://")) url = "https://$url"
        sp(c).edit().putString("server", url).apply()
    }

    fun key(c: Context): String = sp(c).getString("key", "") ?: ""
    fun setKey(c: Context, k: String) { sp(c).edit().putString("key", k.trim()).apply() }

    fun project(c: Context): String = sp(c).getString("project", PROJECTS[0]) ?: PROJECTS[0]
    fun setProject(c: Context, p: String) { sp(c).edit().putString("project", p).apply() }

    fun readAloud(c: Context): Boolean = sp(c).getBoolean("read_aloud", true)
    fun setReadAloud(c: Context, on: Boolean) { sp(c).edit().putBoolean("read_aloud", on).apply() }

    /** Deutsch-Übungsmodus: Lotse korrigiert Wladi und nennt bessere Formulierungen. */
    fun practice(c: Context): Boolean = sp(c).getBoolean("practice", false)
    fun setPractice(c: Context, on: Boolean) { sp(c).edit().putBoolean("practice", on).apply() }

    /** Name der gewählten Vorlese-Stimme (leer = beste deutsche Stimme des Handys). */
    fun voice(c: Context): String = sp(c).getString("voice", "") ?: ""
    fun setVoice(c: Context, name: String) { sp(c).edit().putString("voice", name).apply() }

    /** Google-Spracherkennung bevorzugen (falls auf dem Handy vorhanden), statt der Standard-Erkennung des Handys. */
    fun preferGoogle(c: Context): Boolean = sp(c).getBoolean("prefer_google", false)
    fun setPreferGoogle(c: Context, on: Boolean) { sp(c).edit().putBoolean("prefer_google", on).apply() }

    fun chatJson(c: Context): String = sp(c).getString("chat", "[]") ?: "[]"
    fun setChatJson(c: Context, json: String) { sp(c).edit().putString("chat", json).apply() }
    fun percent(c: Context): Int = sp(c).getInt("percent", 0)
    fun setPercent(c: Context, p: Int) { sp(c).edit().putInt("percent", p).apply() }

    fun isSetUp(c: Context): Boolean = serverUrl(c).isNotEmpty() && key(c).isNotEmpty()
}
