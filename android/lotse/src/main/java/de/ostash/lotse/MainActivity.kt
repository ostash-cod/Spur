package de.ostash.lotse

import android.Manifest
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlin.math.PI
import kotlin.math.sin

private val Anthrazit = Color(0xFF2B2D31)
private val Gelb = Color(0xFFFFC400)
private val Hintergrund = Color(0xFFF7F4EA)
private val Karte = Color(0xFFFFFFFF)

class MainActivity : ComponentActivity() {
    private val vm: LotseViewModel by viewModels()

    override fun onStart() {
        super.onStart()
        vm.onAppVisible()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme(
                colorScheme = lightColorScheme(
                    primary = Gelb, onPrimary = Anthrazit, background = Hintergrund, onBackground = Anthrazit,
                    surface = Karte, onSurface = Anthrazit, secondary = Anthrazit, onSecondary = Color.White,
                ),
            ) {
                LotseApp(vm)
            }
        }
    }

    override fun onStop() {
        vm.appVisible = false
        // Im Gesprächsmodus bleibt Lotse auch bei gesperrtem Bildschirm am Zuhören.
        if (!vm.conversation) vm.cancelListening()
        super.onStop()
    }
}

/** Farbe des Rings: Blau (neu) → Grün → Gelb → Orange → Dunkelrot (voll). */
fun ringColor(percent: Int): Color {
    val stops = listOf(
        0f to Color(0xFF2F6FDE), 25f to Color(0xFF2EA84F), 50f to Color(0xFFF2C200),
        75f to Color(0xFFF08A00), 100f to Color(0xFF9E1B1B),
    )
    val p = percent.coerceIn(0, 100).toFloat()
    for (i in 0 until stops.size - 1) {
        val (a, ca) = stops[i]
        val (b, cb) = stops[i + 1]
        if (p <= b) return lerp(ca, cb, ((p - a) / (b - a)).coerceIn(0f, 1f))
    }
    return stops.last().second
}

