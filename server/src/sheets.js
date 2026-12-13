import { touchWeek, isBoss } from './weeksheets.js';
import { snapshotDay } from './daysync.js';
import { dateKey, clock } from './report.js';
import { mondayOfDate, addDays } from './weeksheets.js';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const KINDS = new Set(['work', 'travel', 'break', 'private']);
const VEHICLES = new Set(['privat', 'firma']);
const isMs = (v) => Number.isInteger(v) && v > 0;

// Tageszettel: Der Mitarbeiter gibt am Tagesende seine Abschnitte, Kilometer und Pause ab.
// Gespeichert wird nur der Zettel. Ob er mit GPS, mit Stoppuhr oder von Hand entstand, erfährt der Server nicht.
export function registerSheetRoutes(app, { db, requireUser, requireAdmin }) {
  const rowOut = (r) => ({ id: r.id, user_id: r.user_id, user_name: r.user_name, date: r.date, submitted_at: r.submitted_at, ...JSON.parse(r.data) });

  function validate(b) {
    if (typeof b.date !== 'string' || !DATE_RE.test(b.date)) return { error: 'Datum ungültig' };
    if (!isMs(b.start) || !isMs(b.end) || b.end < b.start) return { error: 'Beginn und Ende ungültig' };
    if (!Array.isArray(b.lines) || b.lines.length > 200) return { error: 'Abschnitte ungültig' };
    const pause = Number.isInteger(b.pause_min) ? b.pause_min : 0;
    if (pause < 0 || pause > 600) return { error: 'Pause ungültig' };
    const lines = [];
    for (const l of b.lines) {
      if (!l || !KINDS.has(l.kind) || !isMs(l.from) || !isMs(l.to) || l.to < l.from) return { error: 'Abschnitt ungültig' };
      const km = l.km == null ? null : Number(l.km);
      if (km != null && (!Number.isFinite(km) || km < 0 || km > 1000)) return { error: 'Kilometer ungültig' };
      if (l.vehicle != null && !VEHICLES.has(l.vehicle)) return { error: 'Fahrzeug ungültig' };
      let siteId = null;
      if (l.site_id != null) {
        siteId = Number(l.site_id);
        if (!db.prepare('SELECT 1 FROM sites WHERE id = ?').get(siteId)) return { error: 'Baustelle nicht gefunden' };
      }
      lines.push({ kind: l.kind, site_id: siteId, from: l.from, to: l.to, km: km == null ? null : Math.round(km * 10) / 10, vehicle: l.vehicle ?? null });
    }
    return { date: b.date, data: JSON.stringify({ start: b.start, end: b.end, pause_min: pause, lines }) };
  }

  // Firmenregel: Treffpunkt ist um 7 Uhr. Ein abgegebener Tag mit Beginn zwischen 05:00 und 07:30 zählt ab 07:00.
  // Die Abschnitte (mit Kilometern) bleiben wie abgegeben. Früher oder später setzt der Chef am Desktop (Rahmen ziehen).
  function startAtSeven(date, data) {
    const d = JSON.parse(data);
    const seven = localMs(date, 7, 0);
    if (d.start === seven || d.start < localMs(date, 5, 0) || d.start > seven + 30 * 60000 || d.end <= seven) return data;
    // Pause nach Regel neu rechnen, wenn sie nur wegen der früheren Zeit höher war. Eine selbst eingetragene Pause bleibt.
    if (d.pause_min === pauseRule(d.end - d.start)) {
      const brk = d.lines.filter((l) => l.kind === 'break').reduce((a, l) => a + (l.to - l.from), 0);
      d.pause_min = Math.min(d.pause_min, Math.round(Math.max(pauseRule(d.end - seven), Math.floor(brk / 60000)) / 5) * 5);
    }
    d.start = seven;
    return JSON.stringify(d);
  }

  // Firmenregel: Der Tag endet bei der Abfahrt vom Lager oder von der Firma nach Hause. Die Abschnitte bleiben wie abgegeben.
  function endAtBase(data) {
    const d = JSON.parse(data);
    const lines = [...d.lines].sort((a, b) => a.from - b.from);
    const i = lines.findLastIndex((l) => l.kind !== 'travel');
    const last = lines[i];
    if (i < 0 || i === lines.length - 1 || last.kind !== 'work' || last.site_id == null) return data;
    if (!db.prepare('SELECT system FROM sites WHERE id = ?').get(last.site_id)?.system) return data;
    if (last.to >= d.end || last.to <= d.start) return data;
    if (d.pause_min === pauseRule(d.end - d.start)) {
      const brk = d.lines.filter((l) => l.kind === 'break').reduce((a, l) => a + (l.to - l.from), 0);
      d.pause_min = Math.min(d.pause_min, Math.round(Math.max(pauseRule(last.to - d.start), Math.floor(brk / 60000)) / 5) * 5);
    }
    d.end = last.to;
    return JSON.stringify(d);
  }

  app.post('/api/sheets', { preHandler: requireUser }, async (req, reply) => {
    const v = validate(req.body ?? {});
    if (v.error) return reply.code(400).send({ error: v.error });
    v.data = endAtBase(startAtSeven(v.date, v.data));
    if (!touchWeek(db, req.user.id, v.date)) return reply.code(409).send({ error: 'Diese Woche ist bestätigt und gesperrt' });
    // Der Chef hat den Tag schon gemacht (nachgetragen oder aus den Balken): die Fassung des Mitarbeiters wird daneben gelegt, der Chef wählt.
    const ex = db.prepare('SELECT id, data FROM sheets WHERE user_id = ? AND date = ?').get(req.user.id, v.date);
    if (ex) {
      const cur = JSON.parse(ex.data);
      if (cur.by_boss === true || cur.from_bars === true) {
        const { start, end, pause_min, lines } = JSON.parse(v.data);
        db.prepare('UPDATE sheets SET data = ?, updated_at = ? WHERE id = ?').run(JSON.stringify({ ...cur, employee_version: { start, end, pause_min, lines, submitted_at: Date.now() } }), Date.now(), ex.id);
        return { ok: true, pending: true };
      }
    }
    db.prepare(
      `INSERT INTO sheets (user_id, date, submitted_at, data) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, date) DO UPDATE SET submitted_at = excluded.submitted_at, data = excluded.data`,
    ).run(req.user.id, v.date, Date.now(), v.data);
    return { ok: true };
  });

  // Chef: eigenen Zettel für einen Tag aus den aufgezeichneten Zeiten anlegen (die Handy-App sperrt Tage nach 7 Tagen). Wie in der Handy-App: Lücken zwischen Baustellen sind Fahrten,
  // Zeiten auf 5 Minuten, Pause nach der Firmenregel. Kilometer kennt der Server nicht: sie bleiben leer und werden im Zettel ergänzt.
  const MIN_TRAVEL_MS = 2 * 60000;
  const round5 = (ms) => Math.floor((ms + 150000) / 300000) * 300000;
  const pauseRule = (ms) => {
    const h = ms / 3600000;
    return h >= 10 ? 60 : h >= 7.5 ? 45 : h >= 5 ? 30 : h >= 2.5 ? 15 : 0;
  };
  app.post('/api/sheets/from-day', { preHandler: requireAdmin }, async (req, reply) => {
    const b = req.body ?? {};
    const userId = Number(b.user_id);
    // Abmachung zum Datenschutz: Zeiten eines Mitarbeiters sind erst sichtbar, wenn er den Tag selbst abgibt. Der Chef legt nur seine eigenen Zettel an.
    if (userId !== req.user.id) return reply.code(403).send({ error: 'Zettel anlegen geht nur für deine eigenen Tage. Mitarbeiter geben ihre Tage selbst ab.' });
    if (!DATE_RE.test(b.date ?? '') || !db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId)) return reply.code(400).send({ error: 'Mitarbeiter oder Datum ungültig' });
    if (db.prepare('SELECT 1 FROM sheets WHERE user_id = ? AND date = ?').get(userId, b.date)) return reply.code(409).send({ error: 'Für diesen Tag gibt es schon einen Zettel. Bitte den bearbeiten.' });
    const base = Date.parse(`${b.date}T00:00:00Z`);
    const days = db.prepare('SELECT id, started_at, ended_at FROM days WHERE user_id = ? AND started_at >= ? AND started_at < ? ORDER BY started_at')
      .all(userId, base - 86400000, base + 2 * 86400000).filter((d) => dateKey(d.started_at) === b.date);
    if (!days.length) return reply.code(404).send({ error: 'An diesem Tag wurde nichts aufgezeichnet' });
    if (days.some((d) => d.ended_at == null)) return reply.code(409).send({ error: 'Der Tag läuft noch oder wurde nicht beendet. Bitte zuerst den Tag beenden.' });
    if (!touchWeek(db, userId, b.date)) return reply.code(409).send({ error: 'Diese Woche ist bestätigt und gesperrt' });

    const lines = [];
    let brk = 0;
    for (const d of days) {
      const segs = db.prepare("SELECT site_id, kind, started_at, ended_at FROM segments WHERE day_id = ? AND deleted_at IS NULL AND ended_at IS NOT NULL AND kind != 'travel' ORDER BY started_at").all(d.id);
      let cursor = d.started_at;
      for (const sg of segs) {
        if (sg.started_at - cursor >= MIN_TRAVEL_MS) lines.push({ kind: 'travel', site_id: null, from: cursor, to: sg.started_at, km: null, vehicle: 'privat' });
        const from = Math.max(sg.started_at, cursor);
        const to = Math.max(from, sg.ended_at);
        lines.push({ kind: sg.kind, site_id: sg.site_id ?? null, from, to, km: null, vehicle: null });
        if (sg.kind === 'break') brk += to - from;
        cursor = Math.max(cursor, sg.ended_at);
      }
      if (d.ended_at - cursor >= MIN_TRAVEL_MS) lines.push({ kind: 'travel', site_id: null, from: cursor, to: d.ended_at, km: null, vehicle: 'privat' });
    }
    const start = round5(days[0].started_at);
    const end = Math.max(round5(Math.max(...days.map((d) => d.ended_at))), start);
    const pause = Math.min(600, Math.round(Math.max(pauseRule(end - start), Math.floor(brk / 60000)) / 5) * 5);
    const out = lines
      .map((l) => ({ ...l, from: round5(l.from), to: round5(l.to) }))
      .filter((l) => l.to > l.from);
    const v = validate({ date: b.date, start, end, pause_min: pause, lines: out });
    if (v.error) return reply.code(400).send({ error: v.error });
    db.prepare('INSERT INTO sheets (user_id, date, submitted_at, data, updated_at) VALUES (?, ?, ?, ?, ?)').run(userId, b.date, Date.now(), v.data, Date.now());
    return reply.code(201).send({ ok: true });
  });

  // Chef: Wochenzettel aus den Balken der Wochenansicht erstellen. Pro Tag gibt es einen Rahmen (= bezahlte Zeit):
  // Beginn 07:00 (Firma/Lager oder nahe Baustelle, wenn der erste Balken bis 07:30 beginnt), Ende am letzten Balken (private Anfahrt/Heimfahrt liegen außerhalb).
  // Danach ist der Zettel unabhängig von den Balken. Bestehende Zettel bleiben unverändert, außer replace=true (nur in unbestätigter Woche).
  const localMs = (date, hh, mm) => {
    const [y, m, d] = date.split('-').map(Number);
    let t = Date.UTC(y, m - 1, d, hh, mm);
    for (let i = 0; i < 2; i++) {
      const [ch, cm] = clock(t).split(':').map(Number);
      t += (hh * 60 + mm - (ch * 60 + cm)) * 60000;
    }
    return t;
  };
  function frameFromBars(userId, date, ov = {}) {
    const base = Date.parse(`${date}T00:00:00Z`);
    const days = db.prepare('SELECT id, started_at, ended_at FROM days WHERE user_id = ? AND started_at >= ? AND started_at < ? ORDER BY started_at')
      .all(userId, base - 86400000, base + 2 * 86400000).filter((d) => dateKey(d.started_at) === date);
    if (!days.length) return { skip: 'nichts aufgezeichnet' };
    if (days.some((d) => d.ended_at == null)) return { skip: 'Tag nicht beendet' };
    const segs = days.flatMap((d) => db.prepare("SELECT site_id, kind, started_at, ended_at FROM segments WHERE day_id = ? AND deleted_at IS NULL AND ended_at IS NOT NULL AND kind IN ('work','break') ORDER BY started_at").all(d.id));
    if (!segs.length) return { skip: 'keine Arbeitsbalken' };
    const first = segs[0].started_at;
    const last = Math.max(...segs.map((x) => x.ended_at));
    const seven = localMs(date, 7, 0);
    let start = first <= seven + 30 * 60000 ? seven : round5(first);
    let end = Math.max(round5(last), start);
    if (isMs(ov.start)) start = round5(ov.start);
    if (isMs(ov.end)) end = round5(ov.end);
    if (end <= start) return { skip: 'Ende liegt vor dem Beginn' };
    const lines = [];
    let cursor = start;
    let brk = 0;
    for (const sg of segs) {
      const from = Math.max(sg.started_at, start);
      const to = Math.min(sg.ended_at, end);
      if (from - cursor >= MIN_TRAVEL_MS) lines.push({ kind: 'travel', site_id: null, from: cursor, to: from, km: null, vehicle: 'privat' });
      if (to > from) {
        lines.push({ kind: sg.kind, site_id: sg.site_id ?? null, from, to, km: null, vehicle: null });
        if (sg.kind === 'break') brk += to - from;
        cursor = Math.max(cursor, to);
      }
    }
    const pause = Math.min(600, Math.round(Math.max(pauseRule(end - start), Math.floor(brk / 60000)) / 5) * 5);
    const outLines = lines.map((l) => ({ ...l, from: round5(l.from), to: round5(l.to) })).filter((l) => l.to > l.from);
    return { date, start, end, pause_min: pause, lines: outLines };
  }
  app.post('/api/sheets/from-bars', { preHandler: requireAdmin }, async (req, reply) => {
    const b = req.body ?? {};
    const userId = Number(b.user_id);
    if (!DATE_RE.test(b.week_start ?? '') || !db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId)) return reply.code(400).send({ error: 'Mitarbeiter oder Woche ungültig' });
    const ws = mondayOfDate(b.week_start);
    const wk = db.prepare('SELECT status FROM week_sheets WHERE user_id = ? AND week_start = ?').get(userId, ws);
    if (wk?.status === 'confirmed' && !isBoss(db, userId)) return reply.code(409).send({ error: 'Diese Woche ist bestätigt und gesperrt' });
    const made = [];
    const kept = [];
    const skipped = [];
    const only = DATE_RE.test(b.date ?? '') ? b.date : null; // nur dieser Tag (Klick auf den gestrichelten Rahmen)
    if (only && (only < ws || only > addDays(ws, 6))) return reply.code(400).send({ error: 'Tag liegt nicht in dieser Woche' });
    for (let i = 0; i < 7; i++) {
      const date = addDays(ws, i);
      if (only && date !== only) continue;
      const exists = db.prepare('SELECT 1 FROM sheets WHERE user_id = ? AND date = ?').get(userId, date);
      if (exists && b.replace !== true) { kept.push(date); continue; }
      const f = frameFromBars(userId, date, only ? { start: b.start, end: b.end } : {});
      if (f.skip) { if (!exists) skipped.push({ date, why: f.skip }); else kept.push(date); continue; }
      const v = validate(f);
      if (!v.error) v.data = JSON.stringify({ ...JSON.parse(v.data), from_bars: true });
      if (v.error) { skipped.push({ date, why: v.error }); continue; }
      touchWeek(db, userId, date);
      db.prepare(
        `INSERT INTO sheets (user_id, date, submitted_at, data, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, date) DO UPDATE SET submitted_at = excluded.submitted_at, data = excluded.data, updated_at = excluded.updated_at`,
      ).run(userId, date, Date.now(), v.data, Date.now());
      made.push(date);
    }
    return { ok: true, made, kept, skipped };
  });

  // Chef: Tag für einen Mitarbeiter nachtragen (er hat ihn nicht aufgeschrieben). Nur wo es noch keinen Zettel gibt und die Woche nicht bestätigt ist.
  // Der Zettel ist als "vom Chef nachgetragen" markiert und geht mit dem Wochenzettel zur Bestätigung an den Mitarbeiter.
  app.post('/api/sheets/add-day', { preHandler: requireAdmin }, async (req, reply) => {
    const b = req.body ?? {};
    const userId = Number(b.user_id);
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId)) return reply.code(400).send({ error: 'Mitarbeiter ungültig' });
    const v = validate(b);
    if (v.error) return reply.code(400).send({ error: v.error });
    if (db.prepare('SELECT 1 FROM sheets WHERE user_id = ? AND date = ?').get(userId, v.date)) return reply.code(409).send({ error: 'Für diesen Tag gibt es schon einen Zettel. Bitte den bearbeiten.' });
    if (!touchWeek(db, userId, v.date)) return reply.code(409).send({ error: 'Diese Woche ist bestätigt und gesperrt' });
    const data = JSON.stringify({ ...JSON.parse(v.data), by_boss: userId !== req.user.id });
    db.prepare('INSERT INTO sheets (user_id, date, submitted_at, data, updated_at) VALUES (?, ?, ?, ?, ?)').run(userId, v.date, Date.now(), data, Date.now());
    return reply.code(201).send({ ok: true });
  });

  // Chef: falschen Tag löschen. Gesperrte (bestätigte) Wochen bleiben gesperrt. Aufgezeichnete Abschnitte bleiben unberührt.
  app.delete('/api/sheets/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const row = db.prepare('SELECT * FROM sheets WHERE id = ?').get(Number(req.params.id));
    if (!row) return reply.code(404).send({ error: 'Zettel nicht gefunden' });
    if (!touchWeek(db, row.user_id, row.date)) return reply.code(409).send({ error: 'Diese Woche ist bestätigt und gesperrt' });
    db.prepare('DELETE FROM sheets WHERE id = ?').run(row.id);
    return { ok: true };
  });

  // Chef wählt, wenn Mitarbeiter und Chef denselben Tag haben: die Fassung des Mitarbeiters übernehmen oder bei der eigenen bleiben.
  app.post('/api/sheets/:id/resolve', { preHandler: requireAdmin }, async (req, reply) => {
    const row = db.prepare('SELECT * FROM sheets WHERE id = ?').get(Number(req.params.id));
    if (!row) return reply.code(404).send({ error: 'Zettel nicht gefunden' });
    const cur = JSON.parse(row.data);
    if (!cur.employee_version) return reply.code(409).send({ error: 'Hier gibt es nichts zu wählen' });
    const take = req.body?.take;
    if (take !== 'employee' && take !== 'boss') return reply.code(400).send({ error: 'Bitte wählen: Mitarbeiter oder eigene Fassung' });
    if (!touchWeek(db, row.user_id, row.date)) return reply.code(409).send({ error: 'Diese Woche ist bestätigt und gesperrt' });
    const { employee_version: ev, ...rest } = cur;
    const data = take === 'employee'
      ? JSON.stringify({ start: ev.start, end: ev.end, pause_min: ev.pause_min, lines: ev.lines })
      : JSON.stringify(rest);
    db.prepare('UPDATE sheets SET data = ?, submitted_at = ?, updated_at = ? WHERE id = ?').run(data, take === 'employee' ? ev.submitted_at : row.submitted_at, Date.now(), row.id);
    return { ok: true };
  });

  // Chef: Zettel korrigieren (bleibt gleich aufgebaut, kein Änderungsverlauf). Gesperrte Wochen bleiben gesperrt.
  app.put('/api/sheets/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const row = db.prepare('SELECT * FROM sheets WHERE id = ?').get(Number(req.params.id));
    if (!row) return reply.code(404).send({ error: 'Zettel nicht gefunden' });
    const v = validate({ ...(req.body ?? {}), date: row.date });
    if (v.error) return reply.code(400).send({ error: v.error });
    if (!touchWeek(db, row.user_id, row.date)) return reply.code(409).send({ error: 'Diese Woche ist bestätigt und gesperrt' });
    // Original still merken (Weg zurück am Tag), dann ändern.
    const around = db.prepare('SELECT id, started_at FROM days WHERE user_id = ? AND started_at >= ? AND started_at < ?')
      .all(row.user_id, Date.parse(`${row.date}T00:00:00Z`) - 86400000, Date.parse(`${row.date}T00:00:00Z`) + 2 * 86400000);
    for (const d of around) if (dateKey(d.started_at) === row.date) snapshotDay(db, d.id);
    const cur = JSON.parse(row.data);
    const keep = {};
    for (const k of ['by_boss', 'from_bars', 'employee_version']) if (cur[k] != null && cur[k] !== false) keep[k] = cur[k];
    const data = Object.keys(keep).length ? JSON.stringify({ ...JSON.parse(v.data), ...keep }) : v.data;
    db.prepare('UPDATE sheets SET data = ?, updated_at = ? WHERE id = ?').run(data, Date.now(), row.id);
    return { ok: true };
  });

  // Chef: alle (optional user_id), Mitarbeiter: nur eigene.
  app.get('/api/sheets', { preHandler: requireUser }, async (req, reply) => {
    const from = String(req.query.from ?? req.query.date ?? '');
    const to = String(req.query.to ?? req.query.date ?? '');
    if (!DATE_RE.test(from) || !DATE_RE.test(to) || to < from) return reply.code(400).send({ error: 'from und to (Datum) werden gebraucht' });
    const base = 'SELECT s.*, u.name AS user_name FROM sheets s JOIN users u ON u.id = s.user_id WHERE s.date >= ? AND s.date <= ?';
    let rows;
    if (req.user.role === 'admin') {
      rows = req.query.user_id
        ? db.prepare(`${base} AND s.user_id = ? ORDER BY s.date`).all(from, to, Number(req.query.user_id))
        : db.prepare(`${base} ORDER BY s.date, u.name`).all(from, to);
    } else {
      rows = db.prepare(`${base} AND s.user_id = ? ORDER BY s.date`).all(from, to, req.user.id);
    }
    return rows.map(rowOut);
  });
}
