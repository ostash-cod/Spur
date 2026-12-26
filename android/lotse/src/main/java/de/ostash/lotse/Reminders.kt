package de.ostash.lotse

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDateTime
import java.time.ZoneId

/**
 * Erinnerungen zu Notizen. Sie laufen auf dem Handy (Wecker von Android), auch ohne Server und ohne offene App.
 * Sie kommen auf die Minute (genauer Wecker) und bleiben stehen, bis Wladi sie wegwischt.
 * „Wichtig“ klingelt wie ein Wecker [KLINGELT_MS] lang, hat den Knopf „Erledigt“ und kommt nach [NOCHMAL_MS] noch einmal.
 */
object Reminders {
    private const val CHANNEL = "lotse_erinnerung"
    private const val CHANNEL_WICHTIG = "lotse_wichtig"
    private const val CHANNEL_WICHTIG_STILL = "lotse_wichtig_still"
    const val KLINGELT_MS = 30_000L
    const val NOCHMAL_MS = 10 * 60_000L
    const val ART_STILL = "still"
    const val ART_NOCHMAL = "nochmal"
    private val BERLIN = ZoneId.of("Europe/Berlin")

    /** „2026-12-26T07:00“ → Millisekunden (Berlin-Zeit) oder null. */
    fun millisOf(erinnerung: String): Long? =
        runCatching { LocalDateTime.parse(erinnerung.trim()).atZone(BERLIN).toInstant().toEpochMilli() }.getOrNull()

    /** „2026-12-26T07:00“ → „26.12. um 07:00“. */
    fun nice(erinnerung: String): String {
        val t = runCatching { LocalDateTime.parse(erinnerung.trim()) }.getOrNull() ?: return erinnerung
        return "%02d.%02d. um %02d:%02d".format(t.dayOfMonth, t.monthValue, t.hour, t.minute)
    }

    /** Jede Art (erste Meldung, Klingeln beenden, noch einmal) bekommt eine eigene Nummer, damit sich die Wecker nicht überschreiben. */
    private fun requestCode(id: Int, art: String) =
        id + when (art) { ART_STILL -> 200_000; ART_NOCHMAL -> 300_000; else -> 5_000 }