@Composable
fun LotseApp(vm: LotseViewModel) {
    var showSettings by remember { mutableStateOf(false) }
    if (!vm.setUp || showSettings) {
        SettingsScreen(vm, firstTime = !vm.setUp, onClose = { showSettings = false })
    } else {
        // Zwei Seiten zum Wischen: Gespräch und Notizen. Weitere Seiten (Kalender, Whiteboard …) kommen hier dazu.
        val pager = rememberPagerState(pageCount = { 2 })
        val context = androidx.compose.ui.platform.LocalContext.current
        // Meldungen für Erinnerungen erlauben (ab Android 13), sobald eine Notiz mit Erinnerung vorgeschlagen wird.
        val notifPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { _ -> }
        LaunchedEffect(vm.pending) {
            val p = vm.pending
            if (p?.kind == "notiz" && p.kontakt.isNotBlank() && android.os.Build.VERSION.SDK_INT >= 33 &&
                context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED
            ) notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
        Box(Modifier.fillMaxSize()) {
            HorizontalPager(state = pager, modifier = Modifier.fillMaxSize()) { page ->
                if (page == 0) MainScreen(vm, onSettings = { showSettings = true }) else NotizenScreen(vm)
            }
            // Zwei Punkte oben: auf welcher Seite bin ich?
            Row(Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(top = 1.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                for (i in 0 until 2) {
                    Box(Modifier.size(7.dp).background(if (pager.currentPage == i) Anthrazit else Anthrazit.copy(alpha = 0.25f), CircleShape))
                }
            }
        }
    }
}

@Composable
fun NotizenScreen(vm: LotseViewModel) {
    Column(Modifier.fillMaxSize().background(Hintergrund).statusBarsPadding().navigationBarsPadding().padding(horizontal = 14.dp)) {
        Text("Notizen", fontSize = 26.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 18.dp, bottom = 4.dp))
        Text("Wisch nach rechts zurück zum Gespräch.", fontSize = 15.sp, color = Anthrazit.copy(alpha = 0.6f), modifier = Modifier.padding(bottom = 10.dp))
        if (vm.notizen.isEmpty()) {
            Text(
                "Noch nichts gemerkt. Sag zum Beispiel: „Merk dir: Fliesenkleber bei Vahl bestellen“ oder „Erinner mich morgen um 7 Uhr an den Silikon.“",
                fontSize = 20.sp, color = Anthrazit.copy(alpha = 0.7f), modifier = Modifier.padding(top = 16.dp),
            )
        }
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            items(vm.notizen.toList()) { n ->
                Card(colors = CardDefaults.cardColors(containerColor = Karte), border = BorderStroke(1.dp, Anthrazit.copy(alpha = 0.12f)), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(n.text, fontSize = 20.sp)
                        if (n.erinnerung.isNotBlank()) Text("${if (n.wichtig) "Wichtig. " else ""}Erinnerung: ${Reminders.nice(n.erinnerung)}", fontSize = 16.sp, color = Anthrazit.copy(alpha = 0.7f))
                        Button(
                            onClick = { vm.notizErledigt(n) },
                            colors = ButtonDefaults.buttonColors(containerColor = Gelb, contentColor = Anthrazit),
                        ) { Text("Erledigt", fontSize = 17.sp) }
                    }
                }
            }
        }
        val context = androidx.compose.ui.platform.LocalContext.current
        if (vm.notizen.any { it.erinnerung.isNotBlank() } && !Reminders.meldungenErlaubt(context)) {
            Text(
                "Meldungen für Lotse sind ausgeschaltet. So kann ich dich nicht erinnern. Bitte in den Android-Einstellungen bei Lotse einschalten.",
                color = Color(0xFFB3261E), fontSize = 17.sp, modifier = Modifier.padding(vertical = 6.dp),
            )
        }
        vm.info?.let { Text(it, color = Color(0xFFB3261E), fontSize = 17.sp, modifier = Modifier.padding(vertical = 6.dp)) }
    }
}

