import ExcelJS from 'exceljs';
import { getSettings, setSetting } from './db.js';

// Import aus Clockodo: Zeiteinträge (CSV- oder Excel-Export) werden zu Balken in Spur.
// Jeder Eintrag wird ein Abschnitt (Arbeit) an der Baustelle des Kunden, die Beschreibung wird zur Notiz.
// Übernommene Tage haben client_id „clk-…“: Lücken dazwischen zeigt der Desktop als „nicht erfasst“, nicht als Fahrt.
// Nochmal dieselbe Datei übernehmen legt nichts doppelt an (gleiche client_id).

const TZ = 'Europe/Berlin';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Mitarbeiter-Namen aus Clockodo, die Wladi so festgelegt hat (Clockodo-Name → Name in Spur). */
export const DEFAULT_NAMES = {
  'serhii sokolik': 'Serhii',
  'mykhailo yatsyshyn': 'Mykhaylo',
  'volodymyr ostash': 'Wladi',
};

const berlinParts = (ms) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ms).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}` };
};
/** Ortszeit in Deutschland (Datum + HH:MM) als Millisekunden. */
export function berlinMs(date, hm) {
  const [y, m, d] = date.split('-').map(Number);
  const [H, M] = hm.split(':').map(Number);
  let guess = Date.UTC(y, m - 1, d, H, M);
  for (let i = 0; i < 2; i++) {
    const p = berlinParts(guess);
    const [py, pm, pd] = p.date.split('-').map(Number);
    const [pH, pM] = p.hm.split(':').map(Number);
    guess -= Date.UTC(py, pm - 1, pd, pH, pM) - Date.UTC(y, m - 1, d, H, M);
  }
  return guess;
}

const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
// Gleiche Namen in anderer Schreibweise finden (Mykhailo/Mykhaylo/Michailo, Wladi/Vladi).
const simple = (s) => norm(s).replace(/sch/g, 'sh').replace(/kh|ch/g, 'h').replace(/[yj]/g, 'i').replace(/w/g, 'v').replace(/(.)\1/g, '$1');
const HEADS = {
  date: ['datum', 'date', 'tag (datum)'],
  start: ['start', 'beginn', 'von', 'startzeit', 'anfang'],
  end: ['ende', 'bis', 'endzeit', 'end'],
  employee: ['mitarbeiter', 'employee', 'benutzer', 'name', 'user'],
  customer: ['kunde', 'customer', 'kunden'],
  project: ['projekt', 'project'],
  text: ['beschreibung', 'text', 'description', 'notiz', 'bemerkung'],
};
const findCol = (heads, key) => heads.findIndex((h) => HEADS[key].includes(norm(h)));

function toDate(v) {
  if (v instanceof Date) return berlinParts(v.getTime()).date;
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})/);
  if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
function toTime(v) {
  if (v instanceof Date) return `${String(v.getUTCHours()).padStart(2, '0')}:${String(v.getUTCMinutes()).padStart(2, '0')}`;
  if (typeof v === 'number' && v >= 0 && v < 1) { const min = Math.round(v * 1440); return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`; }
  const m = String(v ?? '').match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*$/);
  return m && Number(m[1]) < 24 ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
}

