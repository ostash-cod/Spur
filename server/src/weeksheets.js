import PDFDocument from 'pdfkit';

// Wochenzettel: Der Chef prüft die Tageszettel einer Woche, korrigiert sie bei Bedarf und schickt die Woche
// an den Mitarbeiter. Der Mitarbeiter bestätigt am Handy („geprüft und einverstanden“) mit dem echten Datum.
// Danach ist die Woche gesperrt (Regel der App) und bleibt im Archiv. Es werden keine früheren Fassungen aufbewahrt.

const TZ = 'Europe/Berlin';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const fmtTime = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
const fmtStamp = (ms) => new Date(ms).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short', timeZone: TZ });
const deDate = (d) => d.split('-').reverse().join('.');
const fmtH = (ms) => `${Math.floor(ms / 3600000)}:${String(Math.round((ms % 3600000) / 60000)).padStart(2, '0')} Std.`;
const WD = ['So.', 'Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.'];
const wdOf = (d) => WD[new Date(`${d}T12:00:00Z`).getUTCDay()];

export function mondayOfDate(date) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
export function addDays(date, n) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function isoWeek(date) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3);
  const week1 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d - week1) / 86400000 - 3 + ((week1.getUTCDay() + 6) % 7)) / 7);
  return { year: d.getUTCFullYear(), week };
}

/**
 * Wird aufgerufen, bevor ein Tageszettel geschrieben wird.
 * false = Woche ist bestätigt und gesperrt. Eine geschickte, noch nicht bestätigte Woche wird zurückgenommen
 * (der Chef muss sie nach der Änderung neu schicken).
 */
/** Der Chef braucht keine Wochenbestätigung: seine eigenen Wochen sind nie gesperrt. */
export function isBoss(db, userId) {
  return db.prepare('SELECT role FROM users WHERE id = ?').get(userId)?.role === 'admin';
}

export function touchWeek(db, userId, date) {
  const ws = mondayOfDate(date);
  const row = db.prepare('SELECT id, status FROM week_sheets WHERE user_id = ? AND week_start = ?').get(userId, ws);
  if (!row) return true;
  if (row.status === 'confirmed' && !isBoss(db, userId)) return false;
  db.prepare('DELETE FROM week_sheets WHERE id = ?').run(row.id);
  return true;
}

function buildSnapshot(db, user, weekStart) {
  const weekEnd = addDays(weekStart, 6);
  const siteName = (id) => (id ? db.prepare('SELECT name FROM sites WHERE id = ?').get(id)?.name ?? 'Baustelle' : null);
  const rows = db.prepare('SELECT date, data FROM sheets WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date').all(user.id, weekStart, weekEnd);
  const days = rows.map((r) => {
    const s = JSON.parse(r.data);
    const paid = Math.max(0, s.end - s.start - s.pause_min * 60000);
    return {
      date: r.date, start: s.start, end: s.end, pause_min: s.pause_min, paid_ms: paid, by_boss: s.by_boss === true,
      lines: s.lines.map((l) => ({ kind: l.kind, site_name: siteName(l.site_id), from: l.from, to: l.to, km: l.km ?? null, vehicle: l.vehicle ?? null })),
    };
  });
  const km = days.flatMap((d) => d.lines).filter((l) => l.kind === 'travel' && l.vehicle === 'privat').reduce((a, l) => a + (l.km ?? 0), 0);
  const { year, week } = isoWeek(weekStart);
  return {
    user_name: user.name, week_start: weekStart, week_end: weekEnd, kw: week, year, days,
    total_paid_ms: days.reduce((a, d) => a + d.paid_ms, 0), km_privat: Math.round(km * 10) / 10,
  };
}

function lineLabel(l) {
  if (l.kind === 'work') return l.site_name ?? 'Baustelle';
  if (l.kind === 'travel') return `Fahrt${l.vehicle ? (l.vehicle === 'firma' ? ' (Firmenauto)' : ' (Privatauto)') : ''}${l.km != null ? `, ${String(l.km).replace('.', ',')} km` : ''}`;
  return { break: 'Pause', private: 'Privat' }[l.kind] ?? l.kind;
}

// Stundennachweis im Firmenstil: Kopf mit Firma und Mitarbeiter, blaue Tabelle (Datum, Von, Bis, Brutto, Pause, Netto),
// Wochenende rosa, Summenzeile grün, darunter Ort/Datum und zwei Unterschriftszeilen.
const BLUE = '#1F4E9E';
const GREEN = '#C6E0B4';
const ROSE = '#F8CBCB';
const dec = (n) => n.toFixed(2).replace('.', ',');
const WD2 = ['So.', 'Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.'];
const wd2 = (d) => WD2[new Date(`${d}T12:00:00Z`).getUTCDay()];

