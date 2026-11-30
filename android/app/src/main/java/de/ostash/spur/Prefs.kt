package de.ostash.spur

import android.content.Context
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalTime

/** Kleine Ablage für Anmeldung und Einstellungen auf dem Handy. */
object Prefs {
    private fun sp(c: Context) = c.getSharedPreferences("spur", Context.MODE_PRIVATE)

    fun serverUrl(c: Context): String = sp(c).getString("server", "") ?: ""

    fun setServerUrl(c: Context, raw: String) {
        var url = raw.trim().trimEnd('/')
        if (url.isNotEmpty() && !url.startsWith("http://") && !url.startsWith("https://")) {
            url = "https://$url"
        }
        sp(c).edit().putString("server", url).apply()
    }

    fun token(c: Context): String? = sp(c).getString("token", null)
    fun userName(c: Context): String = sp(c).getString("name", "") ?: ""
    fun welcomed(c: Context): Boolean = sp(c).getBoolean("welcomed", false)
    fun setWelcomed(c: Context) { sp(c).edit().putBoolean("welcomed", true).apply() }
    fun usesPrivateCar(c: Context): Boolean = sp(c).getBoolean("car", false)
    fun isAdmin(c: Context): Boolean = sp(c).getBoolean("admin", false)
    fun setAdmin(c: Context, admin: Boolean) { sp(c).edit().putBoolean("admin", admin).apply() }
    /** GPS-Hilfe: freiwillig. Standard: aus für Mitarbeiter, an für den Chef (eigene Daten). Jeder stellt es am eigenen Handy ein. */
    fun gpsHelp(c: Context): Boolean = sp(c).getBoolean("gps_help", isAdmin(c)) && (isAdmin(c) || gpsConsentOk(c))
    fun setGpsHelp(c: Context, on: Boolean) { sp(c).edit().putBoolean("gps_help", on).apply() }
    /** Nur Chef-Handy: Tag sofort zum Server schicken (zum Testen). Sonst erst nach "Tag abgeben". */
    fun liveSync(c: Context): Boolean = sp(c).getBoolean("live_sync", isAdmin(c))
    fun setLiveSync(c: Context, on: Boolean) { sp(c).edit().putBoolean("live_sync", on).apply() }
    fun notifiedWeekSheets(c: Context): Set<String> = sp(c).getStringSet("notified_week_sheets", emptySet()) ?: emptySet()
    fun setNotifiedWeekSheets(c: Context, v: Set<String>) { sp(c).edit().putStringSet("notified_week_sheets", v).apply() }
    fun canReceipts(c: Context): Boolean = sp(c).getBoolean("receipts", false)
    fun setCanReceipts(c: Context, v: Boolean) { sp(c).edit().putBoolean("receipts", v).apply() }

    // --- Variante C: rohe GPS-Punkte bleiben auf dem Handy ---
    /** Nur im Testmodus des Chefs (oder Variante B) schickt das Handy die Punkte. Vorgabe: nein. */
    fun uploadPoints(c: Context): Boolean = sp(c).getBoolean("upload_points", false)
    fun setUploadPoints(c: Context, v: Boolean) { sp(c).edit().putBoolean("upload_points", v).apply() }
    /** Nach so vielen Stunden ab Tagesende werden die Punkte auf dem Handy gelöscht. */
    fun pointsHours(c: Context): Int = sp(c).getInt("points_hours", 48)
    fun setPointsHours(c: Context, v: Int) { sp(c).edit().putInt("points_hours", v.coerceIn(24, 168)).apply() }
    // --- Datenschutzhinweis: Bestätigung mit Haken beim ersten Start ---
    const val NOTICE_VERSION = "art13-2"
    fun noticeOk(c: Context): Boolean = sp(c).getString("notice_version", null) == NOTICE_VERSION
    fun noticeSent(c: Context): Boolean = sp(c).getBoolean("notice_sent", false)
    fun noticeLang(c: Context): String = sp(c).getString("notice_lang", "de") ?: "de"
    fun noticeAt(c: Context): Long = sp(c).getLong("notice_at", 0L)
    fun setNotice(c: Context, lang: String, at: Long, sent: Boolean) {
        sp(c).edit().putString("notice_version", NOTICE_VERSION).putString("notice_lang", lang).putLong("notice_at", at).putBoolean("notice_sent", sent).apply()
    }
    fun setNoticeSent(c: Context) { sp(c).edit().putBoolean("notice_sent", true).apply() }

