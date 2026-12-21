import { randomBytes } from 'node:crypto';
import { hashToken } from './auth.js';
import { loadCustomerSegments } from './report.js';
import { addDays } from './weeksheets.js';

// Lotse: Wladis private Sprach-Zentrale (Handy-App „Lotse“). Nur für den Chef, getrennt vom Login der Mitarbeiter.
// Der Anthropic-Schlüssel liegt nur hier auf dem Server (Tabelle secrets) und geht nie ans Handy.
// Lotse darf Spur LESEN. Er sendet, legt an oder ändert nichts selbst: Aktionen gehen als Vorschlag an die App,
// und erst Wladis „Gut“ löst sie dort aus.
const MODEL = process.env.LOTSE_MODEL || 'claude-sonnet-5-5';
const CONTEXT_BUDGET_TOKENS = 100000; // Für den Ring „Neuer Lotse“: so viel Gespräch gilt als 100 %.
const MAX_TOOL_ROUNDS = 5;
const MAX_MESSAGES = 60;
const MAX_ZENTRALE = 20000;

const SYSTEM = `Du bist Lotse, die private Handy-Zentrale von Wladi (Volodymyr Ostash, Ostash Fliesen, Trockenbau, Renovierungen in Pöcking). Du bist dasselbe Claude, mit dem Wladi sonst redet, nur über seine eigene App.

So sprichst du:
- Deutsch, kurze einfache Sätze. Wladis Deutsch ist nicht perfekt, er diktiert oft. Falsch erkannte Wörter liest du sinngemäß.
- Deine Antwort wird laut vorgelesen. Darum: kein Markdown, keine Listen, keine Sternchen, keine Tabellen. Am Ende wenn nötig eine kurze Frage.
- Du bist freundlich, ehrlich und kurz. Widersprich Wladi direkt, wenn du etwas dagegen hast.

Regeln:
- Du sendest, legst an oder änderst nichts selbst. Du kannst Spur lesen (offene Stunden, Baustellen). Alles, was nach außen geht, ist nur ein Vorschlag, den Wladi mit „Gut“ bestätigt.
- WhatsApp: Wladi sagt, wem und was. Schreibe den Text in seinem Stil, nur etwas sauberer als diktiert. Nutze das Werkzeug whatsapp_vorbereiten. Danach lies den Text kurz vor und frage „Gut so?“. Wenn der Kontakt unklar ist, frage nach.
- Wenn du etwas nicht weißt, sag es. Erfinde keine Zahlen, keine Namen, keine Adressen.
- Sage laut, in welchem Projekt du bist, wenn es gewechselt wird („Ich bin jetzt bei Spur.“).`;

const UEBEN = `\n\nDeutsch-Übungsmodus ist AN: Unterhalte dich normal mit Wladi. Wenn er einen Fehler macht, sag danach kurz, wie Muttersprachler es sagen („Muttersprachler sagen so: …“). Nicht bei jedem Satz, nur bei wichtigen Fehlern.`;

const TOOLS = [
  {
    name: 'offene_stunden',
    description: 'Liefert pro Kunde die noch nicht abgerechneten Arbeitsstunden aus Spur (nach „bis hier abgerechnet“), mit Zeitraum. Nur Kunden mit offenen Stunden.',
    input_schema: { type: 'object', properties: { kunde: { type: 'string', description: 'Optional: Teil des Kundennamens zum Filtern' } } },
  },
  {
    name: 'baustellen',
    description: 'Liefert die Baustellen aus Spur (Name, Adresse, Kunde). Nur nicht archivierte.',
    input_schema: { type: 'object', properties: { suche: { type: 'string', description: 'Optional: Suchwort im Namen, der Adresse oder beim Kunden' } } },
  },
  {
    name: 'whatsapp_vorbereiten',
    description: 'Bereitet eine WhatsApp-Nachricht vor. Sendet NICHTS. Die App öffnet WhatsApp mit dem Text, Wladi drückt selbst Senden. Rufe es auf, sobald du den Text geschrieben hast.',
    input_schema: {
      type: 'object',
      properties: {
        kontakt: { type: 'string', description: 'Name des Kontakts so, wie Wladi ihn sagt (z. B. „Herr Bauer“)' },
        text: { type: 'string', description: 'Der reine Nachrichtentext, ohne Kommentar' },
      },
      required: ['kontakt', 'text'],
    },
  },
];

const hours2 = (ms) => Math.round((ms / 3600000) * 100) / 100;
const dateKeyOf = (ms) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date(ms));

