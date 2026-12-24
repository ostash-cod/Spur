package de.ostash.lotse

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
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

    fun start() {
        stop()
        val r = SpeechRecognizer.createSpeechRecognizer(ctx)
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
        t.speak(text, TextToSpeech.QUEUE_FLUSH, null, "lotse")
    }

    fun isReady() = ready
    fun stop() { tts?.stop() }
    fun shutdown() { tts?.stop(); tts?.shutdown(); tts = null }
}