/** CSV-Text in Zeilen (Semikolon, Komma oder Tabulator; Anführungszeichen erlaubt). */
export function parseCsv(text) {
  const t = String(text).replace(/^﻿/, '');
  const first = t.split(/\r?\n/)[0] ?? '';
  const sep = [';', '\t', ','].map((c) => [c, first.split(c).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"' && t[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((x) => String(x).trim()));
}

/** Excel-Datei (xlsx) in Zeilen: erstes Blatt. */
export async function parseXlsx(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (r) => {
    const vals = [];
    for (let i = 1; i <= r.cellCount; i++) {
      const v = r.getCell(i).value;
      vals.push(v && typeof v === 'object' && !(v instanceof Date) ? (v.text ?? v.result ?? v.richText?.map((x) => x.text).join('') ?? '') : v ?? '');
    }
    rows.push(vals);
  });
  return rows;
}

/** Zeilen (mit Kopfzeile) in Einträge. Wirft Fehler mit deutschem Text, wenn Spalten fehlen. */
export function rowsToEntries(rows, defaultCustomer = '') {
  const headIdx = rows.findIndex((r) => findCol(r, 'date') >= 0 && findCol(r, 'employee') >= 0);
  if (headIdx < 0) throw new Error('In der Datei fehlt eine Kopfzeile mit „Datum“ und „Mitarbeiter“. Bitte den Export aus Clockodo als CSV oder Excel nehmen.');
  const heads = rows[headIdx];
  const col = Object.fromEntries(Object.keys(HEADS).map((k) => [k, findCol(heads, k)]));
  if (col.start < 0 || col.end < 0) throw new Error('In der Datei fehlen die Spalten „Start“ und „Ende“.');
  const out = [];
  for (const r of rows.slice(headIdx + 1)) {
    const date = toDate(r[col.date]) ?? (col.start >= 0 ? toDate(r[col.start]) : null);
    const start = toTime(r[col.start]);
    const end = toTime(r[col.end]);
    const employee = String(r[col.employee] ?? '').trim();
    if (!date || !start || !end || !employee) continue; // Summenzeilen und Leerzeilen
    out.push({
      date, start, end, employee,
      customer: String((col.customer >= 0 ? r[col.customer] : '') || defaultCustomer || (col.project >= 0 ? r[col.project] : '') || '').trim(),
      text: col.text >= 0 ? String(r[col.text] ?? '').trim() : '',
    });
  }
  return out;
}

export function registerClockodoRoutes(app, { db, requireAdmin }) {
  const users = () => db.prepare('SELECT id, name FROM users WHERE active = 1 ORDER BY name').all();
  const remembered = () => getSettings(db).clockodo_map ?? { names: {}, customers: {} };

  function suggestUser(name, map) {
    const n = norm(name);
    if (map.names?.[n]) return map.names[n];
    const list = users();
    const want = norm(DEFAULT_NAMES[n] ?? name);
    const first = simple(n.split(' ')[0]);
    return (list.find((u) => norm(u.name) === want) ?? list.find((u) => simple(norm(u.name)) === simple(want)) ?? list.find((u) => simple(norm(u.name).split(' ')[0]) === first) ?? null)?.id ?? null;
  }
  function suggestSite(customer, map) {
    const n = norm(customer);
    if (map.customers?.[n]) return map.customers[n];
    const c = db.prepare('SELECT id, name FROM customers').all().find((x) => norm(x.name) === n || (n && norm(x.name).includes(n)) || (n && n.includes(norm(x.name))));
    if (!c) return null;
    const sites = db.prepare("SELECT id FROM sites WHERE customer_id = ? AND archived = 0 AND kind = 'baustelle' ORDER BY id").all(c.id);
    return sites.length === 1 ? sites[0].id : null;
  }

  // Vorschau: Datei lesen, Mitarbeiter und Baustelle vorschlagen. Es wird noch nichts gespeichert.
  app.post('/api/import/clockodo/preview', { preHandler: requireAdmin, bodyLimit: 15 * 1024 * 1024 }, async (req, reply) => {
    const b = req.body ?? {};
    let rows;
    try {
      const buf = Buffer.from(String(b.data ?? ''), 'base64');
      if (!buf.length) throw new Error('Die Datei ist leer.');
      if (/\.pdf$/i.test(b.name ?? '') || buf.subarray(0, 4).toString() === '%PDF') throw new Error('PDF kann Spur nicht lesen. Bitte in Clockodo als CSV oder Excel exportieren.');
      rows = /\.xlsx$/i.test(b.name ?? '') || buf.subarray(0, 2).toString() === 'PK' ? await parseXlsx(buf) : parseCsv(buf.toString('utf8'));
    } catch (e) {
      return reply.code(400).send({ error: e.message });
    }
    let entries;
    try { entries = rowsToEntries(rows, String(b.customer ?? '')); } catch (e) { return reply.code(400).send({ error: e.message }); }
    if (!entries.length) return reply.code(400).send({ error: 'In der Datei stehen keine Zeiteinträge.' });
    const map = remembered();
    const names = {};
    const customers = {};
    for (const e of entries) {
      names[e.employee] ??= suggestUser(e.employee, map);
      customers[e.customer] ??= suggestSite(e.customer, map);
    }
    const sites = db.prepare("SELECT s.id, s.name, c.name AS customer_name FROM sites s LEFT JOIN customers c ON c.id = s.customer_id WHERE s.archived = 0 AND s.kind = 'baustelle' AND s.system IS NULL ORDER BY s.name").all();
    return { entries, names, customers, users: users(), sites };
  });

  // Übernehmen: entries mit Clockodo-Namen und -Kunden; names/customers = Zuordnung (wird gemerkt).
  app.post('/api/import/clockodo/apply', { preHandler: requireAdmin, bodyLimit: 15 * 1024 * 1024 }, async (req, reply) => {
    const b = req.body ?? {};
    const entries = Array.isArray(b.entries) ? b.entries : [];
    const names = b.names ?? {};
    const customers = b.customers ?? {};
    if (!entries.length || entries.length > 5000) return reply.code(400).send({ error: 'Keine Einträge zum Übernehmen' });
    for (const [k, v] of Object.entries(names)) if (v != null && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(Number(v))) return reply.code(400).send({ error: `Mitarbeiter für „${k}“ nicht gefunden` });
    for (const [k, v] of Object.entries(customers)) if (v != null && !db.prepare('SELECT 1 FROM sites WHERE id = ?').get(Number(v))) return reply.code(400).send({ error: `Baustelle für „${k}“ nicht gefunden` });

    // Zuordnung merken (Kleinbuchstaben), damit sie beim nächsten Import schon stimmt.
    const map = remembered();
    for (const [k, v] of Object.entries(names)) if (v != null) (map.names ??= {})[norm(k)] = Number(v);
    for (const [k, v] of Object.entries(customers)) if (v != null) (map.customers ??= {})[norm(k)] = Number(v);
    setSetting(db, 'clockodo_map', map);

    const made = [];
    const skipped = [];
    const groups = new Map(); // Mitarbeiter + Tag -> Einträge
    for (const e of entries) {
      const userId = names[e.employee] != null ? Number(names[e.employee]) : null;
      const siteId = customers[e.customer] != null ? Number(customers[e.customer]) : null;
      const why = !DATE_RE.test(e.date ?? '') || !/^\d{2}:\d{2}$/.test(e.start ?? '') || !/^\d{2}:\d{2}$/.test(e.end ?? '') ? 'Datum oder Zeit ungültig'
        : !userId ? `Kein Mitarbeiter für „${e.employee}“ gewählt`
        : !siteId ? `Keine Baustelle für „${e.customer || 'ohne Kunde'}“ gewählt`
        : e.end <= e.start ? 'Ende liegt vor dem Start' : null;
      if (why) { skipped.push({ ...e, why }); continue; }
      const key = `${userId}|${e.date}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ ...e, userId, siteId, startMs: berlinMs(e.date, e.start), endMs: berlinMs(e.date, e.end) });
    }

    db.exec('BEGIN');
    try {
      for (const list of groups.values()) {
        const { userId, date } = list[0];
        // Echte Spur-Aufzeichnungen (nicht aus Clockodo) dieses Tages: Einträge, die sich damit überschneiden, auslassen.
        const own = db.prepare(
          `SELECT s.started_at, s.ended_at FROM segments s JOIN days d ON d.id = s.day_id
           WHERE d.user_id = ? AND d.client_id NOT LIKE 'clk-%' AND s.started_at < ? AND COALESCE(s.ended_at, s.started_at) > ?`,
        );
        const keep = [];
        for (const e of list) {
          if (own.get(userId, e.endMs, e.startMs)) skipped.push({ date: e.date, start: e.start, end: e.end, employee: e.employee, customer: e.customer, why: 'überschneidet sich mit einer Spur-Aufzeichnung' });
          else keep.push(e);
        }
        if (!keep.length) continue;
        const dayClient = `clk-day-${date}`;
        const start = Math.min(...keep.map((e) => e.startMs));
        const end = Math.max(...keep.map((e) => e.endMs));
        db.prepare(
          `INSERT INTO days (user_id, client_id, started_at, ended_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(user_id, client_id) DO UPDATE SET started_at = MIN(days.started_at, excluded.started_at), ended_at = MAX(days.ended_at, excluded.ended_at)`,
        ).run(userId, dayClient, start, end);
        const dayId = db.prepare('SELECT id FROM days WHERE user_id = ? AND client_id = ?').get(userId, dayClient).id;
        const texts = new Map(); // Baustelle -> Beschreibungen
        for (const e of keep) {
          const segClient = `clk-${date}-${e.start}-${e.end}-${e.siteId}`;
          db.prepare(
            `INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at, source) VALUES (?, ?, ?, 'work', ?, ?, 'clockodo')
             ON CONFLICT(day_id, client_id) DO UPDATE SET site_id = excluded.site_id, started_at = excluded.started_at, ended_at = excluded.ended_at`,
          ).run(dayId, segClient, e.siteId, e.startMs, e.endMs);
          if (e.text) { if (!texts.has(e.siteId)) texts.set(e.siteId, []); if (!texts.get(e.siteId).includes(e.text)) texts.get(e.siteId).push(e.text); }
          made.push({ date: e.date, start: e.start, end: e.end, employee: e.employee });
        }
        for (const [siteId, arr] of texts) {
          db.prepare(
            `INSERT INTO notes (user_id, client_id, date, site_id, text, updated_at, kind) VALUES (?, ?, ?, ?, ?, ?, 'arbeit')
             ON CONFLICT(user_id, client_id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at`,
          ).run(userId, `clk-note-${date}-${siteId}`, date, siteId, arr.join('\n').slice(0, 5000), Date.now());
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return { made: made.length, skipped };
  });
}
