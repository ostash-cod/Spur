import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { openDb } from '../src/db.js';
import { buildApp } from '../src/app.js';
import { createUser } from '../src/auth.js';
import { parseCsv, rowsToEntries, berlinMs } from '../src/clockodo.js';

// Erfundene Daten im Aufbau eines Clockodo-Exports (Semikolon, mehrzeilige Beschreibung in Anführungszeichen).
const CSV = [
  'Datum;Start;Ende;Mitarbeiter;Kunde;Beschreibung',
  '19.10.2026;08:04;11:23;Serhii Sokolik;Max Muster;Wände verputzt.',
  '19.10.2026;08:04;11:23;Mykhailo Yatsyshyn;Max Muster;',
  '21.10.2026;08:20;08:51;Volodymyr Ostash;Max Muster;',
  '21.10.2026;10:17;13:25;Volodymyr Ostash;Max Muster;"Dachplatten aufgenommen.\n- Kaminbleche gereinigt"',
  '22.10.2026;09:00;10:00;Volodymyr Ostash;Max Muster;Überschneidung mit Spur',
  ';;;;;Gesamtzeit: 6,00 h',
].join('\n');

async function setup() {
  const db = openDb(':memory:');
  const boss = createUser(db, { name: 'Wladi', role: 'admin' });
  const serhii = createUser(db, { name: 'Serhii' });
  const mykh = createUser(db, { name: 'Mykhaylo' });
  const app = await buildApp({ db });
  const token = (await app.inject({ method: 'POST', url: '/api/login', payload: { code: boss.code } })).json().token;
  const wt = (await app.inject({ method: 'POST', url: '/api/login', payload: { code: serhii.code } })).json().token;
  const cust = Number(db.prepare("INSERT INTO customers (name, address, hourly_rate) VALUES ('Max Muster', 'Weg 1, 82343 Pöcking', 55)").run().lastInsertRowid);
  const site = Number(db.prepare("INSERT INTO sites (customer_id, name, color) VALUES (?, 'Weg 1, Muster', '#2E9E4F')").run(cust).lastInsertRowid);
  const call = (method, url, payload, t = token) => app.inject({ method, url, payload, headers: { authorization: `Bearer ${t}` } });
  return { db, app, boss, serhii, mykh, cust, site, call, wt };
}
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

test('Clockodo: CSV lesen, Summenzeilen auslassen, mehrzeilige Beschreibung', () => {
  const e = rowsToEntries(parseCsv(CSV));
  assert.equal(e.length, 5);
  assert.deepEqual(e[0], { date: '2026-10-19', start: '08:04', end: '11:23', employee: 'Serhii Sokolik', customer: 'Max Muster', text: 'Wände verputzt.' });
  assert.equal(e[3].text, 'Dachplatten aufgenommen.\n- Kaminbleche gereinigt');
  assert.throws(() => rowsToEntries([['a', 'b'], ['1', '2']]), /Kopfzeile/);
  // Ortszeit: Sommerzeit (UTC+2) und Winterzeit (UTC+1)
  assert.equal(new Date(berlinMs('2026-10-19', '08:04')).toISOString(), '2026-10-19T06:04:00.000Z');
  assert.equal(new Date(berlinMs('2026-11-04', '07:46')).toISOString(), '2026-11-04T06:46:00.000Z');
});

test('Clockodo: Vorschau schlägt Mitarbeiter und die einzige Baustelle vor, nur für den Chef', async () => {
  const { serhii, mykh, boss, site, call, wt } = await setup();
  assert.equal((await call('POST', '/api/import/clockodo/preview', { name: 'x.csv', data: b64(CSV) }, wt)).statusCode, 403);
  const r = (await call('POST', '/api/import/clockodo/preview', { name: 'x.csv', data: b64(CSV) })).json();
  assert.equal(r.entries.length, 5);
  assert.deepEqual(r.names, { 'Serhii Sokolik': serhii.id, 'Mykhailo Yatsyshyn': mykh.id, 'Volodymyr Ostash': boss.id });
  assert.deepEqual(r.customers, { 'Max Muster': site });
  const pdf = await call('POST', '/api/import/clockodo/preview', { name: 'a.pdf', data: b64('%PDF-1.7 ...') });
  assert.equal(pdf.statusCode, 400);
  assert.match(pdf.json().error, /CSV oder Excel/);
});

