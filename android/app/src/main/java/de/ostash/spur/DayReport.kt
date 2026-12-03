package de.ostash.spur

import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.ButtonDefaults
import androidx.compose.ui.Alignment
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId

/** Pausenregel der Firma: ab 2,5 h 15 Min, ab 5 h 30 Min, ab 7,5 h 45 Min, ab 10 h 60 Min. */
fun pauseRuleMinutes(durationMs: Long): Int {
    val h = durationMs / 3_600_000.0
    return when {
        h >= 10.0 -> 60
        h >= 7.5 -> 45
        h >= 5.0 -> 30
        h >= 2.5 -> 15
        else -> 0
    }
}

/** Kilometer einer Fahrt aus den Standortpunkten. Wackelnde, ungenaue Punkte zählen nicht. */
fun routeKm(points: List<PointRow>, from: Long, to: Long): Double {
    val p = points.filter { it.ts in from..to && it.acc <= 60f }
    var m = 0.0
    for (i in 1 until p.size) {
        val d = distanceMeters(p[i - 1].lat, p[i - 1].lng, p[i].lat, p[i].lng)
        if (d >= 15.0) m += d
    }
    return m / 1000.0
}

/**
 * Gefahrene Meter bis zu jedem genauen Punkt, nach derselben Regel wie [routeKm].
 * Der Unterschied zweier Werte ergibt genau die Strecke dazwischen, ohne dass ein Ort gespeichert bleibt.
 */
fun cumulativeMeters(points: List<PointRow>): List<Pair<Long, Double>> {
    val p = points.filter { it.acc <= 60f }.sortedBy { it.ts }
    var m = 0.0
    return p.mapIndexed { i, x ->
        if (i > 0) {
            val d = distanceMeters(p[i - 1].lat, p[i - 1].lng, x.lat, x.lng)
            if (d >= 15.0) m += d
        }
        x.ts to m
    }
}

/** Eine Zeile des Tageszettels. */
class SheetLine(val kind: String, val label: String, val siteId: Long?, from: Long, to: Long, val autoKm: Double?) {
    var from by mutableLongStateOf(from)
    var to by mutableLongStateOf(to)
    var vehicle by mutableStateOf("privat")
    var km by mutableStateOf("")
}

/** Gespeicherten (und eventuell geänderten) Zettel wieder laden. */
fun savedSheetLines(json: String, siteMap: Map<Long, SiteRow>): List<SheetLine> {
    val arr = JSONObject(json).getJSONArray("lines")
    return (0 until arr.length()).map { i ->
        val o = arr.getJSONObject(i)
        val kind = o.getString("kind")
        val siteId = if (o.has("site_id")) o.getLong("site_id") else null
        val label = when (kind) {
            "travel" -> "Fahrt"
            "break" -> "Pause"
            "private" -> "Privat"
            else -> siteId?.let { siteMap[it]?.name } ?: "Arbeit"
        }
        SheetLine(kind, label, siteId, o.getLong("from"), o.getLong("to"), null).also { l ->
            if (kind == "travel") {
                l.vehicle = o.optString("vehicle", "privat")
                l.km = if (o.has("km")) String.format(java.util.Locale.GERMANY, "%.1f", o.getDouble("km")) else ""
            }
        }
    }
}

/** Neue Uhrzeit für einen Zeitpunkt (gleicher Tag), über die Uhrzeit-Auswahl des Handys. */
fun pickTime(ctx: android.content.Context, current: Long, onPicked: (Long) -> Unit) {
    val z = ZoneId.systemDefault()
    val t = Instant.ofEpochMilli(current).atZone(z)
    android.app.TimePickerDialog(ctx, { _, h, m ->
        onPicked(t.withHour(h).withMinute(m).withSecond(0).withNano(0).toInstant().toEpochMilli())
    }, t.hour, t.minute, true).show()
}

/** Zeit einer Zeile ändern; die Nachbarzeile passt sich an, damit keine Lücke entsteht. */
fun SnapshotStateList<SheetLine>.setBoundary(ctx: android.content.Context, i: Int, isEnd: Boolean, t: Long) {
    val l = this[i]
    if (isEnd) {
        if (t < l.from) { android.widget.Toast.makeText(ctx, "Das Ende liegt vor dem Beginn.", android.widget.Toast.LENGTH_SHORT).show(); return }
        l.to = t
        if (i + 1 < size) this[i + 1].from = t.coerceAtMost(this[i + 1].to).also { if (it < t) this[i + 1].to = t }
    } else {
        if (t > l.to) { android.widget.Toast.makeText(ctx, "Der Beginn liegt nach dem Ende.", android.widget.Toast.LENGTH_SHORT).show(); return }
        l.from = t
        if (i > 0) this[i - 1].to = t.coerceAtLeast(this[i - 1].from).also { if (it > t) this[i - 1].from = t }
    }
}

