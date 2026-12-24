import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { buildApp } from '../src/app.js';
import { createUser } from '../src/auth.js';
import { buildReportModel, renderReportPdf, periodLabel, isoWeek, fmtH, fmtEur, reportFileName } from '../src/report.js';

const T = (d, hm) => {
  const [h, m] = hm.split(':').map(Number);
  const [y, mo, da] = d.split('-').map(Number);
  return Date.UTC(y, mo - 1, da, h - 2, m); // Sommerzeit (UTC+2)
};
const seg = (userId, name, d, a, b) => ({ userId, name, start: T(d, a), end: T(d, b) });
const base = { customer: { name: 'SN 26055', address: 'Lilienstraße 77, 82343 Pöcking' }, rate: 55, from: '2026-05-26', to: '2026-05-31', type: 'range' };

test('Zeitraum-Beschriftung: Woche, Monat, Von–Bis', () => {
  assert.equal(periodLabel('week', '2026-05-26', '2026-06-01'), 'KW 22/2026');
  assert.equal(periodLabel('month', '2026-10-01', '2026-10-31'), 'Oktober 2026');
  assert.equal(periodLabel('range', '2026-05-26', '2026-06-03'), '26.05.2026 – 03.06.2026');
  assert.deepEqual(isoWeek('2026-01-01'), { year: 2026, week: 1 });
  assert.deepEqual(isoWeek('2027-01-01'), { year: 2026, week: 53 });
});

test('Zahlenformat: Dezimalstunden mit h, Euro mit Tausenderpunkt', () => {
  assert.equal(fmtH(0.75), '0,75 h');
  assert.equal(fmtH(74.5), '74,50 h');
  assert.equal(fmtEur(4097.5), '4.097,50 €');
  assert.equal(fmtEur(55), '55,00 €');
});

test('Modell: ein Block pro Tag, Namen sortiert, Pause nur wenn gezeigt, Summe stimmt', () => {
  const segments = [
    seg(2, 'Serhii', '2026-05-26', '07:15', '15:45'),
    seg(1, 'Mykhaylo', '2026-05-26', '07:00', '12:00'),
    seg(1, 'Mykhaylo', '2026-05-26', '12:45', '16:00'),
    seg(1, 'Mykhaylo', '2026-05-28', '09:00', '09:30'),
  ];
  const breaks = [{ userId: 1, start: T('2026-05-26', '12:00'), end: T('2026-05-26', '12:45') }];
  const m = buildReportModel({ ...base, segments, breaks });
  assert.equal(m.rows.length, 2); // Tage ohne Arbeit sind aus
  const day = m.rows[0];
  assert.equal(day.label, 'Di. 26.05.2026');
  assert.deepEqual(day.persons.map((p) => p.name), ['Mykhaylo', 'Serhii']);
  const my = day.persons[0];
  assert.equal(my.von, '07:00');
  assert.equal(my.bis, '16:00');
  assert.equal(my.netto, 8.25);
  assert.equal(my.pause, 0.75);
  assert.equal(my.brutto, 9);
  assert.equal(my.betrag, 453.75);
  assert.equal(m.rows[1].persons[0].netto, 0.5);
  assert.equal(m.totals.netto, 8.25 + 8.5 + 0.5);
  assert.equal(m.totals.betrag, 453.75 + 467.5 + 27.5);
  // Ohne Pausenspalte keine Pause und Brutto = Netto
  const ohne = buildReportModel({ ...base, segments, breaks, options: { cols: { pause: false } } });
  assert.equal(ohne.rows[0].persons[0].pause, 0);
  assert.equal(ohne.rows[0].persons[0].brutto, 8.25);
});

test('Tage ohne Arbeit: nur mit Häkchen, dann jeder Kalendertag', () => {
  const segments = [seg(1, 'A', '2026-05-27', '07:00', '08:00')];
  const mit = buildReportModel({ ...base, segments, options: { zero_days: true } });
  assert.equal(mit.rows.length, 6);
  assert.equal(mit.rows[0].persons.length, 0);
  assert.equal(mit.rows[5].weekday, 6); // Sonntag 31.05.
});

