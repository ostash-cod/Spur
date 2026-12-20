import { loadCustomerSegments, dateKey, isDateKey } from './report.js';
import { mondayOfDate, addDays } from './weeksheets.js';

const text = (v, max) => {
  const s = v == null ? '' : String(v).trim();
  return s ? s.slice(0, max) : null;
};

/**
 * „Bis hier abgerechnet“: Der Chef markiert pro Kunde einen Tag. Alle Arbeitstage bis einschließlich diesem Tag gelten als abgerechnet.
 * Offen sind die Arbeitstage danach. Der Bericht markiert nichts, nur diese Markierung zählt.
 */
export function registerBillingRoutes(app, { db, requireAdmin }) {
  const marksOf = (customerId) =>
    db.prepare('SELECT id, upto, invoice_no, created_at FROM billing_marks WHERE customer_id = ? ORDER BY upto DESC, id DESC').all(customerId);

  /** Arbeitstage beim Kunden von from bis to: [{ date, userId, name, hours, segUpdated }] */
  function workDays(customerId, from, to) {
    const { segments } = loadCustomerSegments(db, customerId, from, to);
    const map = new Map();
    for (const s of segments) {
      if (!(s.end > s.start)) continue;
      const date = dateKey(s.start);
      if (date < from || date > to) continue;
      const k = `${date}|${s.userId}`;
      const e = map.get(k) ?? { date, userId: s.userId, name: s.name, ms: 0, freeMs: 0 };
      e.ms += s.end - s.start;
      if (s.free) e.freeMs += s.end - s.start;
      map.set(k, e);
    }
    return [...map.values()].sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name, 'de'));
  }

  app.get('/api/customers/:id/billing', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number(req.params.id);
    if (!db.prepare('SELECT 1 FROM customers WHERE id = ?').get(id)) return reply.code(404).send({ error: 'Kunde nicht gefunden' });
    const marks = marksOf(id);
    const lastUpto = marks[0]?.upto ?? null;
    const from = lastUpto ? addDays(lastUpto, 1) : '2020-01-01';
    const open = workDays(id, from, '2100-01-01');

    const sheetStmt = db.prepare('SELECT submitted_at, updated_at FROM sheets WHERE user_id = ? AND date = ?');
    const clockodoDayStmt = db.prepare('SELECT 1 FROM days WHERE user_id = ? AND client_id = ?');
    const days = new Map();
    const unsubmitted = [];
    for (const w of open) {
      const sheet = sheetStmt.get(w.userId, w.date);
      // Tage aus Clockodo haben nie einen Zettel: kein „Zettel fehlt“, sondern ein ruhiger Hinweis „aus Clockodo“.
      const clk = !sheet && !!clockodoDayStmt.get(w.userId, `clk-day-${w.date}`);
      if (!sheet && !clk) unsubmitted.push({ date: w.date, user_id: w.userId, name: w.name });
      if (!days.has(w.date)) days.set(w.date, { date: w.date, week_start: mondayOfDate(w.date), users: [] });
      days.get(w.date).users.push({ user_id: w.userId, name: w.name, hours: Math.round(((w.ms - w.freeMs) / 3600000) * 100) / 100, free_hours: Math.round((w.freeMs / 3600000) * 100) / 100, submitted: !!sheet || clk, from_clockodo: clk });
    }
    const openDays = [...days.values()];

    // Tage, die schon abgerechnet sind, aber danach noch geändert wurden
    const changed = [];
    let prev = '2020-01-01';
    for (const m of [...marks].reverse()) {
      const start = prev === '2020-01-01' ? prev : addDays(prev, 1);
      if (m.upto >= start) {
        const segs = db
          .prepare(
            `SELECT s.started_at AS start, s.updated_at AS upd, d.user_id AS userId, u.name AS name
             FROM segments s JOIN days d ON d.id = s.day_id JOIN users u ON u.id = d.user_id JOIN sites si ON si.id = s.site_id
             WHERE si.customer_id = ? AND s.kind = 'work' AND s.deleted_at IS NULL AND s.updated_at IS NOT NULL AND s.updated_at > ?`,
          )
          .all(id, m.created_at);
        const seen = new Set();
        for (const s of segs) {
          const date = dateKey(s.start);
          if (date < start || date > m.upto) continue;
          const k = `${date}|${s.userId}`;
          if (seen.has(k)) continue;
          seen.add(k);
          changed.push({ date, user_id: s.userId, name: s.name, mark_id: m.id, invoice_no: m.invoice_no });
        }
        for (const w of workDays(id, start, m.upto)) {
          const k = `${w.date}|${w.userId}`;
          if (seen.has(k)) continue;
          const sh = sheetStmt.get(w.userId, w.date);
          if (sh && Math.max(sh.submitted_at ?? 0, sh.updated_at ?? 0) > m.created_at) {
            seen.add(k);
            changed.push({ date: w.date, user_id: w.userId, name: w.name, mark_id: m.id, invoice_no: m.invoice_no });
          }
        }
      }
      prev = m.upto > prev ? m.upto : prev;
    }
    changed.sort((a, b) => a.date.localeCompare(b.date));

    return {
      customer_id: id,
      marks,
      last_upto: lastUpto,
      last_invoice_no: marks[0]?.invoice_no ?? null,
      open_days: openDays,
      open_from: openDays[0]?.date ?? null,
      open_to: openDays.length ? openDays[openDays.length - 1].date : null,
      unsubmitted,
      changed_after_billing: changed,
    };
  });

  app.post('/api/customers/:id/billing-marks', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number(req.params.id);
    if (!db.prepare('SELECT 1 FROM customers WHERE id = ?').get(id)) return reply.code(404).send({ error: 'Kunde nicht gefunden' });
    const b = req.body ?? {};
    if (!isDateKey(b.upto)) return reply.code(400).send({ error: 'Datum ungültig' });
    const last = marksOf(id)[0];
    if (last && b.upto <= last.upto) {
      return reply.code(409).send({ error: `Es ist schon bis ${last.upto.split('-').reverse().join('.')} abgerechnet. Das Datum muss danach liegen.` });
    }
    const invoiceNo = text(b.invoice_no, 40);
    const info = db.prepare('INSERT INTO billing_marks (customer_id, upto, invoice_no, created_at) VALUES (?, ?, ?, ?)').run(id, b.upto, invoiceNo, Date.now());
    return reply.code(201).send({ id: Number(info.lastInsertRowid), upto: b.upto, invoice_no: invoiceNo });
  });

  // Rückgängig: nur die neueste Markierung
  app.delete('/api/customers/:id/billing-marks/:markId', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number(req.params.id);
    const markId = Number(req.params.markId);
    const last = marksOf(id)[0];
    if (!last || last.id !== markId) return reply.code(409).send({ error: 'Rückgängig geht nur bei der neuesten Markierung' });
    db.prepare('DELETE FROM billing_marks WHERE id = ?').run(markId);
    return { ok: true };
  });
}
