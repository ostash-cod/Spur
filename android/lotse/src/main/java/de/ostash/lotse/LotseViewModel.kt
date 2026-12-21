package de.ostash.lotse

import android.app.Application
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

data class Msg(val role: String, val text: String)

/** Ein Vorschlag von Lotse, der auf Wladis „Gut“ wartet. */
data class Pending(val kontakt: String, val text: String, val matches: List<Contacts.Match> = emptyList(), val needContacts: Boolean = false)

class LotseViewModel(app: Application) : AndroidViewModel(app) {
    private val ctx get() = getApplication<Application>()

    val messages = mutableStateListOf<Msg>()
    var project by mutableStateOf(Prefs.project(app))
    var percent by mutableIntStateOf(Prefs.percent(app))
    var busy by mutableStateOf(false)
    var listening by mutableStateOf(false)
    var level by mutableFloatStateOf(0f)
    var partial by mutableStateOf("")
    var info by mutableStateOf<String?>(null)
    var pending by mutableStateOf<Pending?>(null)
    var readAloud by mutableStateOf(Prefs.readAloud(app))
    var practice by mutableStateOf(Prefs.practice(app))
    var setUp by mutableStateOf(Prefs.isSetUp(app))

    private var listener: Listener? = null
    private var speaker: Speaker? = null

    init {
        runCatching {
            val arr = JSONArray(Prefs.chatJson(app))
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                messages += Msg(o.getString("role"), o.getString("text"))
            }
        }
    }

    // --- Sprache ---

    fun startListening() {
        stopSpeaking()
        val l = listener ?: Listener(
            ctx,
            onPartial = { partial = it },
            onFinal = { text -> partial = ""; send(text) },
            onError = { msg -> partial = ""; if (msg.isNotBlank()) info = msg },
            onLevel = { level = it },
            onEnd = { listening = false; level = 0f },
        ).also { listener = it }
        if (!l.available()) { info = "Auf diesem Handy gibt es keine Spracherkennung."; return }
        info = null
        partial = ""
        listening = true
        l.start()
    }

    /** Fertig gesprochen (zweiter Tipp auf den Knopf). */
    fun finishListening() { listener?.finish() }

    fun cancelListening() { listener?.stop(); listening = false; level = 0f; partial = "" }

    fun stopSpeaking() { speaker?.stop() }

    private fun say(text: String) {
        if (!readAloud || text.isBlank()) return
        val s = speaker ?: Speaker(ctx).also { speaker = it }
        s.speak(text)
    }

    // --- Gespräch ---

    fun send(raw: String) {
        val text = raw.trim()
        if (text.isEmpty() || busy) return
        info = null
        messages += Msg("user", text)
        save()

        // Antwort auf einen offenen Vorschlag: „Gut“ oder „Nein“ versteht die App selbst.
        pending?.let { p ->
            if (Commands.isYes(text)) { confirm(p); return }
            if (Commands.isNo(text)) { pending = null; reply("Okay, ich schicke nichts."); return }
        }
        Commands.projectSwitch(text, Prefs.PROJECTS)?.let { chooseProject(it); reply("Ich bin jetzt bei $it."); return }

        busy = true
        // Lotse bekommt das ganze Gespräch (der Server speichert es nicht).
        val history = messages.map { it.role to it.text }
        val proj = project
        val practiceMode = practice
        viewModelScope.launch {
            try {
                val r = withContext(Dispatchers.IO) { Api.chat(ctx, history, proj, practiceMode) }
                percent = r.percent
                Prefs.setPercent(ctx, r.percent)
                r.actions.firstOrNull { it.type == "whatsapp" }?.let { a -> pending = prepare(a.kontakt, a.text) }
                reply(r.text.ifBlank { "Dazu fällt mir gerade nichts ein." })
            } catch (e: Exception) {
                info = if (e is Api.ApiException) e.message else "Keine Verbindung zum Server."
                // Die Frage bleibt im Gespräch; Wladi kann nochmal sprechen.
            } finally {
                busy = false
            }
        }
    }

    private fun reply(text: String) {
        messages += Msg("assistant", text)
        save()
        say(text)
    }

    private fun save() {
        val arr = JSONArray()
        for (m in messages) arr.put(JSONObject().put("role", m.role).put("text", m.text))
        Prefs.setChatJson(ctx, arr.toString())
    }

    /** Neuer Lotse: frisches Gespräch. (Zusammenfassung und Archiv im Drive kommen im nächsten Paket.) */
    fun newLotse() {
        stopSpeaking(); cancelListening()
        messages.clear(); pending = null; percent = 0; info = null
        Prefs.setPercent(ctx, 0)
        save()
    }

    fun chooseProject(p: String) { project = p; Prefs.setProject(ctx, p) }
    fun changeReadAloud(on: Boolean) { readAloud = on; Prefs.setReadAloud(ctx, on); if (!on) stopSpeaking() }
    fun changePractice(on: Boolean) { practice = on; Prefs.setPractice(ctx, on) }

    fun saveSetup(server: String, key: String) {
        Prefs.setServerUrl(ctx, server)
        Prefs.setKey(ctx, key)
        setUp = Prefs.isSetUp(ctx)
        info = null
    }

    fun testSetup() {
        viewModelScope.launch {
            info = try {
                val hasClaude = withContext(Dispatchers.IO) { Api.ping(ctx) }
                if (hasClaude) "Verbindung klappt." else "Verbindung klappt, aber auf dem Server fehlt noch der Anthropic-Schlüssel."
            } catch (e: Exception) {
                if (e is Api.ApiException) e.message else "Keine Verbindung zum Server."
            }
        }
    }

    // --- WhatsApp ---

    /** Sucht den Kontakt auf dem Handy. Ohne Berechtigung wird sie erst erfragt. */
    fun prepare(kontakt: String, text: String): Pending {
        val granted = ctx.checkSelfPermission(android.Manifest.permission.READ_CONTACTS) == android.content.pm.PackageManager.PERMISSION_GRANTED
        if (!granted) return Pending(kontakt, text, needContacts = true)
        return Pending(kontakt, text, Contacts.find(ctx, kontakt))
    }

    /** Wird nach der Erlaubnis für die Kontakte aufgerufen. */
    fun contactsGranted() {
        pending?.let { pending = prepare(it.kontakt, it.text) }
    }

    fun changeText(newText: String) { pending = pending?.copy(text = newText) }

    fun confirm(p: Pending, chosen: Contacts.Match? = null) {
        val target = chosen ?: p.matches.singleOrNull()
        if (target == null) {
            val msg = if (p.matches.isEmpty()) "Ich finde „${p.kontakt}“ nicht in deinen Kontakten." else "Welcher Kontakt ist gemeint? Tippe auf einen Namen."
            info = msg; say(msg)
            return
        }
        openWhatsApp(target.number, p.text)
        pending = null
    }

    private fun openWhatsApp(number: String, text: String) {
        val uri = Uri.parse(Contacts.whatsappLink(number, text))
        for (pkg in listOf("com.whatsapp", "com.whatsapp.w4b", null)) {
            val intent = Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (pkg != null) intent.setPackage(pkg)
            if (runCatching { ctx.startActivity(intent) }.isSuccess) return
        }
        info = "WhatsApp lässt sich nicht öffnen."
    }

    fun cancelPending() { pending = null }

    override fun onCleared() {
        listener?.stop(); speaker?.shutdown()
        super.onCleared()
    }
}