test('Runden: erst Von und Bis auf die nächsten 5 Minuten, daraus Stunden und Betrag', () => {
  const segments = [seg(1, 'Wladi', '2026-05-26', '08:19', '13:35'), seg(1, 'Wladi', '2026-05-27', '10:03', '12:31')];
  const m = buildReportModel({ ...base, segments, options: { round_minutes: 5 } });
  assert.deepEqual(m.rows.map((r) => [r.persons[0].von, r.persons[0].bis, r.persons[0].netto, r.persons[0].betrag]), [
    ['08:20', '13:35', 5.25, 288.75],
    ['10:05', '12:30', 2.42, 133.1],
  ]);
  assert.deepEqual(m.totals, { netto: 7.67, betrag: 421.85 });
  // Ohne Runden bleibt alles minutengenau
  const genau = buildReportModel({ ...base, segments });
  assert.equal(genau.rows[0].persons[0].von, '08:19');
  assert.equal(genau.rows[0].persons[0].netto, 5.27);
});

test('Runden mit Pause: Netto plus Pause gleich Brutto, passend zu Von und Bis', () => {
  const segments = [seg(1, 'A', '2026-05-27', '07:02', '12:01'), seg(1, 'A', '2026-05-27', '12:44', '16:03')];
  const breaks = [{ userId: 1, start: T('2026-05-27', '12:01'), end: T('2026-05-27', '12:44') }];
  const p = buildReportModel({ ...base, segments, breaks, options: { round_minutes: 5 } }).rows[0].persons[0];
  assert.deepEqual([p.von, p.bis, p.netto, p.pause, p.brutto], ['07:00', '16:05', 8.33, 0.75, 9.08]);
});

test('Dateiname nach Schema', () => {
  const m = buildReportModel({ ...base, segments: [], from: '2026-02-01', to: '2026-02-17' });
  assert.equal(reportFileName(m, 'range', '2026-02-01', '2026-02-17'), 'SN 26055, Lilienstraße 77, 01.02. bis 17.02.2026');
});

test('PDF: erzeugt, auch mit sehr langer Notiz über mehrere Seiten und im Querformat', async () => {
  const segments = [seg(1, 'A', '2026-05-26', '07:00', '16:00'), seg(2, 'B', '2026-05-26', '07:00', '16:00')];
  const notes = { '2026-05-26': 'Wände gespachtelt und geschliffen. '.repeat(400) };
  for (const options of [{}, { orientation: 'landscape', cols: { rate: true } }]) {
    const pdf = await renderReportPdf(buildReportModel({ ...base, segments, notes, options }));
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    const pages = pdf.toString('latin1').match(/\/Type \/Page\b/g)?.length ?? 0;
    assert.ok(pages >= 2, `mehrere Seiten erwartet, gefunden ${pages}`);
  }
});

async function setup() {
  const db = openDb(':memory:');
  const boss = createUser(db, { name: 'Wladi', language: 'de', role: 'admin' });
  const worker = createUser(db, { name: 'Mykhaylo', language: 'de' });
  const app = await buildApp({ db });
  const login = async (code) => (await app.inject({ method: 'POST', url: '/api/login', payload: { code } })).json().token;
  return { db, app, boss, worker, bossToken: await login(boss.code), workerToken: await login(worker.code) };
}