@Composable
fun MainScreen(vm: LotseViewModel, onSettings: () -> Unit) {
    var askNew by remember { mutableStateOf(false) }
    var typed by remember { mutableStateOf("") }
    val micPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) vm.startListening() else vm.info = "Ohne Mikrofon kann ich dich nicht hören."
    }
    // Gesprächsmodus: erst Mikrofon, dann (ab Android 13) die Meldung „Lotse hört zu“ erlauben, dann loslegen.
    val notifPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { _ -> vm.startConversation() }
    val micForConversation = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (!ok) vm.info = "Ohne Mikrofon kann ich dich nicht hören."
        else if (android.os.Build.VERSION.SDK_INT >= 33) notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        else vm.startConversation()
    }
    val contactsPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) vm.contactsGranted() else vm.info = "Ohne Kontakte finde ich die Nummer nicht."
    }
    val context = androidx.compose.ui.platform.LocalContext.current
    val listState = rememberLazyListState()
    // Briefkasten: alle 30 Sekunden nachsehen, solange die App sichtbar ist.
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(lifecycleOwner) {
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) { vm.checkBriefkasten(); delay(30_000) }
        }
    }
    LaunchedEffect(vm.messages.size, vm.partial, vm.pending) {
        val n = vm.messages.size + (if (vm.partial.isNotBlank()) 1 else 0) + (if (vm.pending != null) 1 else 0)
        if (n > 0) listState.scrollToItem(n - 1)
    }

    Column(Modifier.fillMaxSize().background(Hintergrund).statusBarsPadding().navigationBarsPadding().imePadding().padding(horizontal = 14.dp)) {
        // Oben: Projekt links, Ring „Neuer Lotse“ rechts
        Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            var open by remember { mutableStateOf(false) }
            Box {
                Button(
                    onClick = { open = true },
                    colors = ButtonDefaults.buttonColors(containerColor = Gelb, contentColor = Anthrazit),
                    shape = RoundedCornerShape(14.dp),
                ) { Text("Projekt: ${vm.project}  ▾", fontSize = 18.sp, fontWeight = FontWeight.SemiBold) }
                DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                    for (p in Prefs.PROJECTS) {
                        DropdownMenuItem(text = { Text(p, fontSize = 20.sp) }, onClick = { vm.chooseProject(p); open = false })
                    }
                }
            }
            Spacer(Modifier.weight(1f))
            TextButton(onClick = onSettings) { Text("Einstellungen", fontSize = 16.sp, color = Anthrazit) }
            Spacer(Modifier.size(6.dp))
            NewLotseRing(vm.percent) { askNew = true }
        }

        // Gespräch
        LazyColumn(Modifier.weight(1f).fillMaxWidth().padding(vertical = 8.dp), state = listState, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (vm.messages.isEmpty() && vm.partial.isBlank()) {
                item {
                    Text(
                        "Tippe auf den gelben Knopf und sprich. Zum Beispiel: „Was ist offen?“, „Ruf Herrn Bauer an“ oder „WhatsApp an Herrn Bauer, wir sind in zwei Stunden da.“",
                        fontSize = 20.sp, color = Anthrazit.copy(alpha = 0.7f), modifier = Modifier.padding(top = 24.dp),
                    )
                }
            }
            items(vm.messages) { m -> Bubble(m) }
            if (vm.partial.isNotBlank()) item { Bubble(Msg("user", vm.partial), faded = true) }
            vm.pending?.let { p ->
                item {
                    PendingCard(
                        p,
                        onAskContacts = { contactsPermission.launch(Manifest.permission.READ_CONTACTS) },
                        onOpen = { chosen -> vm.confirm(p, chosen) },
                        onNo = { vm.cancelPending() },
                    )
                }
            }
            if (vm.busy) item { Text("Lotse denkt nach …", fontSize = 18.sp, color = Anthrazit.copy(alpha = 0.7f)) }
        }

        vm.info?.let { Text(it, color = Color(0xFFB3261E), fontSize = 17.sp, modifier = Modifier.padding(bottom = 6.dp)) }

        // Wellenlinie: gerade = ich höre nichts, Wellen = ich höre dich
        WaveLine(listening = vm.listening, level = vm.level)

        // Schreiben statt Sprechen
        Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = typed, onValueChange = { typed = it }, modifier = Modifier.weight(1f),
                placeholder = { Text("oder tippen …", fontSize = 18.sp) }, singleLine = false, maxLines = 3,
                textStyle = androidx.compose.ui.text.TextStyle(fontSize = 18.sp),
            )
            Spacer(Modifier.size(8.dp))
            Button(
                onClick = { vm.send(typed); typed = "" }, enabled = typed.isNotBlank() && !vm.busy,
                colors = ButtonDefaults.buttonColors(containerColor = Anthrazit, contentColor = Color.White),
            ) { Text("Senden", fontSize = 16.sp) }
        }

        // Großer Sprech-Knopf
        Box(Modifier.fillMaxWidth().padding(vertical = 10.dp), contentAlignment = Alignment.Center) {
            val label = when {
                vm.listening -> "Fertig"
                vm.busy -> "…"
                else -> "Sprechen"
            }
            Box(
                Modifier.size(104.dp).background(if (vm.listening) Color(0xFFD93025) else Gelb, CircleShape)
                    .clickable(enabled = !vm.busy) {
                        when {
                            vm.listening -> vm.finishListening()
                            else -> {
                                val granted = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED
                                if (granted) vm.startListening() else micPermission.launch(Manifest.permission.RECORD_AUDIO)
                            }
                        }
                    },
                contentAlignment = Alignment.Center,
            ) { Text(label, fontSize = 22.sp, fontWeight = FontWeight.Bold, color = if (vm.listening) Color.White else Anthrazit) }
            if (vm.listening && !vm.conversation) {
                TextButton(onClick = { vm.cancelListening() }, modifier = Modifier.align(Alignment.CenterEnd)) { Text("Abbrechen", fontSize = 16.sp, color = Anthrazit) }
            }
            // Gesprächsmodus: einmal antippen, dann Bildschirm sperren und weiterreden
            if (vm.conversation) {
                Button(
                    onClick = { vm.stopConversation() }, modifier = Modifier.align(Alignment.CenterStart),
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFD93025), contentColor = Color.White),
                ) { Text("Gespräch\nbeenden", fontSize = 15.sp) }
            } else {
                OutlinedButton(
                    onClick = {
                        val granted = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED
                        if (!granted) micForConversation.launch(Manifest.permission.RECORD_AUDIO)
                        else if (android.os.Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                        else vm.startConversation()
                    },
                    enabled = !vm.busy, modifier = Modifier.align(Alignment.CenterStart),
                ) { Text("Gespräch", fontSize = 16.sp, color = Anthrazit) }
            }
        }
        if (vm.conversation) Text("Gespräch läuft: Lotse hört nach jeder Antwort zu. Sag „Tschüss“ zum Beenden.", fontSize = 15.sp, color = Anthrazit.copy(alpha = 0.7f))
    }

    if (askNew) {
        AlertDialog(
            onDismissRequest = { askNew = false },
            title = { Text("Neuer Lotse?", fontSize = 22.sp) },
            text = { Text("Das Gespräch wird geschlossen und ein frisches beginnt. Die Zusammenfassung im Drive kommt im nächsten Paket.", fontSize = 18.sp) },
            confirmButton = { TextButton(onClick = { vm.newLotse(); askNew = false }) { Text("Ja, neu starten", fontSize = 18.sp) } },
            dismissButton = { TextButton(onClick = { askNew = false }) { Text("Nein", fontSize = 18.sp) } },
        )
    }
}

