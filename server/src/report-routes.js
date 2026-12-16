import { getSettings } from './db.js';
import { legFull } from './kmsheets.js';
import { buildReportModel, isDateKey, daysBetween, loadCustomerSegments, renderReportPdf, reportFileName } from './report.js';

const KM_RATE = 0.5;

/**
 * Baut den Kundenbericht. Ergebnis: { error, code } oder { model, pdf, name, type, customer }.
 * Body: { customer_id, type: 'week'|'month'|'range', from, to, options }
 */
export async function buildCustomerReport(db, b, extra = {}) {
  const fail = (code, error) => ({ code, error });
  {
    const type = ['week', 'month', 'range'].includes(b.type) ? b.type : 'range';
    if (!isDateKey(b.from) || !isDateKey(b.to) || b.to < b.from) {
      return fail(400, 'Zeitraum ungültig (von und bis als Datum)');
    }
    if (daysBetween(b.from, b.to).length > 370) return fail(400, 'Der Zeitraum darf höchstens ein Jahr lang sein');
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(b.customer_id));
    if (!customer) return fail(404, 'Kunde nicht gefunden');

    const options = b.options ?? {};
    const rate = customer.hourly_rate ?? null;
    const wantsMoney = options.cols?.amount ?? true;
    if (rate == null && (wantsMoney || options.cols?.rate)) {
      return fail(400, 'Für diesen Kunden ist noch kein Stundensatz eingetragen. Bitte unter „Kunden und Projekte“ nachtragen oder Satz und Betrag abschalten.');
    }
    const address =
      customer.address ||
      db.prepare("SELECT address FROM sites WHERE customer_id = ? AND address IS NOT NULL AND address != '' ORDER BY id LIMIT 1").get(customer.id)?.address ||
      '';
    const company = getSettings(db).company ?? {};
    const { segments, breaks } = loadCustomerSegments(db, customer.id, b.from, b.to);
    // Baustellen, an denen im Zeitraum gearbeitet wurde (für Kopf, Spalte „Baustelle“ und Anfahrt).
    const siteIds = [...new Set(segments.filter((x) => x.siteId != null).map((x) => x.siteId))];
    const siteRows = siteIds.map((id) => db.prepare('SELECT id, name, address, lat, lng FROM sites WHERE id = ?').get(id)).filter(Boolean);
    const notes = {};
    const timedNotes = []; // Texte zu einem bestimmten Balken
    const noteRows = db
      .prepare(
        `SELECT n.date, n.text, n.at FROM notes n JOIN sites si ON si.id = n.site_id
         WHERE si.customer_id = ? AND n.date >= ? AND n.date <= ? AND n.text != '' AND n.kind = 'arbeit' ORDER BY n.date, n.updated_at`,
      )
      .all(customer.id, b.from, b.to);
    for (const r of noteRows) {
      if (r.at != null) timedNotes.push(r);
      else notes[r.date] = notes[r.date] ? `${notes[r.date]}\n${r.text}` : r.text;
    }
    const model = buildReportModel({
      notes,
      timedNotes,
      segments,
      breaks,
      customer: { name: customer.name, address },
      rate,
      issuer: { name: company.name, email: company.email },
      type,
      from: b.from,
      to: b.to,
      options,
      sites: siteRows.map((x) => ({ id: x.id, name: x.name, address: x.address ?? '' })),
    });
    // Nur Baustellen, die im Bericht wirklich vorkommen (Tage im Zeitraum).
    const used = new Set(model.rows.flatMap((r) => r.siteIds));
    model.sites = model.sites.filter((x) => used.has(x.id));
    // Anfahrt: pro Arbeitstag Firma → Baustelle(n) des Tages → Firma. Fahrzeit nach Google (zum Stundensatz), Kilometer mit 0,50 € pro km.
    // Ziel einer Baustelle: zuerst ihre Position, dann ihre Adresse, zuletzt die Adresse des Kunden (mit Warnung im Bericht).
    // Die Strecken merkt sich Spur unter „von – nach“. Ändert sich Position oder Adresse, ändert sich das Ziel und Google wird neu gefragt.
    if (options.travel && !extra.dryRun) {
      if (rate == null) return fail(400, 'Für die Anfahrt braucht der Kunde einen Stundensatz.');
      const origin = company.address || 'Keltenstraße 31, 82343 Pöcking';
      const warnings = [];
      const destOf = (site) => {
        if (site && site.lat != null && site.lng != null) return `${site.lat},${site.lng}`;
        if (site?.address) return site.address;
        if (customer.address) {
          const w = `Achtung: Für „${site?.name ?? 'die Baustelle'}“ fehlen Position und Adresse. Die Anfahrt ist bis zur Adresse des Kunden gerechnet.`;
          if (!warnings.includes(w)) warnings.push(w);
          return customer.address;
        }
        return null;
      };
      const siteById = new Map(siteRows.map((x) => [x.id, x]));
      // Ohne Kundennamen, wie in der Stundentabelle („Pauliweg 1, Feldhütter“ → „Pauliweg 1“).
      const shortSite = (n) => { const parts = String(n).split(/\s*,\s*/); return parts.length > 1 ? parts.filter((x) => x.toLowerCase() !== String(customer.name).toLowerCase()).join(', ') || n : n; };
      const skip = new Set(Array.isArray(options.travel_skip) ? options.travel_skip.filter((d) => isDateKey(d)) : []);
      // Haken pro Person: „Datum|Name“. Ist an einem Tag niemand angehakt, steht der Tag mit 0 im Bericht.
      const skipPerson = new Set(Array.isArray(options.travel_skip_persons) ? options.travel_skip_persons.map(String) : []);
      const days = [];
      for (const r of model.rows) {
        if (!r.persons.length || skip.has(r.date)) continue;
        const stations = r.siteIds.map((id) => siteById.get(id)).filter(Boolean);
        if (!stations.length) stations.push(null); // Arbeit ohne Baustelle: Kundenadresse
        const siteText = stations.map((x) => (x ? shortSite(x.name) : customer.name)).join(' / ');
        const riders = new Set(r.persons.map((p) => p.name).filter((n) => !skipPerson.has(`${r.date}|${n}`))).size;
        if (!riders) {
          days.push({ label: r.label, weekday: r.weekday, persons: 0, minutes: 0, km: 0, site: siteText, timeAmount: 0, kmAmount: 0 });
          continue;
        }
        const targets = stations.map(destOf);
        if (targets.some((t) => !t)) return fail(400, 'Für die Anfahrt fehlt bei einer Baustelle die Position oder Adresse (und beim Kunden die Adresse). Bitte bei „Kunden und Projekte“ eintragen.');
        let minutes = 0;
        let kmSum = 0;
        try {
          if (targets.length === 1) {
            // Eine Baustelle: einfache Strecke mal zwei (hin und zurück).
            const one = await legFull(db, origin, targets[0]);
            minutes = one.minutes * 2;
            kmSum = one.km * 2;
          } else {
            let prev = origin;
            for (const t of [...targets, origin]) { const l = await legFull(db, prev, t); minutes += l.minutes; kmSum += l.km; prev = t; }
          }
        } catch (e) { return fail(400, `Anfahrt: ${e.message}`); }
        const km = Math.round(kmSum * 10) / 10;
        days.push({
          label: r.label, weekday: r.weekday, persons: riders, minutes, km,
          site: siteText,
          // Fahrzeit zählt für jede Person (alle fahren hin und zurück), die Kilometer nur einmal (ein Transporter).
          timeAmount: Math.round((minutes / 60) * rate * riders * 100) / 100,
          kmAmount: Math.round(km * KM_RATE * 100) / 100,
        });
      }
      const sum = (k) => Math.round(days.reduce((a, d) => a + d[k], 0) * 100) / 100;
      const destination = model.sites.length === 1 ? model.sites[0].name : model.sites.length > 1 ? 'Baustellen' : customer.name;
      model.travel = { origin, destination, warnings, kmRate: KM_RATE, rate, days, totals: { personMinutes: days.reduce((a, d) => a + d.minutes * d.persons, 0), km: sum('km'), timeAmount: sum('timeAmount'), kmAmount: sum('kmAmount') } };
    }
    if (extra.dryRun) return { model, customer };
    Object.assign(model, extra);
    const pdf = await renderReportPdf(model);
    const name = reportFileName(model, type, b.from, b.to);
    return { model, pdf, name, type, customer };
  }
}