test('Route: PDF für einen Kunden, nur für den Chef, mit Prüfung der Eingaben', async () => {
  const { db, app, worker, bossToken, workerToken } = await setup();
  const cust = db.prepare("INSERT INTO customers (name, address, hourly_rate) VALUES ('SN 26055', 'Lilienstraße 77, Pöcking', 55)").run();
  const site = db.prepare("INSERT INTO sites (customer_id, name, color) VALUES (?, 'Lilienstraße 77', '#ff0000')").run(Number(cust.lastInsertRowid));
  const day = db.prepare('INSERT INTO days (user_id, client_id, started_at, ended_at) VALUES (?, ?, ?, ?)').run(worker.id, 'client-day-1', T('2026-05-26', '07:00'), T('2026-05-26', '16:00'));
  db.prepare("INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at) VALUES (?, 'client-seg-1', ?, 'work', ?, ?)").run(
    Number(day.lastInsertRowid), Number(site.lastInsertRowid), T('2026-05-26', '07:00'), T('2026-05-26', '16:00'),
  );
  const payload = { customer_id: Number(cust.lastInsertRowid), type: 'range', from: '2026-05-26', to: '2026-05-31' };
  const auth = (t) => ({ authorization: `Bearer ${t}` });

  assert.equal((await app.inject({ method: 'POST', url: '/api/reports/customer', payload })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/reports/customer', payload, headers: auth(workerToken) })).statusCode, 403);

  const ok = await app.inject({ method: 'POST', url: '/api/reports/customer', payload, headers: auth(bossToken) });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.headers['content-type'], 'application/pdf');
  assert.match(ok.headers['content-disposition'], /inline/);
  assert.match(decodeURIComponent(ok.headers['content-disposition']), /SN 26055, Lilienstraße 77, 26\.05\. bis 31\.05\.2026\.pdf/);
  assert.equal(ok.rawPayload.subarray(0, 5).toString(), '%PDF-');

  const bad = await app.inject({ method: 'POST', url: '/api/reports/customer', payload: { ...payload, to: '2026-05-01' }, headers: auth(bossToken) });
  assert.equal(bad.statusCode, 400);
  const nocust = await app.inject({ method: 'POST', url: '/api/reports/customer', payload: { ...payload, customer_id: 999 }, headers: auth(bossToken) });
  assert.equal(nocust.statusCode, 404);

  db.prepare('UPDATE customers SET hourly_rate = NULL').run();
  const norate = await app.inject({ method: 'POST', url: '/api/reports/customer', payload, headers: auth(bossToken) });
  assert.equal(norate.statusCode, 400);
  assert.match(norate.json().error, /Stundensatz/);
  const noMoney = await app.inject({ method: 'POST', url: '/api/reports/customer', payload: { ...payload, options: { cols: { amount: false } } }, headers: auth(bossToken) });
  assert.equal(noMoney.statusCode, 200);
});

test('Besichtigung: Zeit sichtbar, aber 0 € (free); bei Abrechnung (bill) wie normale Arbeit', () => {
  const normal = { ...seg(1, 'Wladi', '2026-05-26', '08:00', '09:00'), free: false };
  const besicht = { ...seg(1, 'Wladi', '2026-05-26', '09:00', '10:00'), free: true };
  const m = buildReportModel({ ...base, segments: [normal, besicht] });
  const p = m.rows.find((r) => r.persons.length).persons[0];
  assert.equal(p.netto, 2);
  assert.equal(p.betrag, 55);
  const m2 = buildReportModel({ ...base, segments: [normal, { ...besicht, free: false }] });
  assert.equal(m2.rows.find((r) => r.persons.length).persons[0].betrag, 110);
});

test('Route: Anfahrt mitberechnen (Fahrzeit mal Stundensatz, Kilometer mal 0,50)', async () => {
  const { db, app, worker, bossToken } = await setup();
  const cust = db.prepare("INSERT INTO customers (name, address, hourly_rate) VALUES ('Stefan Feldafing', 'Hauptstraße 1, 82340 Feldafing', 60)").run();
  const site = db.prepare("INSERT INTO sites (customer_id, name, color) VALUES (?, 'Hauptstraße 1', '#ff0000')").run(Number(cust.lastInsertRowid));
  const day = db.prepare('INSERT INTO days (user_id, client_id, started_at, ended_at) VALUES (?, ?, ?, ?)').run(worker.id, 'client-day-9', T('2026-05-26', '07:00'), T('2026-05-26', '16:00'));
  db.prepare("INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at) VALUES (?, 'client-seg-9', ?, 'work', ?, ?)").run(
    Number(day.lastInsertRowid), Number(site.lastInsertRowid), T('2026-05-26', '07:00'), T('2026-05-26', '16:00'),
  );
  const payload = { customer_id: Number(cust.lastInsertRowid), type: 'range', from: '2026-05-26', to: '2026-05-31', options: { travel: true } };
  const post = () => app.inject({ method: 'POST', url: '/api/reports/customer', payload, headers: { authorization: `Bearer ${bossToken}` } });
  assert.match((await post()).json().error, /Anfahrt/); // ohne Google-Schlüssel
  db.prepare("INSERT OR REPLACE INTO secrets (name, value) VALUES ('google_maps_key', ?)").run('K'.repeat(39));
  const real = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ routes: [{ distanceMeters: 21000, duration: '1200s' }] }) }); // 21 km, 20 Minuten einfach
    const r = await post();
    assert.equal(r.statusCode, 200);
    assert.equal(r.rawPayload.subarray(0, 5).toString(), '%PDF-');
    const rows = db.prepare('SELECT km, minutes FROM route_cache').all();
    assert.equal(rows[0].km, 21); assert.equal(rows[0].minutes, 20);
  } finally { globalThis.fetch = real; }
});