/**
 * Fester Weg Zuhause–Firma: Beginnt der Tag mit einer Fahrt, die bei Firma oder Lager endet, oder endet er mit einer Fahrt von dort,
 * zählt die feste Kilometerzahl statt der Strecke aus den Standortpunkten.
 */
/** Fester Weg Zuhause–Firma für Mitarbeiter mit Privatauto, sonst 0. */
fun commuteKm(ctx: android.content.Context): Double = if (Prefs.usesPrivateCar(ctx)) Prefs.homeKm(ctx) else 0.0

fun isCommuteBlock(blocks: List<TimelineBlock>, i: Int, siteMap: Map<Long, SiteRow>): Boolean {
    val b = blocks[i]
    if (!b.isTravel) return false
    fun isBase(x: TimelineBlock?) = x != null && !x.isTravel && x.siteId != null && siteMap[x.siteId]?.system != null
    val first = i == 0
    val last = i == blocks.lastIndex
    return (first && isBase(blocks.getOrNull(i + 1))) || (last && isBase(blocks.getOrNull(i - 1)))
}

/** Fahrten, die direkt nach einem Abschnitt an der Firma beginnen. Dort fragt die App: Privatauto oder Firmenwagen? */
fun firmaDepartures(blocks: List<TimelineBlock>, siteMap: Map<Long, SiteRow>): List<TimelineBlock> =
    blocks.filterIndexed { i, b ->
        b.isTravel && i > 0 && blocks[i - 1].let { !it.isTravel && it.siteId != null && siteMap[it.siteId]?.system in listOf("firma", "lager") }
    }

fun sheetLines(db: Db, day: DayRow, now: Long, siteMap: Map<Long, SiteRow>, fixedKm: Double = 0.0, privateCar: Boolean = true): List<SheetLine> {
    val blocks = buildTimeline(day.startedAt, day.endedAt, now, db.segmentsOfDay(day.id), siteMap)
    val points = db.pointsSince(day.id, day.startedAt)
    val fallback = db.lastVehicle()
    return blocks.mapIndexed { idx, b ->
        val travel = b.isTravel
        val kind = if (travel) "travel" else b.kind
        // Variante C: Sind die Punkte schon gelöscht, gelten die gesicherten Meter.
        val auto = if (travel) (if (points.isNotEmpty()) routeKm(points, b.start, b.end) else db.savedRouteKm(day.id, b.start, b.end)) else null
        SheetLine(kind, b.label + (b.stripeText?.let { " ($it)" } ?: ""), b.siteId, b.start, b.end, auto).also { l ->
            if (travel) {
                val mark = db.tripMark(day.id, b.start)
                val afterFirma = idx > 0 && blocks[idx - 1].let { !it.isTravel && it.siteId != null && siteMap[it.siteId]?.system in listOf("firma", "lager") }
                l.vehicle = when {
                    mark != null -> mark.vehicle
                    !privateCar -> "firma"
                    afterFirma -> "" // wird beim Abgeben gefragt
                    else -> fallback
                }
                val commute = fixedKm > 0.0 && isCommuteBlock(blocks, idx, siteMap)
                val km = mark?.km ?: if (commute) fixedKm else auto
                l.km = if (km == null || km == 0.0) "" else String.format(java.util.Locale.GERMANY, "%.1f", km)
            }
        }
    }
}

private fun kmValue(s: String): Double? = s.trim().replace(',', '.').toDoubleOrNull()?.takeIf { it >= 0 }

private val hm = java.time.format.DateTimeFormatter.ofPattern("HH:mm")
private fun hmOf(ms: Long) = hm.format(Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()))

/** Montag der Woche, in der das Datum liegt, als Text. */
fun weekStartOf(date: java.time.LocalDate): String = date.minusDays((date.dayOfWeek.value - 1).toLong()).toString()

/**
 * Ein Tag ist gesperrt, wenn seine Woche abgegeben wurde, oder wenn er älter als 7 Tage ist UND schon einen Zettel hat.
 * Ein Tag ohne Zettel bleibt zum Abgeben offen, egal wie alt er ist (der Chef sieht ihn erst, wenn er abgegeben ist).
 */