export function renderStundenPdf(o) {
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((res) => doc.on('end', () => res(Buffer.concat(chunks))));
  const L = 40, W = 515;
  doc.font('Helvetica-Bold').fontSize(10).fillColor('#000000');
  doc.text('Ostash Volodymyr', L, 40, { lineBreak: false });
  doc.text('Fliesen, Trockenbau, Renovierungen', L, 53, { lineBreak: false });
  doc.text(o.name, L, 40, { width: W, align: 'right', lineBreak: false });
  doc.fontSize(14).text(o.title, L, 92, { width: W, align: 'center' });
  doc.font('Helvetica').fontSize(8.5).text(o.range, L, 112, { width: W, align: 'center' });
  const cols = [140, 65, 65, 80, 80, 85];
  const heads = ['Datum', 'Von', 'Bis', 'Brutto', 'Pause', 'Netto'];
  let y = 140;
  const rowH = 17;
  const cell = (cells, y0, h0, { fill, bold, color, align } = {}) => {
    let x = L;
    cells.forEach((t, i) => {
      if (fill) doc.rect(x, y0, cols[i], h0).fill(fill);
      doc.lineWidth(0.5).strokeColor('#000000').rect(x, y0, cols[i], h0).stroke();
      doc.fillColor(color ?? '#000000').font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
      doc.text(String(t), x + 4, y0 + (h0 - 8.5) / 2 + 0.5, { width: cols[i] - 8, align: align ?? (i === 0 ? 'left' : 'center'), lineBreak: false });
      x += cols[i];
    });
  };
  cell(heads, y, 22, { fill: BLUE, bold: true, color: '#FFFFFF' });
  y += 22;
  let sumB = 0, sumP = 0, sumN = 0;
  let boss = false;
  for (const r of o.rows) {
    if (y > 740) { doc.addPage(); y = 50; }
    const brut = Math.max(0, r.end - r.start) / 3600000;
    const pause = r.pause_min / 60;
    const net = Math.max(0, brut - pause);
    sumB += brut; sumP += pause; sumN += net;
    const wk = [0, 6].includes(new Date(`${r.date}T12:00:00Z`).getUTCDay());
    if (r.by_boss) boss = true;
    cell([`${wd2(r.date)} ${deDate(r.date).replace(/\.(\d{4})$/, '.$1')}${r.by_boss ? ' *' : ''}`, fmtTime(r.start), fmtTime(r.end), dec(brut), dec(pause), dec(net)], y, rowH, { fill: wk ? ROSE : null });
    y += rowH;
  }
  cell(['Gesamt', '', '', dec(sumB), dec(sumP), dec(sumN)], y, rowH, { fill: GREEN, bold: true });
  y += rowH + 8;
  if (boss) { doc.font('Helvetica').fontSize(8).fillColor('#444444').text('* vom Chef nachgetragen', L, y, { lineBreak: false }); y += 12; }
  y += 22;
  doc.font('Helvetica').fontSize(9).fillColor('#000000').text(`Pöcking, den ${o.place_date ?? '____________________'}`, L, y, { lineBreak: false });
  y += 70;
  // Unterschriftszeilen mit elektronischem Vermerk darüber
  doc.fontSize(8).fillColor('#222222');
  if (o.employer_note) doc.text(o.employer_note, L, y - 22, { width: 190, align: 'center' });
  if (o.employee_note) doc.text(o.employee_note, 325, y - 22, { width: 230, align: 'center' });
  doc.lineWidth(0.8).strokeColor('#000000').moveTo(L, y).lineTo(L + 190, y).stroke().moveTo(325, y).lineTo(555, y).stroke();
  doc.fontSize(7.5).fillColor('#000000').text('Unterschrift Arbeitgeber', L, y + 4, { width: 190, align: 'center', lineBreak: false });
  doc.text('Unterschrift Arbeitnehmer', 325, y + 4, { width: 230, align: 'center', lineBreak: false });
  if (o.preview) doc.fontSize(8).fillColor('#B00020').text('VORSCHAU. Noch nicht verschickt.', L, y + 30, { lineBreak: false });
  doc.end();
  return done;
}