test('Clockodo: Übernehmen legt Balken und Notizen an, nichts doppelt, Spur-Aufzeichnungen bleiben', async () => {
  const { db, boss, serhii, mykh, site, call } = await setup();
  // Wladi hat am 22.10. schon selbst mit Spur aufgezeichnet: der Clockodo-Eintrag dort wird ausgelassen.
  const own = Number(db.prepare('INSERT INTO days (user_id, client_id, started_at, ended_at) VALUES (?, ?, ?, ?)').run(boss.id, 'spur-tag-22', berlinMs('2026-10-22', '08:00'), berlinMs('2026-10-22', '12:00')).lastInsertRowid);
  db.prepare("INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at) VALUES (?, 'spur-seg-22', ?, 'work', ?, ?)").run(own, site, berlinMs('2026-10-22', '08:00'), berlinMs('2026-10-22', '12:00'));
  const pre = (await call('POST', '/api/import/clockodo/preview', { name: 'x.csv', data: b64(CSV) })).json();
  const body = { entries: pre.entries, names: pre.names, customers: pre.customers };
  const r = (await call('POST', '/api/import/clockodo/apply', body)).json();
  assert.equal(r.made, 4);
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0].why, /Spur-Aufzeichnung/);
  const days = db.prepare("SELECT user_id, client_id, started_at, ended_at FROM days WHERE client_id LIKE 'clk-%' ORDER BY user_id, client_id").all();
  assert.equal(days.length, 3, 'Serhii 19.10., Mykhaylo 19.10., Wladi 21.10.');
  const w21 = days.find((d) => d.user_id === boss.id);
  assert.equal(w21.started_at, berlinMs('2026-10-21', '08:20'));
  assert.equal(w21.ended_at, berlinMs('2026-10-21', '13:25'));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM segments WHERE source = 'clockodo'").get().n, 4);
  const notes = db.prepare("SELECT user_id, date, site_id, text FROM notes WHERE client_id LIKE 'clk-note-%' ORDER BY user_id").all();
  assert.equal(notes.length, 2);
  assert.equal(notes.find((n) => n.user_id === serhii.id).text, 'Wände verputzt.');
  assert.equal(notes.find((n) => n.user_id === boss.id).text, 'Dachplatten aufgenommen.\n- Kaminbleche gereinigt');
  // Zweites Mal: nichts doppelt
  await call('POST', '/api/import/clockodo/apply', body);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM segments WHERE source = 'clockodo'").get().n, 4);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM days WHERE client_id LIKE 'clk-%'").get().n, 3);
  // Zuordnung wird gemerkt
  db.prepare("UPDATE users SET name = 'Mischa' WHERE id = ?").run(mykh.id);
  const again = (await call('POST', '/api/import/clockodo/preview', { name: 'x.csv', data: b64(CSV) })).json();
  assert.equal(again.names['Mykhailo Yatsyshyn'], mykh.id, 'gemerkte Zuordnung gilt auch nach Umbenennung');
  // Balken erscheinen in der Tagesliste des Chefs, mit Kennung für „nicht erfasst“
  const list = (await call('GET', `/api/days?user_id=${boss.id}&from=${berlinMs('2026-10-21', '00:00')}&to=${berlinMs('2026-10-22', '00:00')}`)).json();
  assert.equal(list[0].client_id, 'clk-day-2026-10-21');
  assert.equal(list[0].segments.length, 2);
  // Kundenbericht zählt die Zeiten
  const { buildCustomerReport } = await import('../src/report-routes.js');
  const rep = await buildCustomerReport(db, { customer_id: Number(db.prepare('SELECT customer_id FROM sites WHERE id = ?').get(site).customer_id), type: 'range', from: '2026-10-19', to: '2026-10-21', options: {} }, { dryRun: true });
  assert.equal(rep.model.totals.netto, 3.32 + 3.32 + 0.52 + 3.13);
});

test('Clockodo: Excel-Datei wird genauso gelesen', async () => {
  const { call } = await setup();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Zeiten');
  ws.addRow(['Datum', 'Start', 'Ende', 'Mitarbeiter', 'Kunde', 'Beschreibung']);
  ws.addRow([new Date(Date.UTC(2026, 9, 19)), '08:04', '11:23', 'Serhii Sokolik', 'Max Muster', 'Wände verputzt.']);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const r = (await call('POST', '/api/import/clockodo/preview', { name: 'export.xlsx', data: buf.toString('base64') })).json();
  assert.deepEqual(r.entries, [{ date: '2026-10-19', start: '08:04', end: '11:23', employee: 'Serhii Sokolik', customer: 'Max Muster', text: 'Wände verputzt.' }]);
});