    // --- Einwilligung für die GPS-Hilfe (Mitarbeiter): ohne sie bleibt die GPS-Hilfe aus ---
    const val CONSENT_VERSION = "gps-1"
    fun gpsConsentOk(c: Context): Boolean = sp(c).getString("gps_consent_version", null) == CONSENT_VERSION
    /** Einwilligung oder Widerruf merken und zum Senden vormerken (geht zum Server, sobald Internet da ist). */
    fun setGpsConsent(c: Context, granted: Boolean, lang: String, at: Long) {
        val q = org.json.JSONArray(sp(c).getString("gps_consent_queue", "[]"))
        q.put(org.json.JSONObject().put("version", CONSENT_VERSION).put("lang", lang).put("granted", granted).put("at", at))
        val e = sp(c).edit().putString("gps_consent_queue", q.toString())
        if (granted) e.putString("gps_consent_version", CONSENT_VERSION) else e.remove("gps_consent_version")
        e.apply()
    }
    fun gpsConsentQueue(c: Context): org.json.JSONArray = org.json.JSONArray(sp(c).getString("gps_consent_queue", "[]"))
    fun setGpsConsentQueue(c: Context, q: org.json.JSONArray) { sp(c).edit().putString("gps_consent_queue", q.toString()).apply() }

    fun lastSync(c: Context): Long = sp(c).getLong("last_sync", 0L)

    fun setLastSync(c: Context, ts: Long) = sp(c).edit().putLong("last_sync", ts).apply()

    fun saveLogin(c: Context, token: String, name: String, usesPrivateCar: Boolean, isAdmin: Boolean) {
        sp(c).edit().putString("token", token).putString("name", name).putBoolean("car", usesPrivateCar).putBoolean("admin", isAdmin).apply()
    }

    /** Meldet ab, die lokalen Tage und Punkte bleiben erhalten, bis sie abgeglichen sind. */
    fun logout(c: Context) {
        sp(c).edit().remove("token").remove("name").remove("car").remove("admin").remove("receipts").apply()
    }

    // --- Erinnerung zum Tagesbeginn ---
    fun reminder(c: Context): ReminderConfig {
        val p = sp(c)
        val d = ReminderConfig()
        val days = p.getString("rem_days", null)
            ?.split(',')?.mapNotNull { it.toIntOrNull()?.takeIf { n -> n in 1..7 }?.let(DayOfWeek::of) }?.toSet() ?: d.days
        fun time(key: String, def: LocalTime): LocalTime {
            val m = p.getInt(key, def.hour * 60 + def.minute).coerceIn(0, 24 * 60 - 1)
            return LocalTime.of(m / 60, m % 60)
        }
        return ReminderConfig(
            enabled = p.getBoolean("rem_on", d.enabled),
            days = days,
            first = time("rem_first", d.first),
            second = time("rem_second", d.second),
            sound = p.getBoolean("rem_sound", d.sound),
            vibrate = p.getBoolean("rem_vibrate", d.vibrate),
            skipHolidays = p.getBoolean("rem_holidays", d.skipHolidays),
        )
    }

    fun setReminder(c: Context, r: ReminderConfig) {
        sp(c).edit()
            .putBoolean("rem_on", r.enabled)
            .putString("rem_days", r.days.joinToString(",") { it.value.toString() })
            .putInt("rem_first", r.first.hour * 60 + r.first.minute)
            .putInt("rem_second", r.second.hour * 60 + r.second.minute)
            .putBoolean("rem_sound", r.sound)
            .putBoolean("rem_vibrate", r.vibrate)
            .putBoolean("rem_holidays", r.skipHolidays)
            .apply()
    }