export function renderWeekPdf(w) {
  const snap = w.snapshot;
  const sentTxt = w.sent_at ? `Elektronisch geschickt am ${fmtStamp(w.sent_at)} Uhr` : null;
  return renderStundenPdf({
    name: snap.user_name,
    title: `Stundennachweis KW ${snap.kw}`,
    range: `${deDate(snap.week_start)} - ${deDate(snap.week_end)}`,
    rows: snap.days,
    place_date: w.status === 'confirmed' ? deDate(new Date(w.confirmed_at).toLocaleDateString('sv-SE', { timeZone: TZ })) : null,
    employer_note: w.status === 'preview' ? null : sentTxt,
    employee_note: w.status === 'confirmed' ? `Vom Mitarbeiter am Handy bestätigt am ${fmtStamp(w.confirmed_at)} Uhr` : w.status === 'preview' ? null : 'Noch nicht bestätigt',
    preview: w.status === 'preview',
  });
}

export function renderMonthPdf(m) {
  const snap = m.snapshot;
  const [y, mo] = m.month.split('-').map(Number);
  const names = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return renderStundenPdf({
    name: snap.user_name,
    title: `Stundennachweis ${names[mo - 1]} ${y}`,
    range: `01.${String(mo).padStart(2, '0')}.${y} - ${last}.${String(mo).padStart(2, '0')}.${y}`,
    rows: snap.days.map((d) => ({ ...d })),
    place_date: m.ok_at ? deDate(new Date(m.ok_at).toLocaleDateString('sv-SE', { timeZone: TZ })) : null,
    employer_note: m.ok_at ? `Freigegeben am ${fmtStamp(m.ok_at)} Uhr` : null,
    employee_note: 'Wochen vom Mitarbeiter bestätigt',
    preview: !m.ok_at,
  });
}