test('Clockodo: letzte Übernahme zurücknehmen, nur was sie angelegt hat', async () => {
  const { db, call, wt } = await setup();
  const prev = (await call('POST', '/api/import/clockodo/preview', { name: 'x.csv', data: b64(CSV) })).json();
  const apply = () => call('POST', '/api/import/clockodo/apply', { entries: prev.entries, names: prev.names, customers: prev.customers });
  const count = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  assert.equal((await call('GET', '/api/import/clockodo/last')).json().last, null);
  assert.equal((await apply()).statusCode, 200);
  assert.equal(count('segments'), 5);
  await apply(); // nochmal dieselbe Datei: keine neue Übernahme
  assert.equal((await call('GET', '/api/import/clockodo/last')).json().last.count, 5);
  assert.equal((await call('POST', '/api/import/clockodo/undo', {}, wt)).statusCode, 403);
  // Ein eigener Balken an einem übernommenen Tag bleibt, der Tag auch.
  const day = db.prepare('SELECT * FROM days ORDER BY id LIMIT 1').get();
  db.prepare("INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at, source) VALUES (?, 'chef-x', NULL, 'break', ?, ?, 'manual')").run(day.id, day.started_at, day.started_at + 600000);
  assert.equal((await call('POST', '/api/import/clockodo/undo', {})).json().removed, 5);
  assert.equal(count('segments'), 1);
  assert.equal(count('notes'), 0);
  assert.equal(count('days'), 1);
  assert.equal((await call('POST', '/api/import/clockodo/undo', {})).statusCode, 404);
});

test('Clockodo gilt: eigene Balken beim Kunden weg, Fahrt gekürzt, anderer Kunde bleibt, Rückgängig holt alles zurück', async () => {
  const { db, boss, site, call } = await setup();
  const t = (hm) => berlinMs('2026-10-21', hm);
  const other = Number(db.prepare("INSERT INTO customers (name, address, hourly_rate) VALUES ('Vahl', 'x', 55)").run().lastInsertRowid);
  const otherSite = Number(db.prepare("INSERT INTO sites (customer_id, name, color) VALUES (?, 'Vahl', '#111111')").run(other).lastInsertRowid);
  const day = Number(db.prepare('INSERT INTO days (user_id, client_id, started_at, ended_at) VALUES (?, ?, ?, ?)').run(boss.id, 'spur-21', t('07:00'), t('18:00')).lastInsertRowid);
  const seg = (s, kind, a, z) => Number(db.prepare("INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at, source) VALUES (?, ?, ?, ?, ?, ?, 'auto')").run(day, `a-${a}-${kind}`, s, kind, t(a), t(z)).lastInsertRowid);
  seg(null, 'travel', '10:00', '10:30'); // ragt in die Clockodo-Zeit ab 10:17
  seg(site, 'work', '15:00', '16:00'); // beim Kunden, außerhalb der Clockodo-Zeit
  seg(otherSite, 'work', '12:00', '13:00'); // anderer Kunde, mitten in 10:17–13:25
  const own = () => db.prepare('SELECT site_id, kind, started_at, ended_at FROM segments WHERE day_id = ? AND deleted_at IS NULL ORDER BY started_at').all(day).map((r) => ({ ...r }));
  const before = own();
  const prev = (await call('POST', '/api/import/clockodo/preview', { name: 'x.csv', data: b64(CSV) })).json();
  const r = (await call('POST', '/api/import/clockodo/apply', { entries: prev.entries, names: prev.names, customers: prev.customers, override: true })).json();
  assert.equal(r.skipped.length, 0);
  assert.equal(r.cut, 2);
  assert.deepEqual(r.clipped.map((x) => [x.start, x.minutes, x.site]), [['10:17', 60, 'Vahl']]);
  assert.deepEqual(own().map((s) => [s.kind, s.started_at, s.ended_at]), [['travel', t('10:00'), t('10:17')], ['work', t('12:00'), t('13:00')]]);
  const clk = db.prepare("SELECT s.started_at, s.ended_at FROM segments s JOIN days d ON d.id = s.day_id WHERE d.user_id = ? AND d.client_id = 'clk-day-2026-10-21' ORDER BY s.started_at").all(boss.id).map((x) => [x.started_at, x.ended_at]);
  assert.deepEqual(clk, [[t('08:20'), t('08:51')], [t('10:17'), t('12:00')], [t('13:00'), t('13:25')]]);
  // nochmal übernehmen ändert nichts
  const n = db.prepare('SELECT COUNT(*) AS n FROM segments').get().n;
  await call('POST', '/api/import/clockodo/apply', { entries: prev.entries, names: prev.names, customers: prev.customers, override: true });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM segments').get().n, n);
  await call('POST', '/api/import/clockodo/undo', {});
  assert.deepEqual(own(), before);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM day_originals').get().n, 0);
});
