import { buildCustomerReport } from './report-routes.js';
import { renderReportPdf, reportFileName, dmy, isDateKey } from './report.js';

const round2 = (n) => Math.round(n * 100) / 100;
const text = (v, max) => {
  const s = v == null ? '' : String(v).trim();
  return s ? s.slice(0, max) : null;
};
/** Mehrere Schreibvorgänge ganz oder gar nicht (node:sqlite kennt kein db.transaction). */
function inTransaction(db, fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
export const STATUS_TEXT = { freigegeben: 'freigegeben', entwurf: 'Entwurf in LexOffice angelegt', abgerechnet: 'abgerechnet' };

/** Zettel-Nummer SN-JJJJ-NNNN, pro Jahr hochgezählt. */
function nextSn(db, now = new Date()) {
  const year = now.getFullYear();
  const last = db.prepare("SELECT sn FROM report_releases WHERE sn LIKE ? ORDER BY sn DESC LIMIT 1").get(`SN-${year}-%`);
  const n = last ? Number(last.sn.split('-')[2]) + 1 : 1;
  return `SN-${year}-${String(n).padStart(4, '0')}`;
}

/** Liste ohne PDF. */
export function listReleases(db, where = '', params = []) {
  return db
    .prepare(
      `SELECT r.id, r.sn, r.customer_id, c.name AS customer_name, r.from_date, r.to_date, r.status, r.invoice_no, r.prev_invoice_nos, r.lexoffice_id,
              r.created_at, r.draft_at, r.invoiced_at
       FROM report_releases r JOIN customers c ON c.id = r.customer_id ${where} ORDER BY r.id DESC`,
    )
    .all(...params);
}

/** Alles, was ein Agent für die Rechnung braucht: Kunde, Zeitraum und fertige Positionen. */
export function releaseDetail(db, id) {
  const r = db.prepare('SELECT * FROM report_releases WHERE id = ?').get(id);
  if (!r) return null;
  const m = JSON.parse(r.model);
  const c = db.prepare('SELECT id, lexware_id, customer_no, name, street, zip, city, email, hourly_rate FROM customers WHERE id = ?').get(r.customer_id);
  const rate = m.rate ?? null;
  const positions = [];
  if (m.totals?.betrag != null && rate) {
    positions.push({ art: 'Arbeitszeit', beschreibung: `Arbeitszeit ${dmy(r.from_date)} – ${dmy(r.to_date)}`, menge: round2(m.totals.betrag / rate), einheit: 'Std', einzelpreis: rate, summe: m.totals.betrag });
  }
  if (m.travel) {
    positions.push({ art: 'Anfahrt Fahrzeit', beschreibung: 'Anfahrt Fahrzeit (hin und zurück, je Person)', menge: round2(m.travel.totals.personMinutes / 60), einheit: 'Std', einzelpreis: rate, summe: m.travel.totals.timeAmount });
    positions.push({ art: 'Kilometer', beschreibung: 'Kilometer Anfahrt (hin und zurück)', menge: m.travel.totals.km, einheit: 'km', einzelpreis: m.travel.kmRate, summe: m.travel.totals.kmAmount });
  }
  const total = round2(positions.reduce((a, p) => a + p.summe, 0));
  return {
    id: r.id, sn: r.sn, status: r.status, status_text: STATUS_TEXT[r.status] ?? r.status, invoice_no: r.invoice_no, lexoffice_id: r.lexoffice_id,
    from: r.from_date, to: r.to_date, created_at: r.created_at,
    customer: c,
    rate,
    positions,
    total_net_amount: total,
    hinweis: 'Beträge sind Nettobeträge ohne Umsatzsteuer. Steuer und Rechnungsnummer legt LexOffice fest. Bitte die Zettel-Nummer in den Rechnungsentwurf schreiben (Referenz oder Bemerkung).',
    days: m.rows.map((d) => ({ date: d.date, label: d.label, persons: d.persons.map((p) => ({ name: p.name, von: p.von, bis: p.bis, pause_h: p.pause, netto_h: p.netto, betrag: p.betrag })), note: d.note })),
    travel: m.travel ? { days: m.travel.days, totals: m.travel.totals } : null,
  };
}

/** Rechnungsnummer eintragen: PDF neu mit „Stundennachweis zu Rechnung …“, Status „abgerechnet“. Die Nummer muss neu sein. */
export async function markInvoiced(db, r, rawNo, extra = {}) {
  const invoiceNo = text(rawNo, 40);
  if (!invoiceNo) return { error: 'Rechnungsnummer fehlt', code: 400 };
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._/-]{1,39}$/u.test(invoiceNo)) return { error: 'Rechnungsnummer ungültig (Buchstaben, Zahlen, Bindestrich)', code: 400 };
  const used = db.prepare('SELECT sn FROM report_releases WHERE invoice_no = ? COLLATE NOCASE AND id <> ?').get(invoiceNo, r.id);
  if (used) return { error: `Die Rechnungsnummer ${invoiceNo} gehört schon zum Zettel ${used.sn}.`, code: 409 };
  // Wird die Nummer später geändert, merkt sich Spur die alte (zur Nachvollziehbarkeit).
  const prev = r.invoice_no && r.invoice_no !== invoiceNo ? [r.prev_invoice_nos, r.invoice_no].filter(Boolean).join(', ') : r.prev_invoice_nos ?? null;
  const model = JSON.parse(r.model);
  model.sn = r.sn;
  model.invoiceNo = invoiceNo;
  const pdf = await renderReportPdf(model);
  inTransaction(db, () => {
    db.prepare("UPDATE report_releases SET invoice_no = ?, prev_invoice_nos = ?, model = ?, pdf = ?, status = 'abgerechnet', invoiced_at = ?, lexoffice_id = COALESCE(?, lexoffice_id), draft_at = COALESCE(draft_at, ?) WHERE id = ?")
      .run(invoiceNo, prev, JSON.stringify(model), pdf, Date.now(), extra.lexofficeId ?? null, Date.now(), r.id);
    if (r.mark_id) db.prepare('UPDATE billing_marks SET invoice_no = ? WHERE id = ?').run(invoiceNo, r.mark_id);
  });
  return { invoiceNo };
}

