package de.ostash.lotse

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDateTime
import java.time.ZoneId

/**
 * Erinnerungen zu Notizen. Sie laufen auf dem Handy (Wecker von Android), auch ohne Server und ohne offene App.
 * Android darf die Meldung ein paar Minuten verschieben, um Akku zu sparen. Das reicht für Notizen.
 */
object Reminders {
    private const val CHANNEL = "lotse_erinnerung"
    private val BERLIN = ZoneId.of("Europe/Berlin")

    /** „2026-12-26T07:00“ → Millisekunden (Berlin-Zeit) oder null. */
    fun millisOf(erinnerung: String): Long? =
        runCatching { LocalDateTime.parse(erinnerung.trim()).atZone(BERLIN).toInstant().toEpochMilli() }.getOrNull()

    /** „2026-12-26T07:00“ → „26.12. um 07:00“. */
    fun nice(erinnerung: String): String {
        val t = runCatching { LocalDateTime.parse(erinnerung.trim()) }.getOrNull() ?: return erinnerung
        return "%02d.%02d. um %02d:%02d".format(t.dayOfMonth, t.monthValue, t.hour, t.minute)
    }

    private fun intentFor(ctx: Context, id: Int, text: String) =
        PendingIntent.getBroadcast(
            ctx, 5000 + id,
            Intent(ctx, ReminderReceiver::class.java).putExtra("id", id).putExtra("text", text),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

    fun schedule(ctx: Context, n: Api.Notiz) {
        val at = millisOf(n.erinnerung) ?: return
        if (at <= System.currentTimeMillis()) return
        val am = ctx.getSystemService(AlarmManager::class.java)
        runCatching { am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intentFor(ctx, n.id, n.text)) }
    }

    fun cancel(ctx: Context, id: Int) {
        val am = ctx.getSystemService(AlarmManager::class.java)
        runCatching { am.cancel(intentFor(ctx, id, "")) }
    }

    /** Stellt alle Erinnerungen der offenen Notizen neu und merkt sie sich für den Neustart des Handys. */
    fun syncAll(ctx: Context, list: List<Api.Notiz>, old: List<Api.Notiz> = stored(ctx)) {
        val keep = list.map { it.id }.toSet()
        for (o in old) if (o.id !in keep) cancel(ctx, o.id)
        for (n in list) if (n.erinnerung.isNotBlank()) schedule(ctx, n)
        val arr = JSONArray()
        for (n in list) arr.put(JSONObject().put("id", n.id).put("text", n.text).put("erinnerung", n.erinnerung))
        ctx.getSharedPreferences("lotse", Context.MODE_PRIVATE).edit().putString("erinnerungen", arr.toString()).apply()
    }

    fun stored(ctx: Context): List<Api.Notiz> = runCatching {
        val arr = JSONArray(ctx.getSharedPreferences("lotse", Context.MODE_PRIVATE).getString("erinnerungen", "[]"))
        (0 until arr.length()).map { i -> arr.getJSONObject(i).let { Api.Notiz(it.optInt("id"), it.optString("text"), it.optString("erinnerung")) } }
    }.getOrDefault(emptyList())

    fun show(ctx: Context, id: Int, text: String) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Lotse erinnert dich", NotificationManager.IMPORTANCE_HIGH))
        val open = PendingIntent.getActivity(
            ctx, 0, Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val n = Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_popup_reminder)
            .setContentTitle("Lotse erinnert dich")
            .setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        runCatching { nm.notify(6000 + id, n) }
    }
}

/** Kommt zur Erinnerungszeit und zeigt die Meldung. */
class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val text = intent.getStringExtra("text").orEmpty()
        if (text.isNotBlank()) Reminders.show(context, intent.getIntExtra("id", 0), text)
    }
}

/** Nach einem Neustart des Handys die Erinnerungen wieder stellen. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) Reminders.syncAll(context, Reminders.stored(context))
    }
}