fun isDayLocked(db: Db, date: java.time.LocalDate): Boolean =
    db.isWeekClosed(weekStartOf(date)) ||
        (date.isBefore(java.time.LocalDate.now().minusDays(7)) && db.sheetState(date.toString()) != null)

/** Tage mit Aufzeichnung, aber ohne Zettel, deren Woche noch nicht abgegeben ist. Heute zählt nicht; die laufende Woche erst ab Freitag. */
fun openSheetDays(db: Db, today: java.time.LocalDate = java.time.LocalDate.now()): List<java.time.LocalDate> {
    val zone = ZoneId.systemDefault()
    val thisMonday = java.time.LocalDate.parse(weekStartOf(today))
    return (1..90).map { today.minusDays(it.toLong()) }.filter { d ->
        if (!d.isBefore(thisMonday) && today.dayOfWeek.value < 5) return@filter false
        if (db.isWeekClosed(weekStartOf(d))) return@filter false
        val from = d.atStartOfDay(zone).toInstant().toEpochMilli()
        val rows = db.daysOnDate(from, from + 86_400_000L)
        rows.isNotEmpty() && rows.all { it.endedAt != null } && db.sheetState(d.toString()) == null
    }.reversed()
}

/** Letzte Woche hatte Arbeitstage und wurde noch nicht abgegeben (für den Hinweis in der Morgen-Erinnerung). */
fun lastWeekOpen(db: Db, today: java.time.LocalDate = java.time.LocalDate.now()): Boolean {
    val monday = java.time.LocalDate.parse(weekStartOf(today.minusDays(7)))
    if (db.isWeekClosed(monday.toString())) return false
    val zone = ZoneId.systemDefault()
    val from = monday.atStartOfDay(zone).toInstant().toEpochMilli()
    val to = monday.plusDays(7).atStartOfDay(zone).toInstant().toEpochMilli()
    return db.daysOnDate(from, to).isNotEmpty()
}

/** Zettel aus dem gespeicherten Stand (Fahrzeug, Kilometer, Pause) zusammenstellen und zum Senden vormerken. */
fun queueSheetFor(db: Db, day: DayRow, now: Long, siteMap: Map<Long, SiteRow>, fixedKm: Double = 0.0) {
    val date = Instant.ofEpochMilli(day.startedAt).atZone(ZoneId.systemDefault()).toLocalDate().toString()
    if (db.sheetState(date) != null) return // schon abgegeben oder vorgemerkt, mit den Änderungen des Mitarbeiters
    val end = day.endedAt ?: now
    val lines = sheetLines(db, day, now, siteMap, fixedKm)
    val brk = db.segmentsOfDay(day.id).filter { it.kind == "break" && it.endedAt != null }.sumOf { it.endedAt!! - it.startedAt }
    val pauseMin = db.dayPause(day.id) ?: maxOf(pauseRuleMinutes(end - day.startedAt), (brk / 60_000L).toInt())
    queueSheetJson(db, day, day.startedAt, end, pauseMin, lines)
}

/** Alle Zeiten auf dem Zettel gehen auf die nächsten 5 Minuten: so sieht man dem Zettel nicht an, wie er entstanden ist. */
/**
 * Der Tag wurde von der App um Mitternacht beendet (Notbremse, weil niemand "Tag beenden" gedrückt hat) und die letzte
 * Zeile des Zettels endet noch dort. Das ist fast sicher nicht der echte Feierabend: erst bestätigen lassen.
 */
fun endNeedsConfirm(dayEndedAt: Long?, dayStart: Long, lastLineTo: Long?, zone: ZoneId): Boolean {
    if (dayEndedAt == null || lastLineTo == null) return false
    val midnight = EveningPlan.hardStop(dayStart, zone)
    return Math.abs(dayEndedAt - midnight) < 60_000L && lastLineTo >= midnight - 5 * 60_000L
}

private val stopFmt = java.time.format.DateTimeFormatter.ofPattern("HH:mm").withZone(ZoneId.systemDefault())

fun roundTo5(ms: Long): Long = Math.floorDiv(ms + 150_000L, 300_000L) * 300_000L

fun roundPause5(min: Int): Int = ((min + 2) / 5) * 5

