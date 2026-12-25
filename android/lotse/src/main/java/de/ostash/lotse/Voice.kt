package de.ostash.lotse

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale

/** Sprache zu Text über Android (ohne Extra-Kosten). Muss im Hauptthread benutzt werden. */
class Listener(
    private val ctx: Context,
    private val onPartial: (String) -> Unit,
    private val onFinal: (String) -> Unit,
    private val onError: (String) -> Unit,
    private val onLevel: (Float) -> Unit,
    private val onEnd: () -> Unit,
) {
    private var rec: SpeechRecognizer? = null

    fun available(): Boolean = SpeechRecognizer.isRecognitionAvailable(ctx)

    companion object {
        private const val GOOGLE_PKG = "com.google.android.googlequicksearchbox"
        private const val GOOGLE_SERVICE = "com.google.android.voicesearch.serviceapi.GoogleRecognitionService"

        /** Namen und Fachwörter, die die Erkennung bevorzugen soll (ab Android 13). */
        val BIAS = arrayListOf(
            "Micha", "Sergi", "Mykhaylo", "Serhii", "Wladi", "Lotse", "Spur", "Vahl", "Feichtetstraße", "Pöcking",
            "Bauer", "Lexware", "MyHammer", "Fliesen", "Trockenbau", "Estrich", "Silikon", "Stundennachweis", "Briefkasten",
        )

        private fun services(ctx: Context) =
            ctx.packageManager.queryIntentServices(Intent(RecognitionService.SERVICE_INTERFACE), 0).map { it.serviceInfo.packageName to it.serviceInfo.name }

        /** Ist die Google-Erkennung auf dem Handy installiert? */
        fun googleAvailable(ctx: Context): Boolean = services(ctx).any { it.first == GOOGLE_PKG }

        private fun friendly(pkg: String): String = when {
            pkg == GOOGLE_PKG || pkg.contains("google") -> "Google"
            pkg.contains("samsung") || pkg.contains("bixby") -> "Samsung"
            else -> pkg
        }

        /** Für die Einstellungen: welche Spracherkennung läuft. */
        fun describe(ctx: Context): String {
            val all = services(ctx).map { friendly(it.first) }.distinct()
            val chosen = if (Prefs.preferGoogle(ctx) && googleAvailable(ctx)) "Google (von dir gewählt)" else {
                val def = runCatching { android.provider.Settings.Secure.getString(ctx.contentResolver, "voice_recognition_service") }.getOrNull()
                    ?.substringBefore('/')?.takeIf { it.isNotBlank() }?.let { friendly(it) }
                (def ?: "Standard des Handys") + " (Standard)"
            }
            return "Läuft: $chosen. Auf dem Handy vorhanden: ${if (all.isEmpty()) "keine" else all.joinToString(", ")}."
        }
    }

    fun start() {
        stop()
        val google = Prefs.preferGoogle(ctx) && googleAvailable(ctx)
        val r = if (google) SpeechRecognizer.createSpeechRecognizer(ctx, ComponentName(GOOGLE_PKG, GOOGLE_SERVICE)) else SpeechRecognizer.createSpeechRecognizer(ctx)
        rec = r
        r.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) { onLevel(((rmsdB + 2f) / 12f).coerceIn(0f, 1f)) }
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
            override fun onPartialResults(partialResults: Bundle?) {
                partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.let(onPartial)
            }
            override fun onResults(results: Bundle?) {
                val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                onEnd()
                if (text.isNotBlank()) onFinal(text) else onError("Ich habe nichts verstanden.")
            }
            override fun onError(error: Int) {
                onEnd()
                this@Listener.onError(
                    when (error) {
                        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "Ich habe nichts verstanden. Bitte nochmal."
                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Lotse darf das Mikrofon nicht benutzen."
                        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "Keine Verbindung für die Spracherkennung."
                        SpeechRecognizer.ERROR_CLIENT -> ""
                        else -> "Spracherkennung hat nicht geklappt (Fehler $error)."
                    },
                )
            }
        })
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, "de-DE")
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            if (android.os.Build.VERSION.SDK_INT >= 33) putStringArrayListExtra(RecognizerIntent.EXTRA_BIASING_STRINGS, BIAS)
            // Wladi macht beim Reden kleine Pausen: nicht zu früh abschneiden.
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2500L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 2000L)
        }
        r.startListening(intent)
    }

    /** Fertig gesprochen: Ergebnis kommt dann über onFinal. */
    fun finish() { rec?.stopListening() }

    fun stop() {
        rec?.let { runCatching { it.cancel() }; runCatching { it.destroy() } }
        rec = null
    }
}

/**
 * Aussprache für das Vorlesen: Manche Handy-Stimmen sagen "Wi-ladi", wenn "Wladi" dasteht.
 * Der Text auf dem Bildschirm bleibt, nur das Gesprochene wird so geschrieben, wie man es hört.
 */
fun forSpeech(text: String): String {
    var t = text
    for ((from, to) in PRONUNCIATION) t = Regex("\\b" + Regex.escape(from) + "\\b").replace(t, to)
    return t
}

private val PRONUNCIATION = listOf(
    "Wladi" to "Vladi",
    "Wladimir" to "Vladimir",
    "Volodymyr" to "Wolodimir",
    "Mykhaylo" to "Michailo",
    "Serhii" to "Sergij",
    "Ostash" to "Ostasch",
)

/** Vorlesen über Android. Nimmt die beste deutsche Stimme des Handys, wenn keine andere gewählt ist. */
class Speaker(ctx: Context, private val preferred: String = "") {
    private var ready = false
    private var tts: TextToSpeech? = null
    private var pending: Pair<String, () -> Unit>? = null

    init {
        tts = TextToSpeech(ctx.applicationContext) { status ->
            if (status == TextToSpeech.SUCCESS) {
                tts?.language = Locale.GERMANY
                // Etwas flotter und heller als der Standard, sonst klingt es müde.
                tts?.setSpeechRate(1.05f)
                tts?.setPitch(1.05f)
                germanVoices().let { list ->
                    (list.firstOrNull { it.name == preferred } ?: list.firstOrNull())?.let { tts?.voice = it }
                }
                ready = true
                pending?.let { (t, d) -> speak(t, d) }
                pending = null
            }
        }
    }

    /** Deutsche Stimmen, die installiert sind. Beste Qualität zuerst, deutsche vor österreichischen und schweizer. */
    fun germanVoices(): List<android.speech.tts.Voice> =
        (tts?.voices ?: emptySet())
            .filter { it.locale.language == "de" && !it.features.contains("notInstalled") }
            .sortedWith(compareByDescending<android.speech.tts.Voice> { it.locale.country == "DE" }.thenByDescending { it.quality }.thenBy { it.name })

    fun currentVoiceName(): String = tts?.voice?.name ?: ""

    fun setVoice(name: String): Boolean {
        val v = germanVoices().firstOrNull { it.name == name } ?: return false
        return tts?.setVoice(v) == TextToSpeech.SUCCESS
    }

    fun speak(text: String, onDone: () -> Unit = {}) {
        val t = tts
        if (!ready || t == null) { pending = text to onDone; return }
        t.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {}
            override fun onDone(utteranceId: String?) { onDone() }
            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) { onDone() }
        })
        t.speak(forSpeech(text), TextToSpeech.QUEUE_FLUSH, null, "lotse")
    }

    fun isReady() = ready
    fun stop() { tts?.stop() }
    fun shutdown() { tts?.stop(); tts?.shutdown(); tts = null }
}