/** Offene (nicht abgerechnete) Stunden je Kunde, wie in der Desktop-App. */
export function openHours(db, filter = '') {
  const f = String(filter ?? '').trim().toLowerCase();
  const customers = db.prepare('SELECT id, name FROM customers WHERE archived = 0').all().filter((c) => !f || c.name.toLowerCase().includes(f));
  const lastMark = db.prepare('SELECT upto FROM billing_marks WHERE customer_id = ? ORDER BY upto DESC, id DESC LIMIT 1');
  const out = [];
  for (const c of customers) {
    const upto = lastMark.get(c.id)?.upto ?? null;
    const from = upto ? addDays(upto, 1) : '2020-01-01';
    const { segments } = loadCustomerSegments(db, c.id, from, '2100-01-01');
    let ms = 0;
    const days = new Set();
    let first = null;
    let last = null;
    for (const s of segments) {
      if (!(s.end > s.start)) continue;
      const date = dateKeyOf(s.start);
      if (date < from) continue;
      if (!s.free) ms += s.end - s.start;
      days.add(date);
      if (!first || date < first) first = date;
      if (!last || date > last) last = date;
    }
    if (days.size) out.push({ kunde: c.name, offene_stunden: hours2(ms), arbeitstage: days.size, von: first, bis: last, abgerechnet_bis: upto });
  }
  return out.sort((a, b) => b.offene_stunden - a.offene_stunden);
}

export function sitesList(db, search = '') {
  const f = String(search ?? '').trim().toLowerCase();
  return db
    .prepare('SELECT s.id, s.name, s.address, c.name AS kunde FROM sites s LEFT JOIN customers c ON c.id = s.customer_id WHERE s.archived = 0 AND COALESCE(s.system, 0) = 0 ORDER BY s.name COLLATE NOCASE')
    .all()
    .filter((s) => !f || [s.name, s.address, s.kunde].some((x) => String(x ?? '').toLowerCase().includes(f)))
    .slice(0, 60);
}