fun queueSheetJson(db: Db, day: DayRow, startRaw: Long, endRaw: Long, pauseRaw: Int, linesRaw: List<SheetLine>) {
    val start = roundTo5(startRaw)
    val end = maxOf(roundTo5(endRaw), start)
    val pauseMin = roundPause5(pauseRaw)
    val lines = linesRaw.filter { roundTo5(it.to) > roundTo5(it.from) }

    val date = Instant.ofEpochMilli(day.startedAt).atZone(ZoneId.systemDefault()).toLocalDate().toString()
    val arr = JSONArray()
    for (l in lines) {
        val o = JSONObject().put("kind", l.kind).put("from", roundTo5(l.from)).put("to", roundTo5(l.to))
        if (l.siteId != null) o.put("site_id", l.siteId)
        if (l.kind == "travel") {
            o.put("vehicle", l.vehicle)
            kmValue(l.km)?.let { o.put("km", it) }
        }
        arr.put(o)
    }
    val json = JSONObject().put("date", date).put("start", start).put("end", end).put("pause_min", pauseMin).put("day_end", roundTo5(day.endedAt ?: endRaw)).put("lines", arr).toString()
    db.queueSheet(date, json)
    // Mit dem Abgeben werden die rohen GPS-Punkte dieses Tages gelöscht (nur wenn der Tag beendet ist).
    if (day.endedAt != null) runCatching { db.purgeDayPoints(day.id, onlySynced = false) }
}

/**
 * Einen Zeitraum auf dem Zettel neu belegen: Zeilen, die in den Zeitraum hineinragen, werden gekürzt oder geteilt,
 * die neue Zeile kommt an ihren Platz. Der Tag behält Beginn und Ende (außerhalb davon wird nichts eingefügt).
 */
fun SnapshotStateList<SheetLine>.overwriteRange(a0: Long, b0: Long, kind: String, label: String, siteId: Long?, vehicle: String) {
    if (isEmpty()) return
    val a = maxOf(a0, first().from)
    val b = minOf(b0, last().to)
    if (b <= a) return
    val fresh = SheetLine(kind, label, siteId, a, b, null).also { if (kind == "travel") it.vehicle = vehicle }
    fun part(l: SheetLine, from: Long, to: Long, keepKm: Boolean) =
        SheetLine(l.kind, l.label, l.siteId, from, to, null).also { n -> n.vehicle = l.vehicle; if (keepKm) n.km = l.km }
    val out = mutableListOf<SheetLine>()
    var placed = false
    for (l in this) {
        when {
            l.to <= a -> out += l
            l.from >= b -> { if (!placed) { out += fresh; placed = true }; out += l }
            else -> {
                if (l.from < a) out += part(l, l.from, a, keepKm = true)
                if (!placed) { out += fresh; placed = true }
                if (l.to > b) out += part(l, b, l.to, keepKm = l.from >= a)
            }
        }
    }
    if (!placed) out += fresh
    clear()
    addAll(out)
}

/** Fenster „Zeile ändern“: Zeitraum wählen und sagen, was man in dieser Zeit gemacht hat (Baustelle, Fahrt oder Pause). */
@Composable
fun LineEditDialog(from: Long, to: Long, minFrom: Long, maxTo: Long, siteMap: Map<Long, SiteRow>, onPick: (a: Long, b: Long, kind: String, label: String, siteId: Long?) -> Unit, onDismiss: () -> Unit) {
    val ctx = LocalContext.current
    var a by remember { mutableLongStateOf(from) }
    var b by remember { mutableLongStateOf(to) }
    var query by remember { mutableStateOf("") }
    val sites = remember(siteMap) { siteMap.values.sortedWith(compareBy({ it.system != null }, { it.name.lowercase() })) }
    val shown = sites.filter { query.isBlank() || it.name.contains(query.trim(), ignoreCase = true) }
    fun pick(kind: String, label: String, siteId: Long?) {
        if (b <= a) { android.widget.Toast.makeText(ctx, "Das Ende liegt vor dem Beginn.", android.widget.Toast.LENGTH_SHORT).show(); return }
        onPick(a, b, kind, label, siteId)
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Zeile ändern") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Von wann bis wann?", fontWeight = FontWeight.Bold)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    androidx.compose.material3.OutlinedButton(onClick = { pickTime(ctx, a) { t -> a = t.coerceIn(minFrom, maxTo) } }, colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(contentColor = Color(0xFF1B1C1E)), border = androidx.compose.foundation.BorderStroke(1.5.dp, Color(0xFF1B1C1E))) { Text("von ${hmOf(a)}", fontWeight = FontWeight.Bold) }
                    androidx.compose.material3.OutlinedButton(onClick = { pickTime(ctx, b) { t -> b = t.coerceIn(minFrom, maxTo) } }, colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(contentColor = Color(0xFF1B1C1E)), border = androidx.compose.foundation.BorderStroke(1.5.dp, Color(0xFF1B1C1E))) { Text("bis ${hmOf(b)}", fontWeight = FontWeight.Bold) }
                }
                Text("Was hast du in dieser Zeit gemacht?", fontWeight = FontWeight.Bold)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { pick("travel", "Fahrt", null) }, modifier = Modifier.weight(1f), colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFF5C400), contentColor = Color(0xFF1B1C1E))) { Text("Fahrt", fontWeight = FontWeight.Bold) }
                    Button(onClick = { pick("break", "Pause", null) }, modifier = Modifier.weight(1f), colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF4B5159), contentColor = Color.White)) { Text("Pause", fontWeight = FontWeight.Bold) }
                }
                OutlinedTextField(value = query, onValueChange = { query = it }, label = { Text("Baustelle suchen") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Column(Modifier.heightIn(max = 280.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (site in shown) {
                        Button(onClick = { pick("work", site.name, site.id) }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp), colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF1B1C1E), contentColor = Color.White)) { Text(site.name, maxLines = 2) }
                    }
                    if (shown.isEmpty()) Text("Keine Baustelle gefunden.", color = Color(0xFF6A6F75))
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text("Abbrechen") } },
    )
}