export function registerReportRoutes(app, { db, requireAdmin }) {
  // Tage mit Arbeit im Zeitraum (für die Haken bei der Anfahrt). Body wie beim Kundenbericht, ohne PDF und ohne Google.
  app.post('/api/reports/days', { preHandler: requireAdmin }, async (req, reply) => {
    const r = await buildCustomerReport(db, { ...(req.body ?? {}), options: { ...(req.body?.options ?? {}), cols: { ...(req.body?.options?.cols ?? {}), amount: false, rate: false } } }, { dryRun: true });
    if (r.error) return reply.code(r.code).send({ error: r.error });
    return r.model.rows.filter((d) => d.persons.length).map((d) => {
      // Zwei Besuche einer Person sind zwei Zeilen im Bericht, hier zählt die Person einmal.
      const own = new Map();
      for (const p of d.persons) own.set(p.name, (own.get(p.name) ?? 0) + p.netto);
      return {
        date: d.date, label: d.label, persons: [...own.keys()],
        hours: Math.round(d.persons.reduce((a, p) => a + p.netto, 0) * 100) / 100,
        max_hours: Math.round(Math.max(...own.values()) * 100) / 100,
      };
    });
  });

  // Kundenbericht als PDF. Body: { customer_id, type: 'week'|'month'|'range', from, to, options, download }
  app.post('/api/reports/customer', { preHandler: requireAdmin }, async (req, reply) => {
    const b = req.body ?? {};
    const r = await buildCustomerReport(db, b);
    if (r.error) return reply.code(r.code).send({ error: r.error });
    const { pdf, name } = r;
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', `${b.download ? 'attachment' : 'inline'}; filename="bericht.pdf"; filename*=UTF-8''${encodeURIComponent(name)}.pdf`);
    return reply.send(pdf);
  });
}