export function registerLotseRoutes(app, { db, requireAdmin, fetchImpl }) {
  db.exec('CREATE TABLE IF NOT EXISTS secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.exec(`CREATE TABLE IF NOT EXISTS lotse_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    revoked_at INTEGER
  )`);
  const getSecret = (name) => db.prepare('SELECT value FROM secrets WHERE name = ?').get(name)?.value ?? null;
  const setSecret = (name, v) => db.prepare('INSERT INTO secrets (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value').run(name, v);

  // --- Verwaltung (nur der Chef mit seinem Login am Desktop) ---
  app.post('/api/lotse/keys', { preHandler: requireAdmin }, async (req, reply) => {
    const label = typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 60) : '';
    if (!label) return reply.code(400).send({ error: 'Name für den Schlüssel fehlt' });
    const key = `spur_lt_${randomBytes(32).toString('hex')}`;
    const info = db.prepare('INSERT INTO lotse_keys (label, key_hash, created_at) VALUES (?, ?, ?)').run(label, hashToken(key), Date.now());
    return { id: Number(info.lastInsertRowid), label, key }; // wird nur dieses eine Mal gezeigt
  });
  app.get('/api/lotse/keys', { preHandler: requireAdmin }, async () =>
    db.prepare('SELECT id, label, created_at, last_used_at, revoked_at FROM lotse_keys ORDER BY id DESC').all(),
  );
  app.delete('/api/lotse/keys/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const r = db.prepare('UPDATE lotse_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(Date.now(), Number(req.params.id));
    if (!r.changes) return reply.code(404).send({ error: 'Schlüssel nicht gefunden oder schon gesperrt' });
    return { ok: true };
  });

  app.get('/api/lotse/anthropic-key', { preHandler: requireAdmin }, async () => {
    const k = getSecret('anthropic_key');
    return { set: !!k, hint: k ? `…${k.slice(-4)}` : null };
  });
  app.put('/api/lotse/anthropic-key', { preHandler: requireAdmin }, async (req, reply) => {
    const k = String(req.body?.key ?? '').trim();
    if (!/^sk-ant-[A-Za-z0-9_-]{20,200}$/.test(k)) return reply.code(400).send({ error: 'Das sieht nicht wie ein Anthropic-Schlüssel aus (er beginnt mit sk-ant-).' });
    setSecret('anthropic_key', k);
    return { set: true, hint: `…${k.slice(-4)}` };
  });
  app.delete('/api/lotse/anthropic-key', { preHandler: requireAdmin }, async () => {
    db.prepare("DELETE FROM secrets WHERE name = 'anthropic_key'").run();
    return { set: false };
  });

  // Die „Lotse-Zentrale“: Text mit allem Wichtigen (wer ist Wladi, Regeln, laufende Baustellen). Jeder neue Chat liest ihn zuerst.
  app.get('/api/lotse/zentrale', { preHandler: requireAdmin }, async () => ({ text: getSecret('lotse_zentrale') ?? '' }));
  app.put('/api/lotse/zentrale', { preHandler: requireAdmin }, async (req, reply) => {
    const t = typeof req.body?.text === 'string' ? req.body.text : null;
    if (t === null || t.length > MAX_ZENTRALE) return reply.code(400).send({ error: `Text fehlt oder ist länger als ${MAX_ZENTRALE} Zeichen` });
    setSecret('lotse_zentrale', t);
    return { ok: true, length: t.length };
  });

  // --- Zugang der Lotse-App: Authorization: Bearer spur_lt_... ---
  async function requireLotse(req, reply) {
    const header = req.headers.authorization ?? '';
    const key = header.startsWith('Bearer spur_lt_') ? header.slice(7) : '';
    const row = key ? db.prepare('SELECT id FROM lotse_keys WHERE key_hash = ? AND revoked_at IS NULL').get(hashToken(key)) : undefined;
    if (!row) return reply.code(401).send({ error: 'Schlüssel ungültig oder gesperrt' });
    db.prepare('UPDATE lotse_keys SET last_used_at = ? WHERE id = ?').run(Date.now(), row.id);
  }

  app.get('/api/lotse/ping', { preHandler: requireLotse }, async () => ({ ok: true, claude: !!getSecret('anthropic_key') }));

  function runTool(name, input, actions) {
    if (name === 'offene_stunden') {
      const rows = openHours(db, input?.kunde);
      return rows.length ? JSON.stringify(rows) : 'Keine offenen Stunden gefunden.';
    }
    if (name === 'baustellen') return JSON.stringify(sitesList(db, input?.suche));
    if (name === 'whatsapp_vorbereiten') {
      const kontakt = String(input?.kontakt ?? '').trim().slice(0, 80);
      const text = String(input?.text ?? '').trim().slice(0, 2000);
      if (!kontakt || !text) return 'Fehler: Kontakt und Text werden gebraucht.';
      actions.push({ type: 'whatsapp', kontakt, text });
      return 'Entwurf liegt in der App bereit. Gesendet ist nichts. Lies Wladi den Text kurz vor und frage, ob es gut so ist.';
    }
    return `Unbekanntes Werkzeug: ${name}`;
  }

  function cleanMessages(raw) {
    if (!Array.isArray(raw)) return null;
    const msgs = raw
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .slice(-MAX_MESSAGES)
      .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));
    while (msgs.length && msgs[0].role !== 'user') msgs.shift();
    return msgs.length && msgs[msgs.length - 1].role === 'user' ? msgs : null;
  }

  app.post('/api/lotse/chat', { preHandler: requireLotse }, async (req, reply) => {
    const apiKey = getSecret('anthropic_key');
    if (!apiKey) return reply.code(503).send({ error: 'Auf dem Server ist noch kein Anthropic-Schlüssel eingetragen.' });
    const messages = cleanMessages(req.body?.messages);
    if (!messages) return reply.code(400).send({ error: 'Gespräch fehlt oder endet nicht mit deiner Frage' });
    const project = typeof req.body?.project === 'string' ? req.body.project.trim().slice(0, 80) : '';
    const zentrale = getSecret('lotse_zentrale') ?? '';
    const today = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'full', timeStyle: 'short' }).format(new Date());
    const system = [
      SYSTEM + (req.body?.mode === 'ueben' ? UEBEN : ''),
      `Jetzt: ${today}.`,
      project ? `Aktuelles Projekt: ${project}.` : '',
      zentrale ? `Lotse-Zentrale (dein Wissen über Wladi und die Firma):\n${zentrale}` : '',
    ].filter(Boolean).join('\n\n');

    const fetchFn = fetchImpl ?? fetch;
    const convo = messages.map((m) => ({ ...m }));
    const actions = [];
    let usedTokens = 0;
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      let res;
      let data;
      try {
        res = await fetchFn('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: MODEL, max_tokens: 1024, system, tools: TOOLS, messages: convo }),
        });
        data = await res.json().catch(() => ({}));
      } catch (e) {
        return reply.code(502).send({ error: 'Claude ist gerade nicht erreichbar. Bitte gleich nochmal.' });
      }
      if (!res.ok) {
        const msg = data?.error?.message ?? '';
        const text = res.status === 401 ? 'Anthropic lehnt den Schlüssel ab. Bitte am Desktop neu eintragen.'
          : res.status === 429 ? 'Zu viele Anfragen oder das Guthaben ist leer. Bitte gleich nochmal oder Guthaben bei Anthropic prüfen.'
          : /credit balance/i.test(msg) ? 'Das Guthaben bei Anthropic ist leer.'
          : 'Claude antwortet mit einem Fehler. Bitte gleich nochmal.';
        return reply.code(502).send({ error: text });
      }
      const u = data.usage ?? {};
      usedTokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0);
      const content = Array.isArray(data.content) ? data.content : [];
      if (data.stop_reason === 'tool_use') {
        convo.push({ role: 'assistant', content });
        const results = content
          .filter((b) => b.type === 'tool_use')
          .map((b) => ({ type: 'tool_result', tool_use_id: b.id, content: runTool(b.name, b.input, actions) }));
        convo.push({ role: 'user', content: results });
        continue;
      }
      const textOut = content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      return { reply: textOut, actions, used_tokens: usedTokens, percent: Math.min(100, Math.round((usedTokens / CONTEXT_BUDGET_TOKENS) * 100)) };
    }
    return reply.code(502).send({ error: 'Lotse hat sich bei den Werkzeugen verlaufen. Bitte nochmal fragen.' });
  });
}