export function registerReleaseRoutes(app, { db, requireAdmin }) {
  // Freigeben: Zettel fest speichern. Body wie beim Kundenbericht (customer_id, type, from, to, options).
  app.post('/api/reports/release', { preHandler: requireAdmin }, async (req, reply) => {
    const b = req.body ?? {};
    if (!isDateKey(b.from) || !isDateKey(b.to)) return reply.code(400).send({ error: 'Zeitraum ungültig' });
    const customerId = Number(b.customer_id);
    const clash = db
      .prepare("SELECT sn, from_date, to_date FROM report_releases WHERE customer_id = ? AND from_date <= ? AND to_date >= ?")
      .get(customerId, b.to, b.from);
    if (clash) {
      return reply.code(409).send({ error: `Für diesen Zeitraum gibt es schon einen freigegebenen Zettel (${clash.sn}, ${dmy(clash.from_date)} bis ${dmy(clash.to_date)}). Unter „Archiv“ kannst du ihn zurückziehen.` });
    }
    const marks = db.prepare('SELECT upto FROM billing_marks WHERE customer_id = ? ORDER BY upto DESC, id DESC').get(customerId);
    if (marks && b.to <= marks.upto) {
      return reply.code(409).send({ error: `Es ist bei diesem Kunden schon bis ${dmy(marks.upto)} abgerechnet. Der Zeitraum muss danach liegen.` });
    }
    const sn = nextSn(db);
    const r = await buildCustomerReport(db, b, { sn });
    if (r.error) return reply.code(r.code).send({ error: r.error });
    const now = Date.now();
    const created = inTransaction(db, () => {
      const mark = db.prepare('INSERT INTO billing_marks (customer_id, upto, invoice_no, created_at) VALUES (?, ?, ?, ?)').run(customerId, b.to, null, now);
      const info = db
        .prepare('INSERT INTO report_releases (sn, customer_id, from_date, to_date, options, model, pdf, status, mark_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(sn, customerId, b.from, b.to, JSON.stringify(b.options ?? {}), JSON.stringify(r.model), r.pdf, 'freigegeben', Number(mark.lastInsertRowid), now);
      return Number(info.lastInsertRowid);
    });
    return reply.code(201).send({ id: created, sn });
  });

  app.get('/api/releases', { preHandler: requireAdmin }, async () => listReleases(db));

  app.get('/api/releases/:id/pdf', { preHandler: requireAdmin }, async (req, reply) => {
    const r = db.prepare('SELECT * FROM report_releases WHERE id = ?').get(Number(req.params.id));
    if (!r) return reply.code(404).send({ error: 'Zettel nicht gefunden' });
    const model = JSON.parse(r.model);
    const name = r.invoice_no ? `Stundennachweis zu Rechnung ${r.invoice_no}` : `Stundennachweis ${r.sn}`;
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', `inline; filename="bericht.pdf"; filename*=UTF-8''${encodeURIComponent(name.replace(/[^\p{L}\p{N} ._-]/gu, ''))}.pdf`);
    return reply.send(r.pdf);
  });

  // Rechnungsnummer eintragen: PDF wird neu gemacht mit „Anlage zu Rechnung …“, Zettel gilt als abgerechnet.
  app.patch('/api/releases/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number(req.params.id);
    const r = db.prepare('SELECT * FROM report_releases WHERE id = ?').get(id);
    if (!r) return reply.code(404).send({ error: 'Zettel nicht gefunden' });
    const b = req.body ?? {};
    if (b.status === 'entwurf') {
      if (r.status !== 'freigegeben') return reply.code(409).send({ error: 'Nur ein freigegebener Zettel kann auf „Entwurf angelegt“ gesetzt werden.' });
      db.prepare("UPDATE report_releases SET status = 'entwurf', draft_at = ? WHERE id = ?").run(Date.now(), id);
      return { ok: true };
    }
    const done = await markInvoiced(db, r, b.invoice_no);
    if (done.error) return reply.code(done.code).send({ error: done.error });
    return { ok: true, invoice_no: done.invoiceNo };
  });

  // Zurückziehen: nur solange noch kein Entwurf und keine Rechnung daraus geworden ist.
  app.delete('/api/releases/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number(req.params.id);
    const r = db.prepare('SELECT * FROM report_releases WHERE id = ?').get(id);
    if (!r) return reply.code(404).send({ error: 'Zettel nicht gefunden' });
    if (r.status !== 'freigegeben') return reply.code(409).send({ error: 'Der Zettel ist schon weiterverarbeitet (Entwurf oder Rechnung). Zurückziehen geht nicht mehr.' });
    inTransaction(db, () => {
      db.prepare('DELETE FROM report_releases WHERE id = ?').run(id);
      if (r.mark_id) db.prepare('DELETE FROM billing_marks WHERE id = ?').run(r.mark_id);
    });
    return { ok: true };
  });
}