/** Der Zettel zum Tagesende: Abschnitte, Fahrzeug und Kilometer prüfen, Pause einstellen, abgeben. */
@Composable
fun SheetDialog(day: DayRow, now: Long, siteMap: Map<Long, SiteRow>, onDismiss: () -> Unit) {
    val ctx = LocalContext.current
    val db = remember { Db.get(ctx) }
    val date = Instant.ofEpochMilli(day.startedAt).atZone(ZoneId.systemDefault()).toLocalDate().toString()
    // Ist der Tag nach der letzten Abgabe länger geworden (zweite Schicht, späteres Ende), wird der Zettel neu aus dem Tag gebaut.
    val savedJson = remember(day.id) {
        db.unsentOrSentSheetJson(date)?.takeIf { js ->
            val o = org.json.JSONObject(js)
            val savedEnd = if (o.has("day_end")) o.getLong("day_end") else o.optLong("end", 0L)
            val dayEnd = day.endedAt?.let { roundTo5(it) } ?: 0L
            !(dayEnd > savedEnd)
        }
    }
    val lines = remember(day.id) {
        mutableStateListOf<SheetLine>().also {
            it.addAll(if (savedJson != null) savedSheetLines(savedJson, siteMap) else sheetLines(db, day, now, siteMap, commuteKm(ctx), Prefs.usesPrivateCar(ctx)))
        }
    }
    val tick = remember { mutableStateOf(0) }
    var editRange by remember { mutableStateOf<Pair<Long, Long>?>(null) }
    val start = lines.firstOrNull()?.from ?: day.startedAt
    val end = lines.lastOrNull()?.to ?: (day.endedAt ?: now)
    val brk = db.segmentsOfDay(day.id).filter { it.kind == "break" && it.endedAt != null }.sumOf { it.endedAt!! - it.startedAt }
    val ruleMin = maxOf(pauseRuleMinutes(end - start), (brk / 60_000L).toInt())
    var pause by remember(day.id) { mutableStateOf((db.dayPause(day.id) ?: ruleMin).toString()) }
    val pauseMin = pause.trim().toIntOrNull()?.coerceIn(0, 600) ?: 0
    val paidMs = maxOf(0L, end - start - pauseMin * 60_000L)
    val privKm = lines.filter { it.kind == "travel" && it.vehicle == "privat" }.sumOf { kmValue(it.km) ?: 0.0 }
    val state = db.sheetState(date)
    val privateCar = Prefs.usesPrivateCar(ctx)
    fun afterFirma(i: Int) = lines[i].kind == "travel" && i > 0 && lines[i - 1].kind != "travel" && lines[i - 1].siteId?.let { siteMap[it]?.system } in listOf("firma", "lager")
    val openQuestions = key(tick.value) { lines.indices.count { afterFirma(it) && lines[it].vehicle.isEmpty() } }
    val openStops = key(tick.value) { db.pendingStops(day.id) }
    val endQuestion = key(tick.value) { endNeedsConfirm(day.endedAt, day.startedAt, lines.lastOrNull()?.to, ZoneId.systemDefault()) }
    editRange?.let { (ef, et) ->
        LineEditDialog(
            from = ef, to = et,
            minFrom = lines.firstOrNull()?.from ?: ef, maxTo = lines.lastOrNull()?.to ?: et,
            siteMap = siteMap,
            onPick = { a, b, kind, label, siteId ->
                lines.overwriteRange(a, b, kind, label, siteId, if (privateCar) "privat" else "firma")
                // Halte ohne Namen in diesem Zeitraum sind damit geklärt.
                for (s in db.pendingStops(day.id)) if (s.startedAt < b && (s.endedAt ?: Long.MAX_VALUE) > a) db.finishStop(s.id, null)
                tick.value++
                editRange = null
            },
            onDismiss = { editRange = null },
        )
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Zettel für den Tag") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("${hmOf(start)} bis ${hmOf(end)} Uhr", fontWeight = FontWeight.Bold, fontSize = 18.sp)
                if (endQuestion) {
                    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(Color(0xFFFDECEA)).padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Der Tag lief bis Mitternacht, weil er nicht beendet wurde. Das ist wahrscheinlich nicht dein Feierabend. Wann hast du aufgehört?", fontWeight = FontWeight.Bold, color = Color(0xFFB3261E))
                        Button(onClick = {
                            val z = ZoneId.systemDefault()
                            val d16 = Instant.ofEpochMilli(day.startedAt).atZone(z).toLocalDate().atTime(16, 0).atZone(z).toInstant().toEpochMilli()
                            val last = lines.last()
                            pickTime(ctx, maxOf(last.from, d16)) { t -> lines.setBoundary(ctx, lines.lastIndex, true, t); tick.value++ }
                        }, modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)) { Text("Feierabend wählen", fontWeight = FontWeight.Bold) }
                        Text("Liegt dein Feierabend vor dem Beginn der letzten Zeile, ändere unten zuerst das „von“ dieser Zeile.", fontSize = 13.sp)
                    }
                }
                lines.forEachIndexed { i, l ->
                    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(Color(0xFFF1F3F5)).padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(l.label, fontWeight = FontWeight.Bold)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            androidx.compose.material3.OutlinedButton(onClick = { pickTime(ctx, l.from) { t -> lines.setBoundary(ctx, i, false, t); tick.value++ } }, colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(contentColor = Color(0xFF1B1C1E)), border = androidx.compose.foundation.BorderStroke(1.5.dp, Color(0xFF1B1C1E))) { Text("von ${hmOf(l.from)}", fontWeight = FontWeight.Bold) }
                            androidx.compose.material3.OutlinedButton(onClick = { pickTime(ctx, l.to) { t -> lines.setBoundary(ctx, i, true, t); tick.value++ } }, colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(contentColor = Color(0xFF1B1C1E)), border = androidx.compose.foundation.BorderStroke(1.5.dp, Color(0xFF1B1C1E))) { Text("bis ${hmOf(l.to)}", fontWeight = FontWeight.Bold) }
                        }
                        TextButton(onClick = { editRange = l.from to l.to }) { Text("Baustelle oder Zeitraum ändern ▼", fontSize = 13.sp) }
                        if (l.kind == "travel" && privateCar && afterFirma(i)) {
                            Text("Womit bist du hier gefahren?", fontSize = 14.sp)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                for ((v, sym, name) in listOf(Triple("privat", "🏎️", "Privatauto"), Triple("firma", "🚐", "Firmenwagen"))) {
                                    val on = l.vehicle == v
                                    Button(
                                        onClick = { l.vehicle = v; tick.value++ },
                                        modifier = Modifier.weight(1f).height(72.dp),
                                        colors = ButtonDefaults.buttonColors(containerColor = if (on) Color(0xFF1B1C1E) else Color.White, contentColor = if (on) Color.White else Color(0xFF1B1C1E)),
                                        border = androidx.compose.foundation.BorderStroke(2.dp, Color(0xFF1B1C1E)),
                                    ) { Column(horizontalAlignment = Alignment.CenterHorizontally) { Text(sym, fontSize = 26.sp); Text(name, fontWeight = FontWeight.Bold, fontSize = 13.sp) } }
                                }
                            }
                        }
                        var detail by remember { mutableStateOf(false) }
                        if (l.kind == "travel" && privateCar) {
                            TextButton(onClick = { detail = !detail }) { Text(if (detail) "Fahrzeug und km ausblenden ▲" else "Fahrzeug und km ändern ▼", fontSize = 13.sp) }
                        }
                        if (l.kind == "travel" && privateCar && detail) {
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                FilterChip(selected = l.vehicle == "privat", onClick = { l.vehicle = "privat"; tick.value++ }, label = { Text("Privatauto") })
                                FilterChip(selected = l.vehicle == "firma", onClick = { l.vehicle = "firma"; tick.value++ }, label = { Text("Firmenauto") })
                            }
                            OutlinedTextField(
                                value = l.km,
                                onValueChange = { l.km = it; tick.value++ },
                                label = { Text("Kilometer") },
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                modifier = Modifier.width(160.dp),
                            )
                        }
                    }
                }
                if (lines.isNotEmpty()) {
                    androidx.compose.material3.OutlinedButton(onClick = { editRange = lines.last().from to lines.last().to }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp), colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(contentColor = Color(0xFF1B1C1E)), border = androidx.compose.foundation.BorderStroke(1.5.dp, Color(0xFF1B1C1E))) { Text("+ Baustelle einfügen", fontWeight = FontWeight.Bold) }
                }
                OutlinedTextField(
                    value = pause,
                    onValueChange = { pause = it.filter { ch -> ch.isDigit() }.take(3) },
                    label = { Text("Pause in Minuten") },
                    supportingText = { Text("Vorschlag nach Regel: $ruleMin Min. Du kannst es ändern.") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.width(220.dp),
                )
                if (endQuestion) Text("Bitte oben sagen, wann du aufgehört hast.", color = Color(0xFFB3261E), fontWeight = FontWeight.Bold)
                if (openQuestions > 0) Text("Bitte oben antworten: Womit bist du von Firma oder Lager gefahren?", color = Color(0xFFB3261E), fontWeight = FontWeight.Bold)
                if (openStops.isNotEmpty()) {
                    Text("Diese Halte haben noch keinen Namen. Bitte wählen, wo du warst, oder so lassen:", color = Color(0xFFB3261E), fontWeight = FontWeight.Bold)
                    for (s in openStops) {
                        val a = roundTo5(s.startedAt)
                        val b = maxOf(roundTo5(s.endedAt ?: end), a + 300_000L)
                        androidx.compose.material3.OutlinedButton(onClick = { editRange = a to b }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
                            Text("${stopFmt.format(Instant.ofEpochMilli(a))} bis ${stopFmt.format(Instant.ofEpochMilli(b))} Uhr · Wählen")
                        }
                    }
                    TextButton(onClick = { for (s in openStops) db.finishStop(s.id, null); tick.value++ }) { Text("Alle so lassen (wie Fahrt)") }
                }
                key(tick.value) {
                    Text(if (privateCar) "Bezahlt: ${formatDuration(paidMs)} h · Privatauto: ${String.format(java.util.Locale.GERMANY, "%.1f", privKm)} km" else "Bezahlt: ${formatDuration(paidMs)} h", fontWeight = FontWeight.Bold)
                }
                if (state == 0) Text("Zettel ist vorgemerkt und geht ab, sobald Internet da ist.", color = Color(0xFF6A6F75), fontSize = 13.sp)
                if (state == 1) Text("Zettel wurde abgegeben. Du kannst ihn ändern und noch einmal abgeben.", color = Color(0xFF6A6F75), fontSize = 13.sp)
            }
        },
        confirmButton = {
            Button(enabled = openQuestions == 0 && !endQuestion && openStops.isEmpty(), onClick = {
                for (l in lines) if (l.kind == "travel") db.saveTripMark(day.id, l.from, l.vehicle, kmValue(l.km))
                db.saveDayPause(day.id, pauseMin)
                queueSheetJson(db, day, start, end, pauseMin, lines)
                SyncWorker.enqueue(ctx)
                onDismiss()
            }) { Text("Stimmt – abgeben") }
        },
        dismissButton = {
            Row {
                TextButton(onClick = onDismiss) { Text("Später") }
            }
        },
    )
}