@Composable
fun Bubble(m: Msg, faded: Boolean = false) {
    val mine = m.role == "user"
    Row(Modifier.fillMaxWidth(), horizontalArrangement = if (mine) Arrangement.End else Arrangement.Start) {
        Card(
            colors = CardDefaults.cardColors(containerColor = if (mine) Gelb.copy(alpha = if (faded) 0.45f else 1f) else Karte),
            shape = RoundedCornerShape(16.dp),
            border = if (mine) null else BorderStroke(1.dp, Anthrazit.copy(alpha = 0.12f)),
            modifier = Modifier.fillMaxWidth(0.9f),
        ) { Text(m.text, fontSize = 20.sp, color = Anthrazit, modifier = Modifier.padding(14.dp)) }
    }
}

@Composable
fun PendingCard(p: Pending, onAskContacts: () -> Unit, onOpen: (Contacts.Match?) -> Unit, onNo: () -> Unit) {
    val title = when (p.kind) {
        "mail" -> "E-Mail an ${p.kontakt}"
        "anruf" -> "Anruf bei ${p.kontakt}"
        "agent" -> "Auftrag an ${agentName(p.kontakt)}"
        "notiz" -> if (p.kontakt.isNotBlank()) "${if (p.wichtig) "WICHTIG. " else ""}Notiz mit Erinnerung: ${Reminders.nice(p.kontakt)}" else "Notiz für dich"
        else -> "WhatsApp an ${p.kontakt}"
    }
    val goLabel = when (p.kind) {
        "mail" -> "Gut – Mail öffnen"
        "anruf" -> "Telefon öffnen"
        "agent" -> "Gut – Auftrag ablegen"
        "notiz" -> "Gut – Notiz speichern"
        else -> "Gut – WhatsApp öffnen"
    }
    val noLabel = if (p.kind == "anruf") "Nein, nicht anrufen" else if (p.kind == "agent") "Nein, nicht ablegen" else if (p.kind == "notiz") "Nein, nicht speichern" else "Nein, nicht senden"
    val gelb = ButtonDefaults.buttonColors(containerColor = Gelb, contentColor = Anthrazit)
    Card(colors = CardDefaults.cardColors(containerColor = Karte), border = BorderStroke(2.dp, Gelb), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            if (p.betreff.isNotBlank()) Text(p.betreff, fontSize = 19.sp, fontWeight = FontWeight.SemiBold)
            if (p.text.isNotBlank()) Text(p.text, fontSize = 20.sp)
            when {
                p.kind == "agent" || p.kind == "notiz" -> Button(onClick = { onOpen(null) }, colors = gelb, modifier = Modifier.fillMaxWidth()) { Text(goLabel, fontSize = 18.sp) }
                p.needContacts -> Button(onClick = onAskContacts, colors = gelb) { Text("Kontakte erlauben", fontSize = 18.sp) }
                p.matches.isEmpty() -> Text(
                    if (p.kind == "mail") "Ich finde keine E-Mail-Adresse für „${p.kontakt}“ in deinen Kontakten." else "Ich finde „${p.kontakt}“ nicht in deinen Kontakten.",
                    fontSize = 18.sp, color = Color(0xFFB3261E),
                )
                p.matches.size == 1 -> Button(onClick = { onOpen(null) }, colors = gelb, modifier = Modifier.fillMaxWidth()) {
                    Text("$goLabel (${p.matches[0].name})", fontSize = 18.sp)
                }
                else -> {
                    Text("Welcher Kontakt? Sag „den zweiten“ oder tippe.", fontSize = 18.sp)
                    p.matches.forEachIndexed { i, m ->
                        Button(onClick = { onOpen(m) }, colors = gelb, modifier = Modifier.fillMaxWidth()) {
                            Text("${i + 1}. ${m.name} · ${m.value}", fontSize = 17.sp)
                        }
                    }
                }
            }
            OutlinedButton(onClick = onNo, modifier = Modifier.fillMaxWidth()) { Text(noLabel, fontSize = 17.sp, color = Anthrazit) }
        }
    }
}

