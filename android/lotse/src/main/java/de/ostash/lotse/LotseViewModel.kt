package de.ostash.lotse

import android.app.Application
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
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

/**
 * Ein Vorschlag von Lotse, der auf Wladis „Gut“ wartet. [kind]: whatsapp, mail, anruf oder agent.
 * Bei „agent“ ist [kontakt] der Agent (beleg, akquise, …) und [text] der Auftrag.
 */
data class Pending(
    val kind: String,
    val kontakt: String,
    val text: String,
    val betreff: String = "",
    val matches: List<Contacts.Match> = emptyList(),
    val needContacts: Boolean = false,
    val wichtig: Boolean = false,
)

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
    var recognizerLabel by mutableStateOf(Listener.describe(app))
    var preferGoogle by mutableStateOf(Prefs.preferGoogle(app))
    var voiceLabel by mutableStateOf("Beste deutsche Stimme des Handys")

    // Gesprächsmodus: Lotse hört nach jeder Antwort von selbst wieder zu, auch bei gesperrtem Bildschirm.
    var conversation by mutableStateOf(false)
    var appVisible = true
    private var silentRounds = 0
    private var wakeLock: PowerManager.WakeLock? = null
    private var deferred: Intent? = null
    private val main = Handler(Looper.getMainLooper())

    // Aktualisieren
    var updateText by mutableStateOf<String?>(null)
    var updateInfo by mutableStateOf<UpdateInfo?>(null)
    var updateProgress by mutableIntStateOf(-1)

    private var listener: Listener? = null
    private var speaker: Speaker? = null

    // Stopp-Wort: Während Lotse spricht, hört ein zweites Ohr mit und bricht bei „Stopp“ sofort ab.
    private var barge: Listener? = null
    private var bargeOn = false
    private var speechId = 0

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
            onError = { msg -> partial = ""; if (conversation) handleSilence(msg) else if (msg.isNotBlank()) info = msg },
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

    fun stopSpeaking() { stopBarge(); speechId++; speaker?.stop() }

    /** Liest vor. [then] läuft danach auf dem Hauptthread (auch wenn nichts vorgelesen wird). */
    private fun say(text: String, canInterrupt: Boolean = true, then: () -> Unit = {}) {
        if (!readAloud || text.isBlank()) { then(); return }
        val s = speaker ?: Speaker(ctx, Prefs.voice(ctx)).also { speaker = it }
        val id = ++speechId
        if (conversation && canInterrupt) startBarge()
        s.speak(text) { main.post { if (id == speechId) { stopBarge(); then() } } }
    }

    private fun startBarge() {
        bargeOn = true
        val b = barge ?: Listener(
            ctx,
            onPartial = { checkStop(it) },
            onFinal = { checkStop(it); restartBarge() },
            onError = { restartBarge() },
            onLevel = {},
            onEnd = {},
        ).also { barge = it }
        if (b.available()) b.start() else bargeOn = false
    }

    private fun restartBarge() {
        if (bargeOn) main.postDelayed({ if (bargeOn) barge?.start() }, 300)
    }

    private fun stopBarge() {
        bargeOn = false
        barge?.stop()
    }

    private fun checkStop(text: String) {
        if (!bargeOn || !Commands.isStop(text)) return
        stopBarge()
        speechId++ // die laufende Ansage ist damit „erledigt“, ihr Ende löst nichts mehr aus
        speaker?.stop()
        if (conversation) main.postDelayed({ resumeListening() }, 200)
    }

    // --- Gesprächsmodus ---

    /** Nach einer Antwort wieder zuhören, wenn der Gesprächsmodus an ist. */
    private fun resumeListening() {
        if (conversation && !busy && !listening) startListening()
    }

    fun startConversation() {
        if (conversation) return
        conversation = true
        silentRounds = 0
        runCatching { ConversationService.start(ctx) }
        val pm = ctx.getSystemService(PowerManager::class.java)
        // Prozessor wach halten, höchstens 30 Minuten (Sicherheitsgrenze)
        wakeLock = runCatching { pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "lotse:gespraech").also { it.acquire(30 * 60 * 1000L) } }.getOrNull()
        startListening()
    }

    fun stopConversation() {
        if (!conversation) return
        conversation = false
        stopBarge()
        cancelListening()
        runCatching { ConversationService.stop(ctx) }
        runCatching { wakeLock?.takeIf { it.isHeld }?.release() }
        wakeLock = null
    }

    /** Im Gesprächsmodus nichts verstanden: kurz warten und nochmal zuhören, nach drei Mal aufhören. */
    private fun handleSilence(msg: String) {
        if (msg.isBlank()) return // eigenes Abbrechen, kein Fehler
        silentRounds += 1
        if (silentRounds >= 3) {
            stopConversation()
            reply("Ich höre nicht mehr zu. Tippe auf Gespräch, wenn du weitermachen willst.")
        } else {
            main.postDelayed({ resumeListening() }, 400)
        }
    }

    /** Öffnet eine andere App. Bei gesperrtem Bildschirm geht das nicht: dann erst nach dem Entsperren. */
    private fun launch(intent: Intent, failMessage: String) {
        if (!appVisible) {
            deferred = intent
            val m = "Entsperre das Handy, dann öffne ich es."
            messages += Msg("assistant", m); save(); say(m) { resumeListening() }
            return
        }
        if (runCatching { ctx.startActivity(intent) }.isFailure) info = failMessage
    }

    /** Die App ist wieder sichtbar (zum Beispiel nach dem Entsperren): Aufgeschobenes jetzt öffnen. */
    fun onAppVisible() {
        appVisible = true
        loadNotizen()
        deferred?.let { deferred = null; runCatching { ctx.startActivity(it) } }
    }

    // --- Gespräch ---

    fun send(raw: String) {
        val text = raw.trim()
        if (text.isEmpty() || busy) return
        info = null
        silentRounds = 0
        messages += Msg("user", text)
        save()
        if (conversation && Commands.isGoodbye(text)) {
            val bye = "Tschüss, Wladi."
            messages += Msg("assistant", bye); save()
            say(bye, canInterrupt = false) { stopConversation() }
            return
        }

        // Antwort auf einen offenen Vorschlag: „Gut“ oder „Nein“ versteht die App selbst.
        pending?.let { p ->
            // Bei mehreren Treffern wählt Wladi mit der Stimme: „den zweiten“.
            Commands.pickIndex(text, p.matches.size)?.let { i -> confirm(p, p.matches[i]); return }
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
                var spoken = r.text.ifBlank { "Dazu fällt mir gerade nichts ein." }
                r.actions.firstOrNull { it.type in setOf("whatsapp", "mail", "anruf", "agent_auftrag", "notiz") }?.let { a ->
                    val kind = if (a.type == "agent_auftrag") "agent" else a.type
                    val p = if (kind == "agent" || kind == "notiz") Pending(kind, a.kontakt, a.text, wichtig = a.wichtig) else prepare(kind, a.kontakt, a.text, a.betreff)
                    pending = p
                    spoken += followUp(p)
                    if (kind == "anruf") openCallIfSingle(p)
                }
                reply(spoken)
            } catch (e: Exception) {
                info = if (e is Api.ApiException) e.message else "Keine Verbindung zum Server."
                // Die Frage bleibt im Gespräch; Wladi kann nochmal sprechen.
                if (conversation) say(info ?: "Das hat nicht geklappt.") { resumeListening() }
            } finally {
                busy = false
            }
        }
    }

    private fun reply(text: String) {
        messages += Msg("assistant", text)
        save()
        say(text) { resumeListening() }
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

    // --- WhatsApp, Anruf, E-Mail, Agenten-Auftrag ---

    /** Sucht den Kontakt auf dem Handy (Nummer oder E-Mail). Ohne Berechtigung wird sie erst erfragt. */
    fun prepare(kind: String, kontakt: String, text: String, betreff: String = ""): Pending {
        val granted = ctx.checkSelfPermission(android.Manifest.permission.READ_CONTACTS) == android.content.pm.PackageManager.PERMISSION_GRANTED
        if (!granted) return Pending(kind, kontakt, text, betreff, needContacts = true)
        val found = if (kind == "mail") Contacts.findEmails(ctx, kontakt) else Contacts.find(ctx, kontakt)
        return Pending(kind, kontakt, text, betreff, found)
    }

    /** Was Lotse nach dem Vorschlag noch sagt: Auswahl vorlesen oder melden, dass nichts gefunden wurde. */
    private fun followUp(p: Pending): String = when {
        p.kind == "agent" || p.kind == "notiz" || p.needContacts -> ""
        p.matches.isEmpty() -> if (p.kind == "mail") " Ich finde keine E-Mail-Adresse für ${p.kontakt} in deinen Kontakten." else " Ich finde ${p.kontakt} nicht in deinen Kontakten."
        p.matches.size > 1 -> " Ich habe ${p.matches.size} gefunden: ${Contacts.spokenChoices(p.matches)}. Welchen meinst du?"
        else -> ""
    }

    /** Anruf mit genau einem Treffer: Telefon sofort öffnen. Wählen tut Wladi selbst. */
    private fun openCallIfSingle(p: Pending) {
        val only = p.matches.singleOrNull() ?: return
        openDialer(only.value)
        pending = null
    }

    /** Wird nach der Erlaubnis für die Kontakte aufgerufen. */
    fun contactsGranted() {
        val old = pending ?: return
        val p = prepare(old.kind, old.kontakt, old.text, old.betreff)
        pending = p
        val more = followUp(p)
        if (more.isNotBlank()) { messages += Msg("assistant", more.trim()); save(); say(more) }
        if (p.kind == "anruf") openCallIfSingle(p)
    }

    fun changeText(newText: String) { pending = pending?.copy(text = newText) }

    fun confirm(p: Pending, chosen: Contacts.Match? = null) {
        if (p.kind == "agent") { placeOrder(p); return }
        if (p.kind == "notiz") { saveNotiz(p); return }
        val target = chosen ?: p.matches.singleOrNull()
        if (target == null) {
            val msg = when {
                p.matches.isEmpty() && p.kind == "mail" -> "Ich finde keine E-Mail-Adresse für „${p.kontakt}“ in deinen Kontakten."
                p.matches.isEmpty() -> "Ich finde „${p.kontakt}“ nicht in deinen Kontakten."
                else -> "Welcher Kontakt ist gemeint? Sag zum Beispiel „den zweiten“ oder tippe auf einen Namen."
            }
            info = msg; say(msg)
            return
        }
        when (p.kind) {
            "mail" -> openMail(target.value, p.betreff, p.text)
            "anruf" -> openDialer(target.value)
            else -> openWhatsApp(target.value, p.text)
        }
        pending = null
    }

    /** Nach Wladis „Gut“: Auftrag in den Briefkasten legen. */
    private fun placeOrder(p: Pending) {
        pending = null
        viewModelScope.launch {
            try {
                withContext(Dispatchers.IO) { Api.auftragAblegen(ctx, p.kontakt, p.text) }
                reply("Der Auftrag liegt im Briefkasten.")
            } catch (e: Exception) {
                info = if (e is Api.ApiException) e.message else "Keine Verbindung zum Server."
            }
        }
    }

    // --- Notizen ---

    val notizen = mutableStateListOf<Api.Notiz>()

    /** Nach Wladis „Gut“: Notiz speichern und die Erinnerung stellen. [Pending.kontakt] ist hier die Erinnerungszeit. */
    private fun saveNotiz(p: Pending) {
        pending = null
        viewModelScope.launch {
            try {
                withContext(Dispatchers.IO) { Api.notizSpeichern(ctx, p.text, p.kontakt, p.wichtig) }
                loadNotizen()
                reply(if (p.kontakt.isNotBlank()) "Gemerkt. Ich erinnere dich ${Reminders.nice(p.kontakt)}${if (p.wichtig) ", laut, weil es wichtig ist" else ""}." else "Gemerkt.")
            } catch (e: Exception) {
                info = if (e is Api.ApiException) e.message else "Keine Verbindung zum Server."
            }
        }
    }

    /** Holt die offenen Notizen vom Server und stellt die Erinnerungen neu. */
    fun loadNotizen() {
        if (!setUp) return
        viewModelScope.launch {
            try {
                val list = withContext(Dispatchers.IO) { Api.notizen(ctx).also { Reminders.syncAll(ctx, it) } }
                notizen.clear(); notizen.addAll(list)
            } catch (_: Exception) {
                // Kein Netz: die alten Erinnerungen laufen weiter.
            }
        }
    }

    fun notizErledigt(n: Api.Notiz) {
        notizen.remove(n)
        Reminders.cancel(ctx, n.id)
        viewModelScope.launch {
            try { withContext(Dispatchers.IO) { Api.notizErledigt(ctx, n.id) } } catch (_: Exception) { info = "Das Abhaken hat nicht geklappt. Bitte gleich nochmal." ; loadNotizen() }
        }
    }

    private fun openWhatsApp(number: String, text: String) {
        val uri = Uri.parse(Contacts.whatsappLink(number, text))
        if (!appVisible) { launch(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), "WhatsApp lässt sich nicht öffnen."); return }
        for (pkg in listOf("com.whatsapp", "com.whatsapp.w4b", null)) {
            val intent = Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (pkg != null) intent.setPackage(pkg)
            if (runCatching { ctx.startActivity(intent) }.isSuccess) return
        }
        info = "WhatsApp lässt sich nicht öffnen."
    }

    /** Öffnet das Telefon mit der Nummer. ACTION_DIAL wählt nicht, den grünen Knopf drückt Wladi selbst. */
    private fun openDialer(number: String) {
        val intent = Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + Uri.encode(number.trim()))).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        launch(intent, "Das Telefon lässt sich nicht öffnen.")
    }

    /** Öffnet das Mail-Programm mit dem Entwurf. Senden drückt Wladi dort selbst. */
    private fun openMail(address: String, subject: String, body: String) {
        val intent = Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra(Intent.EXTRA_EMAIL, arrayOf(address))
            .putExtra(Intent.EXTRA_SUBJECT, subject)
            .putExtra(Intent.EXTRA_TEXT, body)
        launch(intent, "Ich finde kein Mail-Programm auf dem Handy.")
    }

    // --- Briefkasten: meldet, wenn ein Agent fertig ist ---

    private val announced = mutableSetOf<Int>()

    /** Alle 30 Sekunden aufgerufen, solange die App offen ist. */
    fun checkBriefkasten() {
        if (!setUp || busy || listening) return
        viewModelScope.launch {
            try {
                val fresh = withContext(Dispatchers.IO) { Api.neueErgebnisse(ctx) }.filter { it.id !in announced }
                if (fresh.isEmpty()) return@launch
                announced += fresh.map { it.id }
                val names = fresh.map { "der ${it.name}" }.distinct().joinToString(" und ").replaceFirstChar { it.uppercase() }
                val verb = if (fresh.all { it.status == "fehler" }) "meldet einen Fehler" else if (fresh.size > 1 || names.contains(" und ")) "haben Ergebnisse" else "ist fertig"
                reply("$names $verb. Soll ich es vorlesen?")
            } catch (_: Exception) {
                // Kein Netz oder Server weg: still bleiben, beim nächsten Mal wieder versuchen.
            }
        }
    }

    // --- Spracherkennung ---

    fun changePreferGoogle(on: Boolean) {
        preferGoogle = on
        Prefs.setPreferGoogle(ctx, on)
        listener?.stop(); listener = null // beim nächsten Sprechen mit der gewählten Erkennung neu anlegen
        recognizerLabel = Listener.describe(ctx)
    }

    // --- Stimme ---

    /** Wählt die nächste deutsche Stimme und spielt eine Hörprobe. */
    fun nextVoice() {
        val s = speaker ?: Speaker(ctx, Prefs.voice(ctx)).also { speaker = it }
        val list = s.germanVoices()
        if (!s.isReady() || list.isEmpty()) { info = "Die Stimmen laden noch. Bitte gleich nochmal."; return }
        val cur = list.indexOfFirst { it.name == s.currentVoiceName() }
        val next = list[(cur + 1).mod(list.size)]
        s.setVoice(next.name)
        Prefs.setVoice(ctx, next.name)
        voiceLabel = "Stimme ${list.indexOf(next) + 1} von ${list.size}"
        s.speak("Hallo Wladi, so klinge ich.")
    }

    fun cancelPending() { pending = null }

    // --- Aktualisieren (wie bei Spur) ---

    fun checkUpdate() {
        updateText = "Suche …"; updateInfo = null; updateProgress = -1
        viewModelScope.launch {
            try {
                val found = withContext(Dispatchers.IO) { Updater.check(ctx) }
                updateInfo = found
                updateText = if (found == null) "Lotse ist aktuell (Version ${Updater.installedName(ctx)})."
                else "Neue Version ${found.versionName} ist da (${(found.sizeBytes / 1_000_000.0).let { "%.1f".format(java.util.Locale.GERMANY, it) }} MB)."
            } catch (e: Exception) {
                updateText = if (e is Api.ApiException && e.code == 404) "Auf dem Server liegt noch keine neue Version." else if (e is Api.ApiException) e.message else "Keine Verbindung zum Server."
            }
        }
    }

    fun installUpdate() {
        if (!Updater.canInstall(ctx)) {
            updateText = "Erlaube Lotse in den Einstellungen, Apps zu installieren. Danach nochmal auf Aktualisieren tippen."
            runCatching { Updater.openInstallPermissionSettings(ctx) }
            return
        }
        updateProgress = 0
        viewModelScope.launch {
            try {
                val file = withContext(Dispatchers.IO) { Updater.download(ctx) { p -> updateProgress = p } }
                updateProgress = -1
                updateText = "Fertig geladen. Tippe auf „Installieren“."
                Updater.install(ctx, file)
            } catch (e: Exception) {
                updateProgress = -1
                updateText = if (e is Api.ApiException) e.message else "Das Laden hat nicht geklappt."
            }
        }
    }

    override fun onCleared() {
        stopConversation()
        listener?.stop(); barge?.stop(); speaker?.shutdown()
        super.onCleared()
    }
}