/** Knopf „Zettel“ für einen Tag: öffnet den Zettel zum Prüfen und Abgeben. */
@Composable
fun SheetButton(day: DayRow, now: Long, siteMap: Map<Long, SiteRow>, onEndDay: (() -> Unit)? = null) {
    var open by remember { mutableStateOf(false) }
    var needEnd by remember { mutableStateOf(false) }
    var version by remember { mutableIntStateOf(0) }
    val ctx = LocalContext.current
    val date = Instant.ofEpochMilli(day.startedAt).atZone(ZoneId.systemDefault()).toLocalDate()
    if (isDayLocked(Db.get(ctx), date)) {
        Text("Dieser Tag ist abgeschlossen. Änderungen macht nur der Chef.", color = Color(0xFF6A6F75), fontSize = 13.sp)
        return
    }
    val sent = key(version, open) { Db.get(ctx).sheetState(date.toString()) != null }
    if (sent) {
        androidx.compose.material3.OutlinedButton(onClick = { open = true }, modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp), colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(contentColor = Color(0xFF4A4F55)), border = androidx.compose.foundation.BorderStroke(1.5.dp, Color(0xFF9AA0A6))) {
            Text("✅ Zettel abgegeben – korrigieren", fontWeight = FontWeight.Bold)
        }
    } else {
        Button(onClick = { if (day.endedAt == null && onEndDay != null) needEnd = true else open = true }, modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp), colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFF5C400), contentColor = Color(0xFF1B1C1E))) {
            Text("📋 Zettel abgeben", fontWeight = FontWeight.ExtraBold)
        }
    }
    if (needEnd) {
        AlertDialog(
            onDismissRequest = { needEnd = false },
            title = { Text("Erst Tag beenden") },
            text = { Text("Dein Tag läuft noch. Beende ihn zuerst, danach kannst du den Zettel abgeben.") },
            confirmButton = { TextButton(onClick = { needEnd = false; onEndDay?.invoke() }) { Text("Tag beenden", fontWeight = FontWeight.Bold) } },
            dismissButton = { TextButton(onClick = { needEnd = false }) { Text("Abbrechen") } },
        )
    }
    if (open) SheetDialog(day, now, siteMap, onDismiss = { open = false; version++ })
}