// --- Anfahrt zur Baustelle (Fehler Pauliweg: es wurde bis zur Kundenadresse in Augsburg gerechnet) ---
async function pauliSetup() {
  const { db, worker } = await setup();
  const cust = Number(db.prepare("INSERT INTO customers (name, address, hourly_rate) VALUES ('Feldhütter', 'Musterweg 5, 86150 Augsburg', 60)").run().lastInsertRowid);
  const site = Number(db.prepare("INSERT INTO sites (customer_id, name, address, lat, lng, color) VALUES (?, 'Pauliweg 1, Feldhütter', 'Pauliweg 1, 82327 Tutzing', 47.913513, 11.275352, '#2E9E4F')").run(cust).lastInsertRowid);
  let n = 0;
  const work = (siteId, d, a, b) => {
    n += 1;
    const day = db.prepare('INSERT INTO days (user_id, client_id, started_at, ended_at) VALUES (?, ?, ?, ?)').run(worker.id, `pauli-day-${n}`, T(d, a), T(d, b));
    db.prepare("INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at) VALUES (?, ?, ?, 'work', ?, ?)").run(Number(day.lastInsertRowid), `pauli-seg-${n}`, siteId, T(d, a), T(d, b));
  };
  work(site, '2026-10-13', '07:30', '16:00');
  work(site, '2026-10-14', '07:30', '15:00');
  db.prepare("INSERT OR REPLACE INTO secrets (name, value) VALUES ('google_maps_key', ?)").run('K'.repeat(39));
  return { db, cust, site, work };
}
// Google ersetzen: merkt sich die gefragten Ziele, antwortet mit 10 km und 15 Minuten (einfache Strecke).
async function withGoogle(fn) {
  const asked = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    const d = body.destination.location?.latLng ?? body.destination.address;
    asked.push(typeof d === 'string' ? d : `${d.latitude},${d.longitude}`);
    return { ok: true, status: 200, json: async () => ({ routes: [{ distanceMeters: 10000, duration: '900s' }] }) };
  };
  try { return { asked, result: await fn() }; } finally { globalThis.fetch = real; }
}
const pauliBody = (cust, options = {}) => ({ customer_id: cust, type: 'range', from: '2026-10-13', to: '2026-10-14', options: { travel: true, ...options } });

test('Anfahrt Pauliweg: Ziel ist die Position der Baustelle, nicht die Kundenadresse; 20 km und 0:30 h je Tag', async () => {
  const { buildCustomerReport } = await import('../src/report-routes.js');
  const { db, cust } = await pauliSetup();
  const { asked, result } = await withGoogle(() => buildCustomerReport(db, pauliBody(cust)));
  assert.equal(result.error, undefined, result.error);
  assert.deepEqual([...new Set(asked)], ['47.913513,11.275352'], 'Google wird mit der Position der Baustelle gefragt');
  const t = result.model.travel;
  assert.equal(t.days.length, 2);
  for (const d of t.days) { assert.equal(d.km, 20); assert.equal(d.minutes, 30); assert.equal(d.site, 'Pauliweg 1'); }
  assert.deepEqual(t.warnings, []);
  assert.equal(t.destination, 'Pauliweg 1, Feldhütter');
  // Kopf: Baustelle im Modell, Dateiname mit der Baustelle statt Augsburg
  assert.deepEqual(result.model.sites.map((x) => x.name), ['Pauliweg 1, Feldhütter']);
  assert.equal(result.name, 'Feldhütter, Pauliweg 1, 13.10. bis 14.10.2026');
  assert.equal(result.pdf.subarray(0, 5).toString(), '%PDF-');
  assert.equal(result.model.options.head_site, true);
  assert.equal(result.model.options.head_customer, true);
});

test('Anfahrt: ohne Position die Adresse der Baustelle, ohne beides die Kundenadresse mit Warnung', async () => {
  const { buildCustomerReport } = await import('../src/report-routes.js');
  const { db, cust, site } = await pauliSetup();
  db.prepare('UPDATE sites SET lat = NULL, lng = NULL WHERE id = ?').run(site);
  let r = await withGoogle(() => buildCustomerReport(db, pauliBody(cust)));
  assert.deepEqual([...new Set(r.asked)], ['Pauliweg 1, 82327 Tutzing']);
  assert.deepEqual(r.result.model.travel.warnings, []);
  db.prepare("UPDATE sites SET address = NULL WHERE id = ?").run(site);
  r = await withGoogle(() => buildCustomerReport(db, pauliBody(cust)));
  assert.deepEqual([...new Set(r.asked)], ['Musterweg 5, 86150 Augsburg']);
  assert.equal(r.result.model.travel.warnings.length, 1);
  assert.match(r.result.model.travel.warnings[0], /Adresse des Kunden/);
});