private fun agentName(key: String) = when (key) {
    "beleg" -> "Belegagent"
    "akquise" -> "Akquiseagent"
    "bau" -> "Bauagent"
    "info" -> "Infoagent"
    "hammer" -> "Hammer-Agent"
    else -> key
}

@Composable
fun NewLotseRing(percent: Int, onClick: () -> Unit) {
    val color = ringColor(percent)
    Box(Modifier.size(56.dp).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
        Canvas(Modifier.fillMaxSize().padding(4.dp)) {
            val w = 6.dp.toPx()
            drawCircle(Anthrazit.copy(alpha = 0.12f), style = Stroke(w))
            // Start oben bei 12 Uhr, wächst im Uhrzeigersinn
            drawArc(color, startAngle = -90f, sweepAngle = 360f * percent.coerceIn(0, 100) / 100f, useCenter = false, style = Stroke(w, cap = StrokeCap.Round), size = Size(size.width, size.height))
        }
        Text("$percent", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = Anthrazit)
    }
}

@Composable
fun WaveLine(listening: Boolean, level: Float) {
    val t = rememberInfiniteTransition(label = "wave")
    val phase by t.animateFloat(0f, (2 * PI).toFloat(), infiniteRepeatable(tween(900, easing = LinearEasing), RepeatMode.Restart), label = "phase")
    Canvas(Modifier.fillMaxWidth().height(44.dp)) {
        val mid = size.height / 2
        if (!listening) {
            drawLine(Anthrazit.copy(alpha = 0.35f), Offset(0f, mid), Offset(size.width, mid), strokeWidth = 3.dp.toPx(), cap = StrokeCap.Round)
        } else {
            val amp = (4f + level * (size.height / 2 - 6f)).coerceAtMost(size.height / 2 - 2f)
            val path = Path()
            val step = 6f
            var x = 0f
            path.moveTo(0f, mid)
            while (x <= size.width) {
                val envelope = sin((x / size.width) * PI.toFloat())
                path.lineTo(x, mid + sin(x / 28f + phase) * amp * envelope)
                x += step
            }
            drawPath(path, Color(0xFFD93025), style = Stroke(4.dp.toPx(), cap = StrokeCap.Round))
        }
    }
}

