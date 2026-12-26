package de.ostash.lotse

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** Schlanker Zugriff auf den Lotse-Bereich des Spur-Servers (ohne zusätzliche Bibliotheken). */
object Api {
    class ApiException(val code: Int, message: String) : Exception(message)

    /** Ein Vorschlag von Lotse, den die App erst nach Wladis „Gut“ ausführt. */
    data class Action(val type: String, val kontakt: String, val text: String, val betreff: String = "", val wichtig: Boolean = false)

    /** Ein Agent hat ein Ergebnis im Briefkasten abgelegt. */
    data class AgentDone(val id: Int, val name: String, val status: String)

    data class Reply(val text: String, val actions: List<Action>, val percent: Int)

    /** Prüft Adresse und Schlüssel. Gibt zurück, ob auf dem Server schon ein Anthropic-Schlüssel steht. */
    fun ping(ctx: Context): Boolean = JSONObject(call(ctx, "GET", "/api/lotse/ping", null)).optBoolean("claude", false)

    /** [messages]: Paare aus Rolle („user“ oder „assistant“) und Text, die letzte ist Wladis Frage. */
    fun chat(ctx: Context, messages: List<Pair<String, String>>, project: String, practice: Boolean): Reply {
        val arr = JSONArray()
        for ((role, text) in messages) arr.put(JSONObject().put("role", role).put("content", text))
        val body = JSONObject().put("messages", arr).put("project", project)
        if (practice) body.put("mode", "ueben")
        val res = JSONObject(call(ctx, "POST", "/api/lotse/chat", body))
        val actions = mutableListOf<Action>()
        val list = res.optJSONArray("actions") ?: JSONArray()
        for (i in 0 until list.length()) {
            val a = list.getJSONObject(i)
            actions += Action(a.optString("type"), a.optString("kontakt"), a.optString("text"), a.optString("betreff"), a.optBoolean("wichtig"))
        }
        return Reply(res.optString("reply"), actions, res.optInt("percent", 0))
    }

    /** Legt einen Auftrag in den Briefkasten. Nur nach Wladis „Gut“ aufrufen. */
    fun auftragAblegen(ctx: Context, agent: String, auftrag: String) {
        call(ctx, "POST", "/api/lotse/briefkasten", JSONObject().put("empfaenger", agent).put("auftrag", auftrag))
    }

    /** Eine Notiz an Wladi selbst. [erinnerung] ist Berlin-Zeit „JJJJ-MM-TTTHH:MM“ oder leer. */
    data class Notiz(val id: Int, val text: String, val erinnerung: String, val wichtig: Boolean = false)

    /** Speichert eine Notiz. Nur nach Wladis „Gut“ aufrufen. */
    fun notizSpeichern(ctx: Context, text: String, erinnerung: String, wichtig: Boolean = false): Int =
        JSONObject(call(ctx, "POST", "/api/lotse/notizen", JSONObject().put("text", text).put("erinnerung", erinnerung.ifBlank { JSONObject.NULL }).put("wichtig", wichtig))).optInt("id")

    fun notizen(ctx: Context): List<Notiz> {
        val arr = JSONArray(call(ctx, "GET", "/api/lotse/notizen", null))
        return (0 until arr.length()).map { i ->
            val o = arr.getJSONObject(i)
            Notiz(o.optInt("id"), o.optString("text"), if (o.isNull("erinnerung")) "" else o.optString("erinnerung"), o.optBoolean("wichtig"))
        }
    }

    fun notizErledigt(ctx: Context, id: Int) { call(ctx, "POST", "/api/lotse/notizen/$id/erledigt", JSONObject()) }

    /** Neue, noch nicht vorgelesene Ergebnisse der Agenten. */
    fun neueErgebnisse(ctx: Context): List<AgentDone> {
        val arr = JSONObject(call(ctx, "GET", "/api/lotse/briefkasten", null)).optJSONArray("neu") ?: JSONArray()
        return (0 until arr.length()).map { i ->
            val o = arr.getJSONObject(i)
            AgentDone(o.optInt("id"), o.optString("name"), o.optString("status"))
        }
    }

    /** Neueste Lotse-Version auf dem Server (Version, Größe). */
    fun appVersion(ctx: Context): JSONObject = JSONObject(call(ctx, "GET", "/api/lotse/app-version", null))

    /** Lädt die neue Lotse-App in [target]. [onProgress] bekommt die Prozent (0 bis 100). */
    fun downloadApp(ctx: Context, target: java.io.File, onProgress: (Int) -> Unit = {}) {
        val base = Prefs.serverUrl(ctx)
        if (base.isEmpty()) throw ApiException(0, "Serveradresse fehlt")
        val conn = URL(base + "/api/lotse/app.apk").openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = 15_000
            conn.readTimeout = 60_000
            conn.setRequestProperty("Authorization", "Bearer ${Prefs.key(ctx)}")
            if (conn.responseCode !in 200..299) throw ApiException(conn.responseCode, "Fehler ${conn.responseCode} beim Herunterladen")
            val total = conn.contentLengthLong
            target.parentFile?.mkdirs()
            conn.inputStream.use { input ->
                target.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    var done = 0L
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        done += n
                        if (total > 0) onProgress((done * 100 / total).toInt())
                    }
                }
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun call(ctx: Context, method: String, path: String, body: JSONObject?): String {
        val base = Prefs.serverUrl(ctx)
        if (base.isEmpty()) throw ApiException(0, "Serveradresse fehlt")
        val conn = URL(base + path).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = method
            conn.connectTimeout = 15_000
            conn.readTimeout = 90_000 // Claude darf nachdenken und Werkzeuge nutzen
            conn.setRequestProperty("Authorization", "Bearer ${Prefs.key(ctx)}")
            if (body != null) {
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                conn.doOutput = true
                conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            if (code !in 200..299) {
                val msg = runCatching { JSONObject(text).optString("error") }.getOrDefault("")
                throw ApiException(code, msg.ifBlank { "Fehler $code" })
            }
            return text.ifBlank { "{}" }
        } finally {
            conn.disconnect()
        }
    }
}