test('Anfahrt: neue Position der Baustelle wird neu gerechnet, gleiche Position aus dem Speicher', async () => {
  const { buildCustomerReport } = await import('../src/report-routes.js');
  const { db, cust, site } = await pauliSetup();
  let r = await withGoogle(() => buildCustomerReport(db, pauliBody(cust)));
  assert.equal(r.asked.length, 1, 'beide Tage gleiche Strecke: Google nur einmal');
  r = await withGoogle(() => buildCustomerReport(db, pauliBody(cust)));
  assert.equal(r.asked.length, 0, 'zweiter Bericht: aus dem Speicher');
  db.prepare('UPDATE sites SET lat = 47.9137, lng = 11.2760 WHERE id = ?').run(site);
  r = await withGoogle(() => buildCustomerReport(db, pauliBody(cust)));
  assert.deepEqual(r.asked, ['47.9137,11.276'], 'neue Position: Google wird neu gefragt');
});

test('Zwei Baustellen im Zeitraum: Spalte Baustelle, Anfahrt Firma → A → B → Firma', async () => {
  const { buildCustomerReport } = await import('../src/report-routes.js');
  const { db, cust, work } = await pauliSetup();
  const site2 = Number(db.prepare("INSERT INTO sites (customer_id, name, address, lat, lng, color) VALUES (?, 'Seestraße 3', 'Seestraße 3, 82327 Tutzing', 47.9, 11.28, '#1E88E5')").run(cust).lastInsertRowid);
  work(site2, '2026-10-14', '15:30', '17:00');
  const { asked, result } = await withGoogle(() => buildCustomerReport(db, pauliBody(cust)));
  assert.equal(result.error, undefined, result.error);
  assert.deepEqual(result.model.sites.map((x) => x.name), ['Pauliweg 1, Feldhütter', 'Seestraße 3']);
  const [d13, d14] = result.model.travel.days;
  assert.equal(d13.site, 'Pauliweg 1');
  assert.equal(d14.site, 'Pauliweg 1 / Seestraße 3');
  assert.equal(d14.km, 30, 'drei Teilstrecken zu je 10 km');
  assert.ok(asked.includes('47.9,11.28'));
  const p14 = result.model.rows.find((x) => x.date === '2026-10-14').persons[0];
  assert.equal(p14.site, 'Pauliweg 1 / Seestraße 3');
  assert.equal(result.model.travel.destination, 'Baustellen');
  assert.equal(result.pdf.subarray(0, 5).toString(), '%PDF-');
});

test('Zwei Besuche am Tag: zwei Zeilen, gleiche Tagesstunden, jeder mit eigenem Text', () => {
  const at = (h, m) => Date.UTC(2026, 10, 4, h - 1, m);
  const seg = (a, b) => ({ userId: 1, name: 'Wladi', start: a, end: b, siteId: 1, free: false });
  const base = { customer: { name: 'Angerer' }, rate: 60, from: '2026-11-04', to: '2026-11-04', sites: [{ id: 1, name: 'Schusterstraße' }], options: { cols: { note: true } } };
  const segments = [seg(at(15, 50), at(16, 20)), seg(at(8, 40), at(9, 45))];
  const m = buildReportModel({ ...base, segments, notes: { '2026-11-04': 'gespachtelt' }, timedNotes: [{ date: '2026-11-04', at: at(15, 50), text: 'nachgearbeitet' }] });
  const [row] = m.rows;
  assert.deepEqual(row.persons.map((p) => [p.von, p.bis, p.netto, p.betrag]), [['08:40', '09:45', 1.08, 64.8], ['15:50', '16:20', 0.5, 30]]);
  assert.deepEqual(m.totals, { netto: 1.58, betrag: 94.8 });
  assert.deepEqual(row.blocks.map((b) => [b.persons.length, b.note]), [[1, 'gespachtelt'], [1, 'nachgearbeitet']]);
  assert.equal(row.note, 'gespachtelt\nnachgearbeitet');
  // Eine Pause in der Lücke trennt nicht.
  const paused = buildReportModel({ ...base, segments: [seg(at(8, 0), at(12, 0)), seg(at(12, 45), at(16, 0))], breaks: [{ userId: 1, start: at(12, 0), end: at(12, 45) }] });
  assert.equal(paused.rows[0].persons.length, 1);
  assert.equal(paused.rows[0].blocks, undefined);
});

test('Anfahrt-Seite entfällt bei 0 €, bleibt bei Betrag oder Warnung', async () => {
  const { hasTravelPage } = await import('../src/report.js');
  const days = [{ label: 'x' }];
  assert.equal(hasTravelPage({}), false);
  assert.equal(hasTravelPage({ travel: { days, totals: { timeAmount: 0, kmAmount: 0 } } }), false);
  assert.equal(hasTravelPage({ travel: { days, totals: { timeAmount: 0, kmAmount: 12.5 } } }), true);
  assert.equal(hasTravelPage({ travel: { days, warnings: ['Adresse fehlt'], totals: { timeAmount: 0, kmAmount: 0 } } }), true);
});