    private fun intentFor(ctx: Context, id: Int, text: String, wichtig: Boolean, art: String = "") =
        PendingIntent.getBroadcast(
            ctx, requestCode(id, art),
            Intent(ctx, ReminderReceiver::class.java).putExtra("id", id).putExtra("text", text).putExtra("wichtig", wichtig).putExtra("art", art),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

    private fun alarmAt(ctx: Context, at: Long, pi: PendingIntent) {
        val am = ctx.getSystemService(AlarmManager::class.java)
        // Genau auf die Minute. Erlaubt Android das nicht, dann ungefähr.
        runCatching { am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi) }
            .onFailure { runCatching { am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi) } }
    }

    fun schedule(ctx: Context, n: Api.Notiz) {
        val at = millisOf(n.erinnerung) ?: return
        if (at <= System.currentTimeMillis()) return
        alarmAt(ctx, at, intentFor(ctx, n.id, n.text, n.wichtig))
    }

    /** Bei „Wichtig“: nach kurzer Zeit das Klingeln beenden und später noch einmal erinnern. */
    fun folgeWecker(ctx: Context, id: Int, text: String, nochmal: Boolean) {
        val jetzt = System.currentTimeMillis()
        alarmAt(ctx, jetzt + KLINGELT_MS, intentFor(ctx, id, text, true, ART_STILL))
        if (nochmal) alarmAt(ctx, jetzt + NOCHMAL_MS, intentFor(ctx, id, text, true, ART_NOCHMAL))
    }

    /** Alles zu einer Notiz abstellen: Wecker und die Meldung auf dem Handy. */
    fun cancel(ctx: Context, id: Int) {
        val am = ctx.getSystemService(AlarmManager::class.java)
        for (art in listOf("", ART_STILL, ART_NOCHMAL)) runCatching { am.cancel(intentFor(ctx, id, "", false, art)) }
        ctx.getSystemService(NotificationManager::class.java).cancel(6000 + id)
    }

    fun meldungenErlaubt(ctx: Context): Boolean =
        ctx.getSystemService(NotificationManager::class.java).areNotificationsEnabled()

    /** Stellt alle Erinnerungen der offenen Notizen neu und merkt sie sich für den Neustart des Handys. */
    fun syncAll(ctx: Context, list: List<Api.Notiz>, old: List<Api.Notiz> = stored(ctx)) {
        val keep = list.map { it.id }.toSet()
        for (o in old) if (o.id !in keep) cancel(ctx, o.id)
        for (n in list) if (n.erinnerung.isNotBlank()) schedule(ctx, n)
        val arr = JSONArray()
        for (n in list) arr.put(JSONObject().put("id", n.id).put("text", n.text).put("erinnerung", n.erinnerung).put("wichtig", n.wichtig))
        ctx.getSharedPreferences("lotse", Context.MODE_PRIVATE).edit().putString("erinnerungen", arr.toString()).apply()
    }

    fun stored(ctx: Context): List<Api.Notiz> = runCatching {
        val arr = JSONArray(ctx.getSharedPreferences("lotse", Context.MODE_PRIVATE).getString("erinnerungen", "[]"))
        (0 until arr.length()).map { i -> arr.getJSONObject(i).let { Api.Notiz(it.optInt("id"), it.optString("text"), it.optString("erinnerung"), it.optBoolean("wichtig")) } }
    }.getOrDefault(emptyList())

    /** [still]: Meldung wegnehmen und ohne Ton neu hinstellen. So hört das Klingeln sicher auf und sie bleibt stehen. */
    fun show(ctx: Context, id: Int, text: String, wichtig: Boolean = false, still: Boolean = false) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        val kanal = when { !wichtig -> CHANNEL; still -> CHANNEL_WICHTIG_STILL; else -> CHANNEL_WICHTIG }
        if (still) {
            nm.cancel(6000 + id)
            nm.createNotificationChannel(NotificationChannel(CHANNEL_WICHTIG_STILL, "Lotse: Wichtig, ohne Ton", NotificationManager.IMPORTANCE_LOW))
        } else if (wichtig) {
            val ch = NotificationChannel(CHANNEL_WICHTIG, "Lotse: Wichtig", NotificationManager.IMPORTANCE_HIGH)
            val ton = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            ch.setSound(ton, AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            ch.enableVibration(true)
            ch.vibrationPattern = longArrayOf(0, 600, 300, 600, 300, 600)
            nm.createNotificationChannel(ch)
        } else {
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Lotse erinnert dich", NotificationManager.IMPORTANCE_HIGH))
        }
        val open = PendingIntent.getActivity(
            ctx, 0, Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val b = Notification.Builder(ctx, kanal)
            .setSmallIcon(android.R.drawable.ic_popup_reminder)
            .setContentTitle(if (wichtig) "WICHTIG: Lotse erinnert dich" else "Lotse erinnert dich")
            .setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text))
            .setContentIntent(open)
            .setAutoCancel(false)
        if (wichtig) {
            val fertig = PendingIntent.getBroadcast(
                ctx, 400_000 + id,
                Intent(ctx, ErledigtReceiver::class.java).putExtra("id", id),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            b.setOngoing(true).setCategory(Notification.CATEGORY_ALARM)
                .addAction(Notification.Action.Builder(null, "Erledigt", fertig).build())
        }
        val n = b.build()
        // Wiederholt den Ton, bis die Meldung still ersetzt, geöffnet oder erledigt wird.
        if (wichtig && !still) n.flags = n.flags or Notification.FLAG_INSISTENT
        runCatching { nm.notify(6000 + id, n) }
    }
}

/** Kommt zur Erinnerungszeit und zeigt die Meldung. */
class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val text = intent.getStringExtra("text").orEmpty()
        if (text.isBlank()) return
        val id = intent.getIntExtra("id", 0)
        val wichtig = intent.getBooleanExtra("wichtig", false)
        val art = intent.getStringExtra("art").orEmpty()
        val still = art == Reminders.ART_STILL
        Reminders.show(context, id, text, wichtig, still)
        if (wichtig && !still) Reminders.folgeWecker(context, id, text, nochmal = art != Reminders.ART_NOCHMAL)
    }
}

/** Knopf „Erledigt“ in der Meldung: Ruhe geben und die Notiz abhaken. */
class ErledigtReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getIntExtra("id", 0)
        Reminders.cancel(context, id)
        val warten = goAsync()
        Thread {
            // Ohne Netz bleibt die Notiz in der Liste und kann dort abgehakt werden.
            runCatching { Api.notizErledigt(context.applicationContext, id) }
            warten.finish()
        }.start()
    }
}

/** Nach einem Neustart des Handys die Erinnerungen wieder stellen. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) Reminders.syncAll(context, Reminders.stored(context))
    }
}