export function registerWeekSheetRoutes(app, { db, requireUser, requireAdmin }) {
  db.exec(`CREATE TABLE IF NOT EXISTS month_sheets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    month TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    ok_at INTEGER NOT NULL,
    UNIQUE (user_id, month)
  )`);
  // Monatszettel: aus den bestätigten Wochen. Der Chef gibt ihn mit OK frei, er ist dann die Grundlage für die Lohnabrechnung.
  const monthData = (userId, month) => {
    const first = `${month}-01`;
    const end = (() => { const d = new Date(`${month}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0); return d.toISOString().slice(0, 10); })();
    const weeks = db.prepare("SELECT snapshot, status FROM week_sheets WHERE user_id = ? AND week_start >= ? AND week_start <= ? ORDER BY week_start").all(userId, addDays(first, -6), end);
    const confirmed = weeks.filter((w) => w.status === 'confirmed').map((w) => JSON.parse(w.snapshot));
    const days = confirmed.flatMap((w) => w.days.map((d) => ({ date: d.date, kw: w.kw, start: d.start, end: d.end, pause_min: d.pause_min, by_boss: d.by_boss === true, paid_ms: d.paid_ms, km: Math.round(d.lines.filter((l) => l.kind === 'travel' && l.vehicle === 'privat').reduce((a, l) => a + (l.km ?? 0), 0) * 10) / 10 }))).filter((d) => d.date >= first && d.date <= end);
    return { month, days, total_paid_ms: days.reduce((a, d) => a + d.paid_ms, 0), km_privat: Math.round(days.reduce((a, d) => a + d.km, 0) * 10) / 10, open_weeks: weeks.filter((w) => w.status !== 'confirmed').length };
  };
  app.post('/api/month-sheets', { preHandler: requireAdmin }, async (req, reply) => {
    const b = req.body ?? {};
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(b.user_id));
    if (!user || !/^\d{4}-\d{2}$/.test(b.month ?? '')) return reply.code(400).send({ error: 'Mitarbeiter oder Monat ungültig' });
    const data = monthData(user.id, b.month);
    if (!data.days.length) return reply.code(400).send({ error: 'In diesem Monat gibt es noch keine bestätigten Wochen' });
    const snap = { ...data, user_name: user.name };
    db.prepare('INSERT INTO month_sheets (user_id, month, snapshot, ok_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, month) DO UPDATE SET snapshot = excluded.snapshot, ok_at = excluded.ok_at').run(user.id, b.month, JSON.stringify(snap), Date.now());
    return { ok: true, ok_at: db.prepare('SELECT ok_at FROM month_sheets WHERE user_id = ? AND month = ?').get(user.id, b.month).ok_at };
  });
  app.get('/api/month-sheets/preview', { preHandler: requireAdmin }, async (req, reply) => {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.query.user_id));
    const month = String(req.query.month ?? '');
    if (!user || !/^\d{4}-\d{2}$/.test(month)) return reply.code(400).send({ error: 'Mitarbeiter oder Monat ungültig' });
    const data = monthData(user.id, month);
    if (!data.days.length) return reply.code(400).send({ error: 'In diesem Monat gibt es noch keine bestätigten Wochen' });
    const pdf = await renderMonthPdf({ month, ok_at: null, snapshot: { ...data, user_name: user.name } });
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', 'inline; filename="vorschau-monatszettel.pdf"');
    return reply.send(pdf);
  });
  app.get('/api/month-sheets/:id/pdf', { preHandler: requireAdmin }, async (req, reply) => {
    const r = db.prepare('SELECT * FROM month_sheets WHERE id = ?').get(Number(req.params.id));
    if (!r) return reply.code(404).send({ error: 'Monatszettel nicht gefunden' });
    const pdf = await renderMonthPdf({ month: r.month, ok_at: r.ok_at, snapshot: JSON.parse(r.snapshot) });
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', 'inline; filename="monatszettel.pdf"');
    return reply.send(pdf);
  });
  app.get('/api/month-sheets', { preHandler: requireAdmin }, async (req) => {
    const rows = req.query.user_id
      ? db.prepare('SELECT * FROM month_sheets WHERE user_id = ? ORDER BY month DESC').all(Number(req.query.user_id))
      : db.prepare('SELECT * FROM month_sheets ORDER BY month DESC').all();
    return rows.map((r) => ({ id: r.id, user_id: r.user_id, month: r.month, ok_at: r.ok_at, snapshot: JSON.parse(r.snapshot) }));
  });
  const out = (r) => ({
    id: r.id, user_id: r.user_id, user_name: r.user_name, week_start: r.week_start, status: r.status,
    sent_at: r.sent_at, confirmed_at: r.confirmed_at, reject_note: r.reject_note, snapshot: JSON.parse(r.snapshot),
  });
  const load = (id) => db.prepare('SELECT w.*, u.name AS user_name FROM week_sheets w JOIN users u ON u.id = w.user_id WHERE w.id = ?').get(id);

  // Chef: Woche an den Mitarbeiter schicken (nimmt den aktuellen Stand der Tageszettel).
  app.post('/api/week-sheets', { preHandler: requireAdmin }, async (req, reply) => {
    const b = req.body ?? {};
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(b.user_id));
    if (!user) return reply.code(404).send({ error: 'Mitarbeiter nicht gefunden' });
    if (typeof b.week_start !== 'string' || !DATE_RE.test(b.week_start)) return reply.code(400).send({ error: 'Woche ungültig' });
    const ws = mondayOfDate(b.week_start);
    const old = db.prepare('SELECT * FROM week_sheets WHERE user_id = ? AND week_start = ?').get(user.id, ws);
    if (old?.status === 'confirmed') return reply.code(409).send({ error: 'Diese Woche ist schon bestätigt und gesperrt. Zuerst „Woche wieder öffnen“.' });
    if (user.role === 'admin') return reply.code(400).send({ error: 'Der Chef braucht keine Wochenbestätigung' });
    const pend = db.prepare('SELECT date, data FROM sheets WHERE user_id = ? AND date >= ? AND date <= ?').all(user.id, ws, addDays(ws, 6)).filter((r) => JSON.parse(r.data).employee_version);
    if (pend.length) return reply.code(409).send({ error: `Für ${pend.map((r) => deDate(r.date)).join(', ')} hat ${user.name} den Tag später abgegeben. Bitte zuerst wählen, welche Fassung gilt.` });
    const snap = buildSnapshot(db, user, ws);
    if (!snap.days.length) return reply.code(400).send({ error: 'In dieser Woche gibt es noch keinen abgegebenen Tageszettel' });
    db.prepare(
      `INSERT INTO week_sheets (user_id, week_start, status, snapshot, sent_at, confirmed_at, reject_note) VALUES (?, ?, 'sent', ?, ?, NULL, NULL)
       ON CONFLICT(user_id, week_start) DO UPDATE SET status = 'sent', snapshot = excluded.snapshot, sent_at = excluded.sent_at, confirmed_at = NULL, reject_note = NULL`,
    ).run(user.id, ws, JSON.stringify(snap), Date.now());
    const row = db.prepare('SELECT id FROM week_sheets WHERE user_id = ? AND week_start = ?').get(user.id, ws);
    return out(load(row.id));
  });

  // Chef: Vorschau des Wochenzettels (PDF) mit dem aktuellen Stand der Tageszettel, bevor die Woche geschickt wird.
  app.get('/api/week-sheets/preview', { preHandler: requireAdmin }, async (req, reply) => {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.query.user_id));
    if (!user || !DATE_RE.test(String(req.query.week_start ?? ''))) return reply.code(400).send({ error: 'Mitarbeiter oder Woche ungültig' });
    const snap = buildSnapshot(db, user, mondayOfDate(String(req.query.week_start)));
    if (!snap.days.length) return reply.code(400).send({ error: 'In dieser Woche gibt es noch keinen Zettel' });
    const pdf = await renderWeekPdf({ status: 'preview', confirmed_at: null, sent_at: null, snapshot: snap });
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', 'inline; filename="vorschau-wochenzettel.pdf"');
    return reply.send(pdf);
  });

  // Chef: alle (optional user_id), Mitarbeiter: nur eigene. Nach Wochenbeginn (Montag) gefiltert.
  app.get('/api/week-sheets', { preHandler: requireUser }, async (req, reply) => {
    const from = String(req.query.from ?? '0000-01-01');
    const to = String(req.query.to ?? '9999-12-31');
    if (!DATE_RE.test(from) || !DATE_RE.test(to)) return reply.code(400).send({ error: 'from und to (Datum) ungültig' });
    const base = 'SELECT w.*, u.name AS user_name FROM week_sheets w JOIN users u ON u.id = w.user_id WHERE w.week_start >= ? AND w.week_start <= ?';
    let rows;
    if (req.user.role === 'admin') {
      rows = req.query.user_id
        ? db.prepare(`${base} AND w.user_id = ? ORDER BY w.week_start DESC`).all(from, to, Number(req.query.user_id))
        : db.prepare(`${base} ORDER BY w.week_start DESC, u.name`).all(from, to);
    } else {
      rows = db.prepare(`${base} AND w.user_id = ? ORDER BY w.week_start DESC`).all(from, to, req.user.id);
    }
    return rows.map(out);
  });

  // Chef: eine bestätigte Woche wieder öffnen (z. B. aus Versehen bestätigt). Danach neu schicken.
  app.post('/api/week-sheets/:id/reopen', { preHandler: requireAdmin }, async (req, reply) => {
    const r = load(Number(req.params.id));
    if (!r) return reply.code(404).send({ error: 'Wochenzettel nicht gefunden' });
    db.prepare('DELETE FROM week_sheets WHERE id = ?').run(r.id);
    return { ok: true };
  });

  // Mitarbeiter: „Ich habe die Datei geprüft und bin einverstanden.“ Die Zeit ist die echte Zeit des Servers.
  app.post('/api/week-sheets/:id/confirm', { preHandler: requireUser }, async (req, reply) => {
    const r = load(Number(req.params.id));
    if (!r || r.user_id !== req.user.id) return reply.code(404).send({ error: 'Wochenzettel nicht gefunden' });
    if (r.status === 'confirmed') return reply.code(409).send({ error: 'Schon bestätigt' });
    if (req.user.role === 'admin') return reply.code(400).send({ error: 'Der Chef braucht keine Wochenbestätigung' });
    if (req.body?.agree !== true) return reply.code(400).send({ error: 'Bitte bestätigen' });
    db.prepare("UPDATE week_sheets SET status = 'confirmed', confirmed_at = ?, reject_note = NULL WHERE id = ?").run(Date.now(), r.id);
    return out(load(r.id));
  });

  // Mitarbeiter: „Etwas stimmt nicht.“ Der Chef sieht den Hinweis und schickt die Woche neu.
  app.post('/api/week-sheets/:id/reject', { preHandler: requireUser }, async (req, reply) => {
    const r = load(Number(req.params.id));
    if (!r || r.user_id !== req.user.id) return reply.code(404).send({ error: 'Wochenzettel nicht gefunden' });
    if (r.status === 'confirmed') return reply.code(409).send({ error: 'Schon bestätigt und gesperrt' });
    const note = String(req.body?.note ?? '').trim().slice(0, 500);
    if (!note) return reply.code(400).send({ error: 'Bitte kurz schreiben, was nicht stimmt' });
    db.prepare("UPDATE week_sheets SET status = 'rejected', reject_note = ? WHERE id = ?").run(note, r.id);
    return out(load(r.id));
  });

  // PDF (Chef, oder der Mitarbeiter für seinen eigenen Zettel).
  app.get('/api/week-sheets/:id/pdf', { preHandler: requireUser }, async (req, reply) => {
    const r = load(Number(req.params.id));
    if (!r || (req.user.role !== 'admin' && r.user_id !== req.user.id)) return reply.code(404).send({ error: 'Wochenzettel nicht gefunden' });
    const pdf = await renderWeekPdf({ status: r.status, confirmed_at: r.confirmed_at, sent_at: r.sent_at, snapshot: JSON.parse(r.snapshot) });
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', `inline; filename="wochenzettel.pdf"`);
    return reply.send(pdf);
  });
}