@Composable
fun SettingsScreen(vm: LotseViewModel, firstTime: Boolean, onClose: () -> Unit) {
    val context = androidx.compose.ui.platform.LocalContext.current
    var server by remember { mutableStateOf(Prefs.serverUrl(context)) }
    var key by remember { mutableStateOf(Prefs.key(context)) }
    Column(
        Modifier.fillMaxSize().background(Hintergrund).statusBarsPadding().navigationBarsPadding().imePadding().padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text(if (firstTime) "Willkommen bei Lotse" else "Einstellungen", fontSize = 28.sp, fontWeight = FontWeight.Bold)
        if (firstTime) Text("Trage einmal die Adresse deines Spur-Servers und den Lotse-Schlüssel ein. Den Schlüssel erzeugst du am Desktop in Spur unter Einstellungen, Lotse.", fontSize = 18.sp)
        OutlinedTextField(server, { server = it }, label = { Text("Serveradresse") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
        OutlinedTextField(key, { key = it }, label = { Text("Lotse-Schlüssel (beginnt mit spur_lt_)") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("Antworten vorlesen", fontSize = 20.sp, modifier = Modifier.weight(1f))
            Switch(vm.readAloud, { vm.changeReadAloud(it) })
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Deutsch üben", fontSize = 20.sp)
                Text("Lotse sagt dir bessere Formulierungen", fontSize = 15.sp, color = Anthrazit.copy(alpha = 0.7f))
            }
            Switch(vm.practice, { vm.changePractice(it) })
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Version ${Updater.installedName(context)}", fontSize = 20.sp)
                vm.updateText?.let { Text(it, fontSize = 15.sp, color = Anthrazit.copy(alpha = 0.7f)) }
                if (vm.updateProgress >= 0) Text("Lade … ${vm.updateProgress} %", fontSize = 15.sp)
            }
            if (vm.updateInfo != null) {
                Button(onClick = { vm.installUpdate() }, colors = ButtonDefaults.buttonColors(containerColor = Gelb, contentColor = Anthrazit)) { Text("Laden und installieren", fontSize = 15.sp) }
            } else {
                OutlinedButton(onClick = { vm.checkUpdate() }) { Text("Aktualisieren", fontSize = 16.sp, color = Anthrazit) }
            }
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Google-Spracherkennung", fontSize = 20.sp)
                Text(vm.recognizerLabel, fontSize = 15.sp, color = Anthrazit.copy(alpha = 0.7f))
            }
            Switch(vm.preferGoogle, { vm.changePreferGoogle(it) })
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Stimme", fontSize = 20.sp)
                Text(vm.voiceLabel, fontSize = 15.sp, color = Anthrazit.copy(alpha = 0.7f))
            }
            OutlinedButton(onClick = { vm.nextVoice() }) { Text("Nächste anhören", fontSize = 16.sp, color = Anthrazit) }
        }
        vm.info?.let { Text(it, fontSize = 17.sp, color = Anthrazit) }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Button(onClick = { vm.saveSetup(server, key); vm.testSetup() }, colors = ButtonDefaults.buttonColors(containerColor = Gelb, contentColor = Anthrazit)) { Text("Speichern und testen", fontSize = 18.sp) }
            if (!firstTime) OutlinedButton(onClick = onClose) { Text("Zurück", fontSize = 18.sp, color = Anthrazit) }
        }
        if (!firstTime) Spacer(Modifier.height(1.dp))
    }
}