    /** Tag, an dem nicht mehr erinnert wird („Heute frei“ oder Tag läuft schon). */
    fun reminderFreeDate(c: Context): LocalDate? = sp(c).getString("rem_free", null)?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
    fun setReminderFreeDate(c: Context, d: LocalDate?) { sp(c).edit().putString("rem_free", d?.toString()).apply() }
    fun reminderSnoozeUntil(c: Context): Long = sp(c).getLong("rem_snooze", 0L)
    fun setReminderSnoozeUntil(c: Context, ts: Long) { sp(c).edit().putLong("rem_snooze", ts).apply() }

    // --- Abendfrage und automatisches Tagesende ---
    fun eveningOn(c: Context): Boolean = sp(c).getBoolean("eve_on", true)
    fun eveningAskMinute(c: Context): Int = sp(c).getInt("eve_ask", EveningPlan.DEFAULT_ASK_MINUTE).coerceIn(0, 24 * 60 - 1)
    fun eveningPending(c: Context): Long = sp(c).getLong("eve_pending", 0L)
    fun setEveningPending(c: Context, ts: Long) { sp(c).edit().putLong("eve_pending", ts).apply() }
    fun eveningAsks(c: Context): Int = sp(c).getInt("eve_asks", 0)
    fun setEveningAsks(c: Context, n: Int) { sp(c).edit().putInt("eve_asks", n).apply() }
    fun eveningLastAsk(c: Context): Long = sp(c).getLong("eve_last", 0L)
    fun setEveningLastAsk(c: Context, ts: Long) { sp(c).edit().putLong("eve_last", ts).apply() }
    fun eveningLastYes(c: Context): Long = sp(c).getLong("eve_yes", 0L)
    fun setEveningLastYes(c: Context, ts: Long) { sp(c).edit().putLong("eve_yes", ts).apply() }
    /** Tag, der automatisch beendet wurde (für den Hinweis am nächsten Morgen). */
    fun autoEndedDay(c: Context): Long = sp(c).getLong("auto_day", 0L)
    fun autoEndedAt(c: Context): Long = sp(c).getLong("auto_at", 0L)
    fun autoEndedReason(c: Context): String = sp(c).getString("auto_reason", "noanswer") ?: "noanswer"
    fun setAutoEnded(c: Context, dayId: Long, at: Long, reason: String = "noanswer") { sp(c).edit().putLong("auto_day", dayId).putLong("auto_at", at).putString("auto_reason", reason).apply() }
    fun clearAutoEnded(c: Context) { sp(c).edit().remove("auto_day").remove("auto_at").remove("auto_reason").apply() }

    // --- Zuhause (bleibt nur auf diesem Handy) und fester Weg Zuhause–Firma ---
    fun home(c: Context): Pair<Double, Double>? {
        val p = sp(c)
        if (!p.contains("home_lat") || !p.contains("home_lng")) return null
        return Pair(java.lang.Double.longBitsToDouble(p.getLong("home_lat", 0L)), java.lang.Double.longBitsToDouble(p.getLong("home_lng", 0L)))
    }
    fun setHome(c: Context, lat: Double, lng: Double) {
        sp(c).edit().putLong("home_lat", java.lang.Double.doubleToRawLongBits(lat)).putLong("home_lng", java.lang.Double.doubleToRawLongBits(lng)).apply()
    }
    fun clearHome(c: Context) { sp(c).edit().remove("home_lat").remove("home_lng").apply() }
    /** Fester Weg Zuhause–Firma in km, vom Chef am Desktop eingetragen. 0 = nicht gesetzt. */
    fun homeKm(c: Context): Double = sp(c).getFloat("home_km", 0f).toDouble()
    fun setHomeKm(c: Context, km: Double) { sp(c).edit().putFloat("home_km", km.toFloat()).apply() }
}
