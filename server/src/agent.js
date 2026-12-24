import { randomBytes } from 'node:crypto';
import { hashToken } from './auth.js';
import { mondayOfDate } from './weeksheets.js';
import { listReleases, releaseDetail, markInvoiced } from './releases.js';
import { initBriefkasten, offeneFuer, claim, finish, empfaengerKey } from './briefkasten.js';

// Zugang für Agenten (Claude Code in der Werkstatt): NUR LESEN, getrennt vom Login des Chefs.
// Der Schlüssel sieht nur, was der Chef als abgegebenen Zettel bekommt: Zeiten, Pausen, Kilometer, Beschreibungen,
// Kunden, Baustellen, Mitarbeiter (Name). Keine GPS-Punkte, keine Zugangscodes, keine Änderungen.
const TZ = 'Europe/Berlin';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const KIND_NAME = { work: 'Arbeit', travel: 'Fahrt', break: 'Pause', private: 'Privat' };
const WEEK_STATUS = { confirmed: 'bestätigt', sent: 'geschickt, noch nicht bestätigt', rejected: 'zurückgewiesen' };

const fmtLocal = (ms) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(ms)).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
};
const hours = (ms) => Math.round((ms / 3600000) * 100) / 100;

export function registerAgentRoutes(app, { db, requireAdmin }) {
  initBriefkasten(db);
  // --- Verwaltung der Schlüssel (nur der Chef, mit seinem Login) ---
  app.post('/api/agent-keys', { preHandler: requireAdmin }, async (req, reply) => {
    const label = typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 60) : '';
    if (!label) return reply.code(400).send({ error: 'Name für den Schlüssel fehlt' });
    const key = `spur_ag_${randomBytes(32).toString('hex')}`;
    const canMark = req.body?.can_mark === true ? 1 : 0; // darf nur „Entwurf angelegt“ melden, sonst nichts schreiben
    const canBrief = req.body?.can_briefkasten === true ? 1 : 0; // darf Aufträge aus dem Briefkasten holen und Ergebnisse zurücklegen
    const info = db.prepare('INSERT INTO agent_keys (label, key_hash, created_at, can_mark, can_briefkasten) VALUES (?, ?, ?, ?, ?)').run(label, hashToken(key), Date.now(), canMark, canBrief);
    return { id: Number(info.lastInsertRowid), label, can_mark: !!canMark, can_briefkasten: !!canBrief, key }; // der Schlüssel wird nur dieses eine Mal gezeigt
  });

  app.get('/api/agent-keys', { preHandler: requireAdmin }, async () =>
    db.prepare('SELECT id, label, created_at, last_used_at, revoked_at, can_mark, can_briefkasten FROM agent_keys ORDER BY id DESC').all(),
  );

  app.delete('/api/agent-keys/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const r = db.prepare('UPDATE agent_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(Date.now(), Number(req.params.id));
    if (!r.changes) return reply.code(404).send({ error: 'Schlüssel nicht gefunden oder schon gesperrt' });
    return { ok: true };
  });

  // --- Lesen mit dem Agenten-Schlüssel: Authorization: Bearer spur_ag_... ---
  async function requireAgent(req, reply) {
    const header = req.headers.authorization ?? '';
    const key = header.startsWith('Bearer spur_ag_') ? header.slice(7) : '';
    const row = key ? db.prepare('SELECT id, can_mark, can_briefkasten FROM agent_keys WHERE key_hash = ? AND revoked_at IS NULL').get(hashToken(key)) : undefined;
    if (!row) return reply.code(401).send({ error: 'Schlüssel ungültig oder gesperrt' });
    db.prepare('UPDATE agent_keys SET last_used_at = ? WHERE id = ?').run(Date.now(), row.id);
    req.agentCanMark = !!row.can_mark;
    req.agentCanBriefkasten = !!row.can_briefkasten;
  }

  // --- Briefkasten: Aufträge von Lotse abholen und Ergebnisse zurücklegen (nur mit dem Recht „Briefkasten“) ---
  const needBriefkasten = (req, reply) => (req.agentCanBriefkasten ? null : reply.code(403).send({ error: 'Dieser Schlüssel hat nicht das Recht „Briefkasten“' }));
  // Offene Aufträge. Optional ?empfaenger=beleg (beleg, akquise, bau, info, hammer).
  app.get('/api/agent/briefkasten', { preHandler: requireAgent }, async (req, reply) => {
    if (needBriefkasten(req, reply)) return;
    const raw = req.query?.empfaenger;
    const key = raw ? empfaengerKey(raw) : null;
    if (raw && !key) return reply.code(400).send({ error: 'Empfänger unbekannt (beleg, akquise, bau, info, hammer)' });
    return offeneFuer(db, key);
  });
  // „Ich arbeite daran.“ 409, wenn ein anderer den Auftrag schon hat.
  app.post('/api/agent/briefkasten/:id/start', { preHandler: requireAgent }, async (req, reply) => {
    if (needBriefkasten(req, reply)) return;
    return claim(db, Number(req.params.id)) ? { ok: true } : reply.code(409).send({ error: 'Auftrag nicht mehr offen' });
  });
  // Ergebnis zurücklegen: { status: 'fertig' | 'fehler', text }
  app.post('/api/agent/briefkasten/:id/ergebnis', { preHandler: requireAgent }, async (req, reply) => {
    if (needBriefkasten(req, reply)) return;
    const status = req.body?.status;
    if (status !== 'fertig' && status !== 'fehler') return reply.code(400).send({ error: 'status muss fertig oder fehler sein' });
    return finish(db, Number(req.params.id), status, req.body?.text) ? { ok: true } : reply.code(409).send({ error: 'Auftrag ist nicht in Arbeit (erst /start aufrufen)' });
  });

  // Freigegebene Kundenzettel. status: freigegeben (Standard), entwurf, abgerechnet, all. Mit Positionen für die Rechnung.
  app.get('/api/agent/releases', { preHandler: requireAgent }, async (req, reply) => {
    const status = req.query?.status ?? 'freigegeben';
    if (!['freigegeben', 'entwurf', 'abgerechnet', 'all'].includes(status)) return reply.code(400).send({ error: 'status: freigegeben, entwurf, abgerechnet oder all' });
    const rows = status === 'all' ? listReleases(db) : listReleases(db, 'WHERE r.status = ?', [status]);
    return rows.map((r) => releaseDetail(db, r.id));
  });

  // Das fertige PDF eines Zettels (zum Anhängen oder Ablegen).
  app.get('/api/agent/releases/:id/pdf', { preHandler: requireAgent }, async (req, reply) => {
    const r = db.prepare('SELECT pdf, sn, invoice_no FROM report_releases WHERE id = ?').get(Number(req.params.id));
    if (!r) return reply.code(404).send({ error: 'Zettel nicht gefunden' });
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', `inline; filename="${r.sn}.pdf"`);
    return reply.send(r.pdf);
  });

  // Einzige Schreibaktion, nur mit einem Schlüssel „darf Entwurf melden“: der Agent meldet, dass er einen Entwurf angelegt hat.
  app.post('/api/agent/releases/:id/draft', { preHandler: requireAgent }, async (req, reply) => {
    if (!req.agentCanMark) return reply.code(403).send({ error: 'Dieser Schlüssel darf nur lesen.' });
    const id = Number(req.params.id);
    const r = db.prepare('SELECT status FROM report_releases WHERE id = ?').get(id);
    if (!r) return reply.code(404).send({ error: 'Zettel nicht gefunden' });
    const lex = typeof req.body?.lexoffice_id === 'string' ? req.body.lexoffice_id.trim().slice(0, 80) : null;
    // Mit Rechnungsnummer (Rechnung ist in LexOffice fertig): Zettel gilt als abgerechnet. Geht aus „freigegeben“ oder „entwurf“.
    if (req.body?.invoice_no !== undefined && req.body?.invoice_no !== null && req.body?.invoice_no !== '') {
      if (r.status !== 'freigegeben' && r.status !== 'entwurf') return reply.code(409).send({ error: `Der Zettel hat schon den Status „${r.status}“.` });
      const full = db.prepare('SELECT * FROM report_releases WHERE id = ?').get(id);
      const done = await markInvoiced(db, full, req.body.invoice_no, { lexofficeId: lex || null });
      if (done.error) return reply.code(done.code).send({ error: done.error });
      return { ok: true, status: 'abgerechnet', invoice_no: done.invoiceNo };
    }
    if (r.status !== 'freigegeben') return reply.code(409).send({ error: `Der Zettel hat schon den Status „${r.status}“.` });
    db.prepare("UPDATE report_releases SET status = 'entwurf', lexoffice_id = ?, draft_at = ? WHERE id = ?").run(lex || null, Date.now(), id);
    return { ok: true };
  });

  app.get('/api/agent/customers', { preHandler: requireAgent }, async () =>
    db.prepare(`SELECT id, lexware_id, customer_no, kind, salutation, first_name, last_name, company, contact_person, name, street, zip, city, country, phone, email, hourly_rate, archived,
        created_at, COALESCE(updated_at, created_at) AS updated_at,
        (SELECT upto FROM billing_marks b WHERE b.customer_id = customers.id ORDER BY upto DESC, id DESC LIMIT 1) AS billed_until,
        (SELECT invoice_no FROM billing_marks b WHERE b.customer_id = customers.id ORDER BY upto DESC, id DESC LIMIT 1) AS billed_invoice_no
        FROM customers ORDER BY name COLLATE NOCASE`).all()
      .map((c) => ({ ...c, archived: !!c.archived })),
  );

  app.get('/api/agent/sites', { preHandler: requireAgent }, async () =>
    db.prepare('SELECT s.id, s.name, s.address, s.customer_id, c.name AS customer_name, s.archived, s.system FROM sites s LEFT JOIN customers c ON c.id = s.customer_id ORDER BY s.name COLLATE NOCASE').all()
      .map((s) => ({ ...s, archived: !!s.archived, system: s.system ?? null })),
  );

  app.get('/api/agent/users', { preHandler: requireAgent }, async () =>
    db.prepare('SELECT id, name, active FROM users ORDER BY name COLLATE NOCASE').all().map((u) => ({ ...u, active: !!u.active })),
  );

  // Abgegebene Tageszettel. Filter: from, to (Datum JJJJ-MM-TT, Pflicht), site_id, customer_id, user_id, status (all | confirmed).
  app.get('/api/agent/entries', { preHandler: requireAgent }, async (req, reply) => {
    const r = agentEntries(db, req.query ?? {});
    return r.error ? reply.code(400).send({ error: r.error }) : r.rows;
  });
}

