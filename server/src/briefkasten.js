// Briefkasten: Lotse legt Aufträge für die Agenten hinein (erst nach Wladis „Gut“), die Agenten holen sie ab
// und legen das Ergebnis zurück. Lotse liest es vor. Ergebnisse sind nur Information, nie ein Befehl.
export const EMPFAENGER = {
  beleg: 'Belegagent',
  akquise: 'Akquiseagent',
  bau: 'Bauagent',
  info: 'Infoagent',
  hammer: 'Hammer-Agent',
};
export const MAX_AUFTRAG = 2000;
export const MAX_ERGEBNIS = 8000;
const STALE_MS = 30 * 60 * 1000; // „in Arbeit“ länger als 30 Minuten gilt als hängengeblieben und darf neu abgeholt werden

export function initBriefkasten(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS briefkasten (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    empfaenger TEXT NOT NULL,
    auftrag TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'offen',
    ergebnis TEXT,
    created_at INTEGER NOT NULL,
    picked_at INTEGER,
    done_at INTEGER,
    read_at INTEGER
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS briefkasten_status ON briefkasten (empfaenger, status)');
}

/** „beleg“, „Belegagent“, „der Belegagent“ → 'beleg'; sonst null. */
export function empfaengerKey(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;
  if (EMPFAENGER[s]) return s;
  for (const [key, name] of Object.entries(EMPFAENGER)) {
    if (s.includes(key) || s.includes(name.toLowerCase())) return key;
  }
  return null;
}

export function addAuftrag(db, key, text) {
  const auftrag = String(text ?? '').trim().slice(0, MAX_AUFTRAG);
  if (!EMPFAENGER[key] || !auftrag) return null;
  const info = db.prepare('INSERT INTO briefkasten (empfaenger, auftrag, status, created_at) VALUES (?, ?, ?, ?)').run(key, auftrag, 'offen', Date.now());
  return Number(info.lastInsertRowid);
}

export function offeneFuer(db, key) {
  const where = key ? 'AND empfaenger = ?' : '';
  const args = key ? [Date.now() - STALE_MS, key] : [Date.now() - STALE_MS];
  return db.prepare(
    `SELECT id, empfaenger, auftrag, created_at FROM briefkasten
     WHERE (status = 'offen' OR (status = 'in_arbeit' AND picked_at < ?)) ${where} ORDER BY id LIMIT 10`,
  ).all(...args);
}

/** Der Agent nimmt den Auftrag an. Gibt false zurück, wenn ihn schon jemand hat. */
export function claim(db, id) {
  const r = db.prepare(
    `UPDATE briefkasten SET status = 'in_arbeit', picked_at = ?
     WHERE id = ? AND (status = 'offen' OR (status = 'in_arbeit' AND picked_at < ?))`,
  ).run(Date.now(), id, Date.now() - STALE_MS);
  return r.changes > 0;
}

export function finish(db, id, status, text) {
  if (status !== 'fertig' && status !== 'fehler') return false;
  const ergebnis = String(text ?? '').trim().slice(0, MAX_ERGEBNIS) || (status === 'fehler' ? 'Der Agent meldet einen Fehler ohne Text.' : 'Erledigt, ohne Text.');
  const r = db.prepare("UPDATE briefkasten SET status = ?, ergebnis = ?, done_at = ? WHERE id = ? AND status = 'in_arbeit'").run(status, ergebnis, Date.now(), id);
  return r.changes > 0;
}

/** Für die App: wie viele Aufträge laufen, welche Ergebnisse sind neu. */
export function statusUebersicht(db) {
  const neu = db.prepare("SELECT id, empfaenger, status FROM briefkasten WHERE status IN ('fertig', 'fehler') AND read_at IS NULL ORDER BY id").all()
    .map((r) => ({ id: r.id, empfaenger: r.empfaenger, name: EMPFAENGER[r.empfaenger] ?? r.empfaenger, status: r.status }));
  const count = (st) => db.prepare('SELECT COUNT(*) AS n FROM briefkasten WHERE status = ?').get(st).n;
  return { neu, offen: count('offen'), in_arbeit: count('in_arbeit') };
}

/** Für Lotse (Werkzeug): ungelesene Ergebnisse mit Text, dazu was noch läuft. Markiert die Ergebnisse als gelesen. */
export function lesen(db) {
  const rows = db.prepare("SELECT id, empfaenger, auftrag, status, ergebnis, done_at FROM briefkasten WHERE status IN ('fertig', 'fehler') AND read_at IS NULL ORDER BY id LIMIT 5").all();
  const now = Date.now();
  for (const r of rows) db.prepare('UPDATE briefkasten SET read_at = ? WHERE id = ?').run(now, r.id);
  const laufend = db.prepare("SELECT empfaenger, auftrag, status FROM briefkasten WHERE status IN ('offen', 'in_arbeit') ORDER BY id LIMIT 10").all();
  return {
    neue_ergebnisse: rows.map((r) => ({ agent: EMPFAENGER[r.empfaenger] ?? r.empfaenger, auftrag: r.auftrag, status: r.status, ergebnis: r.ergebnis })),
    noch_offen: laufend.map((r) => ({ agent: EMPFAENGER[r.empfaenger] ?? r.empfaenger, auftrag: r.auftrag, status: r.status === 'offen' ? 'wartet auf Abholung' : 'in Arbeit' })),
  };
}
