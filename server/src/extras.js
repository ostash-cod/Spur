// Kleine Zusätze für den Chef: Frei/Urlaub/Krank, Fahrt am Rand des Tages löschen, Heimfahrt-Vorschlag, Foto-Link für den Bauherrn.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { snapshotDay, sheetEditable } from './daysync.js';
import { touchWeek } from './weeksheets.js';
import { dateKey, clock } from './report.js';
import { getSettings, logChange } from './db.js';
import { legFull, siteInfo } from './kmsheets.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const R5 = 5 * 60000;
const r5 = (ms) => Math.round(ms / R5) * R5;
const MARKS = new Set(['frei', 'urlaub', 'krank']);
const MIN_TRAVEL_MS = 2 * 60000;
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const dayRange = (date) => [Date.parse(`${date}T00:00:00Z`) - 86400000, Date.parse(`${date}T00:00:00Z`) + 2 * 86400000];
const deDate = (d) => d.split('-').reverse().join('.');

export function registerExtraRoutes(app, { db, requireAdmin, photoDir, fetchImpl }) {
  db.exec(`CREATE TABLE IF NOT EXISTS day_marks (user_id INTEGER NOT NULL, date TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY (user_id, date));
    CREATE TABLE IF NOT EXISTS photo_shares (id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE, site_id INTEGER NOT NULL, photo_ids TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`);

  const daysOf = (userId, date) => db.prepare('SELECT * FROM days WHERE user_id = ? AND started_at >= ? AND started_at < ? ORDER BY started_at')
    .all(userId, ...dayRange(date)).filter((d) => dateKey(d.started_at) === date);

  // --- Frei / Urlaub / Krank: nur ein Wort am Tag, ändert keine Stunden und keinen Lohn -------------
  app.get('/api/day-marks', { preHandler: requireAdmin }, async (req, reply) => {
    const { from, to } = req.query;
    if (!DATE_RE.test(from ?? '') || !DATE_RE.test(to ?? '')) return reply.code(400).send({ error: 'from und to (Datum) werden gebraucht' });
    return db.prepare('SELECT user_id, date, kind FROM day_marks WHERE user_id = ? AND date >= ? AND date <= ?').all(Number(req.query.user_id), from, to);
  });
  app.put('/api/day-marks', { preHandler: requireAdmin }, async (req, reply) => {
    const b = req.body ?? {};
    const userId = Number(b.user_id);
    if (!DATE_RE.test(b.date ?? '') || !db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId)) return reply.code(400).send({ error: 'Mitarbeiter oder Datum ungültig' });
    if (b.kind == null) db.prepare('DELETE FROM day_marks WHERE user_id = ? AND date = ?').run(userId, b.date);
    else if (!MARKS.has(b.kind)) return reply.code(400).send({ error: 'Art ungültig' });
    else db.prepare('INSERT INTO day_marks (user_id, date, kind) VALUES (?, ?, ?) ON CONFLICT(user_id, date) DO UPDATE SET kind = excluded.kind').run(userId, b.date, b.kind);
    return { ok: true };
  });

  // --- Fahrt am Anfang oder Ende des Tages löschen: der Tag beginnt bzw. endet dann am Balken -------
  app.post('/api/days/:id/cut', { preHandler: requireAdmin }, async (req, reply) => {
    const edge = req.body?.edge;
    if (!['start', 'end'].includes(edge)) return reply.code(400).send({ error: 'edge ungültig' });
    const day = db.prepare('SELECT * FROM days WHERE id = ?').get(Number(req.params.id));
    if (!day) return reply.code(404).send({ error: 'Tag nicht gefunden' });
    if (day.ended_at == null) return reply.code(409).send({ error: 'Der Tag läuft noch.' });
    const segs = db.prepare("SELECT * FROM segments WHERE day_id = ? AND deleted_at IS NULL AND kind != 'travel'").all(day.id);
    if (!segs.length) return reply.code(400).send({ error: 'An diesem Tag gibt es keinen Balken.' });
    const cut = edge === 'end' ? Math.max(...segs.map((s) => s.ended_at ?? day.ended_at)) : Math.min(...segs.map((s) => s.started_at));
    const gap = edge === 'end' ? day.ended_at - cut : cut - day.started_at;
    if (gap < MIN_TRAVEL_MS) return reply.code(400).send({ error: 'Hier ist keine Fahrt.' });
    if (!sheetEditable(db, day.id)) return reply.code(409).send({ error: 'Diese Woche ist bestätigt und gesperrt' });
    const date = dateKey(day.started_at);
    const row = db.prepare('SELECT * FROM sheets WHERE user_id = ? AND date = ?').get(day.user_id, date);
    if (row && edge === 'start' && dateKey(cut) !== date) return reply.code(409).send({ error: 'Der Tag hat schon einen Zettel. Bitte dort ändern.' });
    const now = Date.now();
    snapshotDay(db, day.id);
    db.exec('BEGIN');
    try {
      const field = edge === 'end' ? 'ended_at' : 'started_at';
      logChange(db, { item: 'day', itemId: day.id, field, oldValue: day[field], newValue: cut, by: req.user.id });
      db.prepare(`UPDATE days SET ${field} = ?, chef_edited = 1 WHERE id = ?`).run(cut, day.id);
      // „Weiter wie Fahrt“ vom Handy, die in der gelöschten Zeit liegt, fällt mit weg.
      const where = edge === 'end' ? 'started_at >= ?' : 'ended_at <= ?';
      db.prepare(`UPDATE segments SET deleted_at = ?, chef_edited = 1, updated_at = ? WHERE day_id = ? AND deleted_at IS NULL AND kind = 'travel' AND ${where}`).run(now, now, day.id, cut);
      if (row) {
        const data = JSON.parse(row.data);
        const c = r5(cut);
        let lines = data.lines.filter((l) => l.kind !== 'travel' || (edge === 'end' ? l.from < c : l.to > c));
        lines = lines.map((l) => (l.kind !== 'travel' ? l : edge === 'end' ? { ...l, to: Math.min(l.to, c) } : { ...l, from: Math.max(l.from, c) })).filter((l) => l.to > l.from);
        data.lines = lines;
        if (edge === 'end' && data.end > c) data.end = Math.max(data.start, c, ...lines.map((l) => l.to));
        if (edge === 'start' && data.start < c) {
          // 07:00 bleibt: Treffpunkt ist um 7 Uhr.
          const seven = clock(data.start) === '07:00' && c <= data.start + 30 * 60000;
          if (!seven) data.start = Math.min(data.end, c, ...lines.map((l) => l.from));
        }
        touchWeek(db, row.user_id, row.date);
        db.prepare('UPDATE sheets SET data = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(data), now, row.id);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return { ok: true };
  });

  // --- Heimfahrt direkt von der Baustelle: Vorschlag, bis wann der Tag zählt ------------------------
  // Regel: Ist der Weg nach Hause nicht länger als der Weg zur Firma, zählt die Zeit bis zu Hause, sonst so lange wie der Weg zur Firma.
  app.get('/api/homeway', { preHandler: requireAdmin }, async (req, reply) => {
    const userId = Number(req.query.user_id);
    const date = String(req.query.date ?? '');
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user || !DATE_RE.test(date)) return reply.code(400).send({ error: 'Mitarbeiter oder Datum ungültig' });
    const lastWork = (uid) => {
      const days = daysOf(uid, date);
      if (!days.length || days.some((d) => d.ended_at == null)) return null;
      const all = days.flatMap((d) => db.prepare("SELECT site_id, ended_at FROM segments WHERE day_id = ? AND deleted_at IS NULL AND ended_at IS NOT NULL AND kind = 'work' ORDER BY ended_at").all(d.id));
      return all.sort((a, b) => a.ended_at - b.ended_at).at(-1) ?? null;
    };
    const last = lastWork(userId);
    const site = last && db.prepare('SELECT * FROM sites WHERE id = ?').get(last.site_id);
    if (!site || site.system || site.kind === 'haendler') return { applies: false };
    const depart = r5(last.ended_at);
    const others = db.prepare('SELECT s.user_id, u.name, s.data FROM sheets s JOIN users u ON u.id = s.user_id WHERE s.date = ? AND s.user_id != ?').all(date, userId)
      .filter((o) => lastWork(o.user_id)?.site_id === last.site_id)
      .map((o) => ({ user_id: o.user_id, name: o.name, end: JSON.parse(o.data).end }));
    const out = { applies: true, site: site.name, depart, others };
    const home = String(user.start_address ?? '').trim();
    if (!home) return { ...out, reason: `Bei ${user.name} fehlt die Startadresse (unter „Mitarbeiter“ eintragen).` };
    const settings = getSettings(db);
    const cache = new Map();
    const siteAddr = siteInfo(db, site.id, settings, cache).address;
    if (!siteAddr) return { ...out, reason: `Bei „${site.name}“ fehlt die Adresse.` };
    const firma = settings.company?.address || 'Keltenstraße 31, 82343 Pöcking';
    try {
      const h = await legFull(db, siteAddr, home, fetchImpl ?? fetch);
      const f = await legFull(db, siteAddr, firma, fetchImpl ?? fetch);
      const toHome = h.km <= f.km;
      const minutes = toHome ? h.minutes : f.minutes;
      return { ...out, home_km: h.km, home_min: h.minutes, firma_km: f.km, firma_min: f.minutes, to_home: toHome, end: depart + r5(minutes * 60000) };
    } catch (e) {
      return { ...out, reason: e.message };
    }
  });

  // --- Foto-Link für den Bauherrn: nur ausgewählte Fotos einer Baustelle, läuft nach 14 Tagen ab ----
  const candidates = (siteId, from, to) => db.prepare(
    `SELECT p.id, p.taken_at FROM photos p WHERE p.taken_at >= ? AND p.taken_at < ? AND (p.site_id = ? OR (p.site_id IS NULL AND EXISTS (
       SELECT 1 FROM segments s JOIN days d ON d.id = s.day_id WHERE d.user_id = p.user_id AND s.deleted_at IS NULL AND s.site_id = ? AND p.taken_at >= s.started_at AND p.taken_at < COALESCE(s.ended_at, d.ended_at, p.taken_at + 1))))
     ORDER BY p.taken_at`,
  ).all(from, to, siteId, siteId);

  app.get('/api/shares/photos', { preHandler: requireAdmin }, async (req, reply) => {
    const siteId = Number(req.query.site_id);
    const { from, to } = req.query;
    if (!siteId || !DATE_RE.test(from ?? '') || !DATE_RE.test(to ?? '') || to < from) return reply.code(400).send({ error: 'Baustelle, Von und Bis werden gebraucht' });
    return candidates(siteId, Date.parse(`${from}T00:00:00Z`) - 4 * 3600000, Date.parse(`${to}T00:00:00Z`) + 28 * 3600000).filter((p) => dateKey(p.taken_at) >= from && dateKey(p.taken_at) <= to);
  });
  app.get('/api/shares', { preHandler: requireAdmin }, async () => db.prepare(
    'SELECT x.id, x.token, x.site_id, s.name AS site, x.photo_ids, x.created_at, x.expires_at FROM photo_shares x JOIN sites s ON s.id = x.site_id WHERE x.expires_at > ? ORDER BY x.id DESC',
  ).all(Date.now()).map((r) => ({ ...r, photo_ids: undefined, count: JSON.parse(r.photo_ids).length })));
  app.post('/api/shares', { preHandler: requireAdmin }, async (req, reply) => {
    const siteId = Number(req.body?.site_id);
    const ids = req.body?.photo_ids;
    if (!db.prepare('SELECT 1 FROM sites WHERE id = ?').get(siteId)) return reply.code(400).send({ error: 'Baustelle nicht gefunden' });
    if (!Array.isArray(ids) || !ids.length || ids.length > 300) return reply.code(400).send({ error: 'Bitte 1 bis 300 Fotos auswählen' });
    const allowed = new Set(candidates(siteId, 0, Number.MAX_SAFE_INTEGER).map((p) => p.id));
    if (!ids.every((id) => allowed.has(id))) return reply.code(400).send({ error: 'Ein Foto gehört nicht zu dieser Baustelle' });
    const token = randomBytes(24).toString('base64url');
    const expires = Date.now() + 14 * 86400000;
    db.prepare('INSERT INTO photo_shares (token, site_id, photo_ids, created_at, expires_at) VALUES (?, ?, ?, ?, ?)').run(token, siteId, JSON.stringify(ids), Date.now(), expires);
    return reply.code(201).send({ token, expires_at: expires });
  });
  app.delete('/api/shares/:id', { preHandler: requireAdmin }, async (req) => {
    db.prepare('DELETE FROM photo_shares WHERE id = ?').run(Number(req.params.id));
    return { ok: true };
  });

  // Ohne Anmeldung erreichbar: nur wer den langen, zufälligen Link hat.
  const shareOf = (token) => db.prepare('SELECT * FROM photo_shares WHERE token = ? AND expires_at > ?').get(String(token), Date.now());
  const page = (title, body) => `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><style>body{font-family:system-ui,sans-serif;margin:0;background:#f4f4f5;color:#1b1c1e}header{background:#F5C400;padding:16px}h1{margin:0;font-size:1.2rem}main{padding:12px;display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(260px,1fr))}figure{margin:0;background:#fff;border-radius:10px;overflow:hidden}img{width:100%;display:block}figcaption{padding:8px 10px;font-size:.9rem}p{padding:0 16px}</style></head><body>${body}</body></html>`;
  const open = (reply) => reply.header('Referrer-Policy', 'no-referrer').header('X-Robots-Tag', 'noindex, nofollow');
  app.get('/f/:token', async (req, reply) => {
    const x = shareOf(req.params.token);
    open(reply).type('text/html; charset=utf-8');
    if (!x) return reply.code(404).send(page('Link abgelaufen', '<header><h1>Dieser Link ist nicht mehr gültig.</h1></header><p>Bitte fragen Sie nach einem neuen Link.</p>'));
    const site = db.prepare('SELECT name FROM sites WHERE id = ?').get(x.site_id)?.name ?? 'Baustelle';
    const company = getSettings(db).company?.name ?? '';
    const figs = JSON.parse(x.photo_ids).map((id) => db.prepare('SELECT id, taken_at FROM photos WHERE id = ?').get(id)).filter(Boolean)
      .sort((a, b) => a.taken_at - b.taken_at)
      .map((p) => `<figure><a href="/f/${esc(x.token)}/${p.id}"><img loading="lazy" alt="Foto" src="/f/${esc(x.token)}/${p.id}"></a><figcaption>${deDate(dateKey(p.taken_at))}, ${clock(p.taken_at)} Uhr</figcaption></figure>`).join('');
    return reply.send(page(`Fotos ${site}`, `<header><h1>Fotos: ${esc(site)}</h1><div>${esc(company)}</div></header><main>${figs}</main><p>Link gültig bis ${deDate(dateKey(x.expires_at))}.</p>`));
  });
  app.get('/f/:token/:id', async (req, reply) => {
    const x = shareOf(req.params.token);
    const id = Number(req.params.id);
    const p = x && JSON.parse(x.photo_ids).includes(id) ? db.prepare('SELECT file FROM photos WHERE id = ?').get(id) : null;
    const path = p?.file ? join(photoDir, p.file) : null;
    if (!path || !existsSync(path)) return open(reply).code(404).send({ error: 'Foto nicht gefunden' });
    return open(reply).type('image/jpeg').send(readFileSync(path));
  });
}