/** Abgegebene Tageszettel (ohne GPS). Filter in [q]: from, to (Pflicht), site_id, customer_id, user_id, status. Gibt { rows } oder { error } zurück. */
export function agentEntries(db, q) {
  if (!DATE_RE.test(q.from ?? '') || !DATE_RE.test(q.to ?? '') || q.to < q.from) {
    return { error: 'from und to (JJJJ-MM-TT) werden gebraucht' };
  }
  const statusFilter = q.status ?? 'all';
  if (!['all', 'confirmed'].includes(statusFilter)) return { error: 'status: all oder confirmed' };
  const siteId = q.site_id != null ? Number(q.site_id) : null;
  const customerId = q.customer_id != null ? Number(q.customer_id) : null;
  const userId = q.user_id != null ? Number(q.user_id) : null;

  const sites = new Map(db.prepare('SELECT s.id, s.name, s.customer_id, c.name AS customer_name, c.hourly_rate FROM sites s LEFT JOIN customers c ON c.id = s.customer_id').all().map((s) => [s.id, s]));
  const rows = db.prepare('SELECT sh.*, u.name AS user_name FROM sheets sh JOIN users u ON u.id = sh.user_id WHERE sh.date >= ? AND sh.date <= ? ORDER BY sh.date, u.name').all(q.from, q.to);
  const weekStmt = db.prepare('SELECT status FROM week_sheets WHERE user_id = ? AND week_start = ?');
  const noteStmt = db.prepare('SELECT site_id, kind, text FROM notes WHERE user_id = ? AND date = ?');

  const matches = (l) => {
    const s = l.site_id != null ? sites.get(l.site_id) : null;
    if (siteId != null && l.site_id !== siteId) return false;
    if (customerId != null && s?.customer_id !== customerId) return false;
    return true;
  };
  const filtered = siteId != null || customerId != null;

  const out = [];
  for (const r of rows) {
    if (userId != null && r.user_id !== userId) continue;
    const wk = weekStmt.get(r.user_id, mondayOfDate(r.date))?.status ?? null;
    if (statusFilter === 'confirmed' && wk !== 'confirmed') continue;
    const d = JSON.parse(r.data);
    const lines = d.lines.map((l, i) => {
      const s = l.site_id != null ? sites.get(l.site_id) : null;
      return {
        kind: l.kind, kind_name: KIND_NAME[l.kind] ?? l.kind,
        site_id: l.site_id, site_name: s?.name ?? null, customer_id: s?.customer_id ?? null, customer_name: s?.customer_name ?? null,
        hourly_rate: s?.hourly_rate ?? null,
        from: fmtLocal(l.from), to: fmtLocal(l.to), hours: hours(l.to - l.from),
        km: l.km, vehicle: l.vehicle,
        _raw: l, _i: i,
      };
    });
    if (filtered) {
      // Treffer sind Zeilen der Baustelle; Fahrten direkt davor oder danach gehören dazu (Anfahrt und Abfahrt).
      const hit = lines.map((l) => matches(l._raw));
      if (!hit.some(Boolean)) continue;
      lines.forEach((l, i) => {
        l.site_match = !!hit[i];
        l.adjacent_travel = !hit[i] && l.kind === 'travel' && (!!hit[i - 1] || !!hit[i + 1]);
      });
    }
    for (const l of lines) { delete l._raw; delete l._i; }
    const grossMs = d.end - d.start;
    out.push({
      date: r.date, user_id: r.user_id, user_name: r.user_name,
      start: fmtLocal(d.start), end: fmtLocal(d.end), pause_min: d.pause_min,
      gross_hours: hours(grossMs), net_hours: hours(Math.max(0, grossMs - d.pause_min * 60000)),
      submitted_at: fmtLocal(r.submitted_at),
      week_status: wk ?? 'abgegeben',
      week_status_text: wk ? WEEK_STATUS[wk] : 'abgegeben, Woche noch nicht geschickt',
      lines,
      notes: noteStmt.all(r.user_id, r.date).map((n) => ({ site_id: n.site_id, kind: n.kind, text: n.text })),
    });
  }
  return { rows: out };
}
