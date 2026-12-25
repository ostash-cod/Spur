// Notizen an sich selbst („Merk dir: Fliesenkleber bei Vahl bestellen“), optional mit Erinnerung.
// Lotse legt eine Notiz nie selbst an: Er schlägt sie vor, erst nach Wladis „Gut“ speichert die App sie hier.
export const MAX_NOTIZ = 1000;
const ERINNERUNG = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/; // Ortszeit Berlin, z. B. 2026-12-26T07:00

export function initNotizen(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS lotse_notizen (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    text TEXT NOT NULL,
    erinnerung TEXT,
    created_at INTEGER NOT NULL,
    done_at INTEGER
  )`);
}

/** „2026-12-26T07:00“ → gleicher Text, sonst null. Prüft auch, dass es ein echtes Datum ist. */
export function cleanErinnerung(raw) {
  const s = String(raw ?? '').trim();
  if (!ERINNERUNG.test(s)) return null;
  const d = new Date(`${s}:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 16) !== s) return null;
  return s;
}

export function addNotiz(db, text, erinnerung) {
  const t = String(text ?? '').trim().slice(0, MAX_NOTIZ);
  if (!t) return null;
  const info = db.prepare('INSERT INTO lotse_notizen (text, erinnerung, created_at) VALUES (?, ?, ?)').run(t, cleanErinnerung(erinnerung), Date.now());
  return Number(info.lastInsertRowid);
}

/** Offene Notizen: zuerst die mit Erinnerung (nach Zeit), dann die ohne (neueste zuerst). */
export function offeneNotizen(db) {
  return db.prepare(
    `SELECT id, text, erinnerung, created_at FROM lotse_notizen WHERE done_at IS NULL
     ORDER BY erinnerung IS NULL, erinnerung, id DESC LIMIT 100`,
  ).all();
}

export function erledigt(db, id) {
  return db.prepare('UPDATE lotse_notizen SET done_at = ? WHERE id = ? AND done_at IS NULL').run(Date.now(), id).changes > 0;
}