/** Knopf „Woche abgeben“: schickt die Zettel von Montag bis heute ab und sperrt die Woche für Änderungen. */
@Composable
fun WeekSubmitButton(now: Long, siteMap: Map<Long, SiteRow>) {
    val ctx = LocalContext.current
    val db = remember { Db.get(ctx) }
    var confirm by remember { mutableStateOf(false) }
    var doneMsg by remember { mutableStateOf<String?>(null) }
    val today = java.time.LocalDate.now()
    val weekStart = weekStartOf(today)
    if (db.isWeekClosed(weekStart) && doneMsg == null) {
        Text("Diese Woche ist abgegeben.", color = Color(0xFF6A6F75), fontSize = 13.sp)
        return
    }
    androidx.compose.material3.OutlinedButton(onClick = { confirm = true }, modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp), colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(contentColor = Color(0xFF1B1C1E)), border = androidx.compose.foundation.BorderStroke(2.dp, Color(0xFF1B1C1E))) {
        Text("✅ Woche abgeben", fontWeight = FontWeight.Bold)
    }
    doneMsg?.let { Text(it, color = Color(0xFF2E7D32), fontSize = 14.sp) }
    if (confirm) {
        AlertDialog(
            onDismissRequest = { confirm = false },
            title = { Text("Woche abgeben?") },
            text = { Text("Alle Zettel von Montag bis heute gehen an den Chef. Danach kannst du diese Tage nicht mehr ändern.") },
            confirmButton = {
                Button(onClick = {
                    confirm = false
                    val zone = ZoneId.systemDefault()
                    val monday = java.time.LocalDate.parse(weekStart)
                    var n = 0
                    var d = monday
                    while (!d.isAfter(today)) {
                        val from = d.atStartOfDay(zone).toInstant().toEpochMilli()
                        val to = d.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
                        for (day in db.daysOnDate(from, to)) { queueSheetFor(db, day, now, siteMap, commuteKm(ctx)); n++ }
                        d = d.plusDays(1)
                    }
                    db.closeWeek(weekStart)
                    SyncWorker.enqueue(ctx)
                    doneMsg = "Woche abgegeben ($n Tage)."
                }) { Text("Ja, abgeben") }
            },
            dismissButton = { TextButton(onClick = { confirm = false }) { Text("Abbrechen") } },
        )
    }
}

/** Offene Zettel: alle Tage mit Aufzeichnung ohne Zettel. Bleibt stehen, bis alle abgegeben sind. */
@Composable
fun UnsubmittedWarning(db: Db) {
    val missing = remember(System.currentTimeMillis() / 60_000L) { openSheetDays(db) }
    if (missing.isEmpty()) return
    val fmt = java.time.format.DateTimeFormatter.ofPattern("dd.MM.")
    val shown = missing.take(6).joinToString(", ") { fmt.format(it) }
    val more = if (missing.size > 6) " und ${missing.size - 6} weitere" else ""
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Color(0xFFFFE3E0)).padding(12.dp)) {
        Text("Zettel fehlen: $shown$more", fontWeight = FontWeight.Bold, color = Color(0xFFB3261E))
        Text("Bitte abgeben. Wische nach links zu dem Tag und tippe „Zettel abgeben“.", fontSize = 13.sp)
    }
}
