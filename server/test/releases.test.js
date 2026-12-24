import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { buildApp } from '../src/app.js';

const T = (d, hm) => {
  const [h, m] = hm.split(':').map(Number);
  const [y, mo, da] = d.split('-').map(Number);
  return Date.UTC(y, mo - 1, da, h - 1, m); // Winterzeit (UTC+1)
};

async function setup() {
  const db = openDb(':memory:');
  const boss = createUser(db, { name: 'Wladi', language: 'de', role: 'admin' });
  const worker = createUser(db, { name: 'Mykhaylo', language: 'de' });
  const app = await buildApp({ db });
  const login = async (code) => (await app.inject({ method: 'POST', url: '/api/login', payload: { code } })).json().token;
  const bossToken = await login(boss.code);
  const call = (method, url, payload, token = bossToken) => app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
  const cust = Number(db.prepare("INSERT INTO customers (name, address, hourly_rate) VALUES ('Stefan Schmortte', 'Rauhenbergweg 8, 82340 Feldafing', 55)").run().lastInsertRowid);
  const site = Number(db.prepare("INSERT INTO sites (customer_id, name, color) VALUES (?, 'Rauhenbergweg 8', '#ff0000')").run(cust).lastInsertRowid);
  const work = (date, n) => {
    const day = db.prepare('INSERT INTO days (user_id, client_id, started_at, ended_at) VALUES (?, ?, ?, ?)').run(worker.id, `d-${n}`, T(date, '07:00'), T(date, '16:00'));
    db.prepare("INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at) VALUES (?, ?, ?, 'work', ?, ?)").run(Number(day.lastInsertRowid), `s-${n}`, site, T(date, '07:00'), T(date, '12:00'));
  };
  work('2026-11-20', 1);
  work('2026-11-23', 2);
  return { db, app, call, cust, work };
}

test('Freigeben: Zettel wird fest gespeichert, Zeitraum gilt als abgerechnet, Doppelfreigabe verboten', async () => {
  const { db, call, cust } = await setup();
  const payload = { customer_id: cust, type: 'range', from: '2026-11-20', to: '2026-11-23', options: {} };
  const r = await call('POST', '/api/reports/release', payload);
  assert.equal(r.statusCode, 201);
  assert.match(r.json().sn, /^SN-\d{4}-0001$/);
  assert.equal(db.prepare('SELECT upto FROM billing_marks WHERE customer_id = ?').get(cust).upto, '2026-11-23');
  // gleicher Zeitraum nochmal: Fehler, nichts doppelt
  assert.equal((await call('POST', '/api/reports/release', payload)).statusCode, 409);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM report_releases').get().n, 1);
  // Liste und PDF
  const list = (await call('GET', '/api/releases')).json();
  assert.equal(list.length, 1); assert.equal(list[0].status, 'freigegeben'); assert.equal(list[0].customer_name, 'Stefan Schmortte');
  const pdf = await call('GET', `/api/releases/${r.json().id}/pdf`);
  assert.equal(pdf.rawPayload.subarray(0, 5).toString(), '%PDF-');
});

test('Zurückziehen nimmt auch die Abrechnungs-Markierung weg; nach Entwurf nicht mehr möglich', async () => {
  const { db, call, cust } = await setup();
  const a = (await call('POST', '/api/reports/release', { customer_id: cust, type: 'range', from: '2026-11-20', to: '2026-11-23', options: {} })).json();
  assert.equal((await call('DELETE', `/api/releases/${a.id}`)).statusCode, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM billing_marks').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM report_releases').get().n, 0);
  const b = (await call('POST', '/api/reports/release', { customer_id: cust, type: 'range', from: '2026-11-20', to: '2026-11-23', options: {} })).json();
  assert.equal(b.sn.endsWith('0001'), true); // Nummer wird wieder frei
  await call('PATCH', `/api/releases/${b.id}`, { status: 'entwurf' });
  assert.equal((await call('DELETE', `/api/releases/${b.id}`)).statusCode, 409);
});

test('Rechnungsnummer eintragen: Status abgerechnet, PDF neu, Markierung bekommt die Nummer', async () => {
  const { db, call, cust } = await setup();
  const a = (await call('POST', '/api/reports/release', { customer_id: cust, type: 'range', from: '2026-11-20', to: '2026-11-23', options: {} })).json();
  assert.equal((await call('PATCH', `/api/releases/${a.id}`, { invoice_no: '  ' })).statusCode, 400);
  const before = db.prepare('SELECT length(pdf) AS n FROM report_releases WHERE id = ?').get(a.id).n;
  assert.equal((await call('PATCH', `/api/releases/${a.id}`, { invoice_no: 'RE-2026-101' })).statusCode, 200);
  const row = db.prepare('SELECT status, invoice_no, length(pdf) AS n FROM report_releases WHERE id = ?').get(a.id);
  assert.equal(row.status, 'abgerechnet'); assert.equal(row.invoice_no, 'RE-2026-101'); assert.notEqual(row.n, before);
  assert.equal(db.prepare('SELECT invoice_no FROM billing_marks WHERE customer_id = ?').get(cust).invoice_no, 'RE-2026-101');
  const pdf = await call('GET', `/api/releases/${a.id}/pdf`);
  assert.match(decodeURIComponent(pdf.headers['content-disposition']), /Stundennachweis zu Rechnung RE-2026-101/);
});

test('Agent: sieht nur freigegebene Zettel mit Positionen; melden nur mit dem Recht „Entwurf“', async () => {
  const { app, call, cust } = await setup();
  const readKey = (await call('POST', '/api/agent-keys', { label: 'lesen' })).json();
  const markKey = (await call('POST', '/api/agent-keys', { label: 'melden', can_mark: true })).json();
  assert.equal(readKey.can_mark, false); assert.equal(markKey.can_mark, true);
  const a = (await call('POST', '/api/reports/release', { customer_id: cust, type: 'range', from: '2026-11-20', to: '2026-11-23', options: {} })).json();
  const ag = (key, method, url, payload) => app.inject({ method, url, payload, headers: { authorization: `Bearer ${key}` } });

  assert.equal((await app.inject({ method: 'GET', url: '/api/agent/releases' })).statusCode, 401);
  const list = (await ag(readKey.key, 'GET', '/api/agent/releases')).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].sn, a.sn);
  assert.equal(list[0].customer.name, 'Stefan Schmortte');
  assert.equal(list[0].positions[0].art, 'Arbeitszeit');
  assert.equal(list[0].positions[0].menge, 10); // 2 Tage à 5 Stunden
  assert.equal(list[0].positions[0].summe, 550);
  assert.equal(list[0].total_net_amount, 550);
  assert.equal((await ag(readKey.key, 'GET', `/api/agent/releases/${a.id}/pdf`)).rawPayload.subarray(0, 5).toString(), '%PDF-');

  // Nur lesen: Melden verboten
  assert.equal((await ag(readKey.key, 'POST', `/api/agent/releases/${a.id}/draft`, { lexoffice_id: 'x' })).statusCode, 403);
  assert.equal((await ag(markKey.key, 'POST', `/api/agent/releases/${a.id}/draft`, { lexoffice_id: 'abc-123' })).statusCode, 200);
  // danach taucht er in der Standardliste nicht mehr auf (Doppelte Rechnung ausgeschlossen)
  assert.equal((await ag(readKey.key, 'GET', '/api/agent/releases')).json().length, 0);
  assert.equal((await ag(readKey.key, 'GET', '/api/agent/releases?status=entwurf')).json()[0].lexoffice_id, 'abc-123');
  // zweites Melden: Fehler
  assert.equal((await ag(markKey.key, 'POST', `/api/agent/releases/${a.id}/draft`, {})).statusCode, 409);
});

test('Anfahrt pro Tag: Tage ohne Haken zählen nicht; Tage-Liste für die Haken', async () => {
  const { db, call, cust } = await setup();
  db.prepare("INSERT OR REPLACE INTO secrets (name, value) VALUES ('google_maps_key', ?)").run('K'.repeat(39));
  const payload = { customer_id: cust, type: 'range', from: '2026-11-20', to: '2026-11-23', options: { travel: true } };
  const days = (await call('POST', '/api/reports/days', payload)).json();
  assert.equal(days.length, 2);
  assert.equal(days[0].date, '2026-11-20'); assert.deepEqual(days[0].persons, ['Mykhaylo']); assert.equal(days[0].hours, 5);
  const real = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ routes: [{ distanceMeters: 3600, duration: '540s' }] }) });
    const rel = async (skip) => (await call('POST', '/api/reports/release', { ...payload, options: { travel: true, travel_skip: skip } })).json();
    const a = await rel(['2026-11-23']);
    const model = JSON.parse(db.prepare('SELECT model FROM report_releases WHERE id = ?').get(a.id).model);
    assert.equal(model.travel.days.length, 1);
    assert.equal(model.travel.days[0].label.endsWith('20.11.2026'), true);
    assert.equal(model.travel.totals.km, 7.2);
    // Zettel zurückziehen, dann ohne Auslassung: beide Tage
    await call('DELETE', `/api/releases/${a.id}`);
    const b = await rel([]);
    assert.equal(JSON.parse(db.prepare('SELECT model FROM report_releases WHERE id = ?').get(b.id).model).travel.days.length, 2);
    // Positionen für den Agenten spiegeln das wider (zwei Tage Anfahrt: 2 × 18 Minuten)
    const key = (await call('POST', '/api/agent-keys', { label: 'x' })).json().key;
    const list = (await call('GET', '/api/agent/releases', undefined, key)).json();
    assert.equal(list[0].positions.find((p) => p.art === 'Kilometer').menge, 14.4);
  } finally { globalThis.fetch = real; }
});

test('Agent mit Recht „melden“: Rechnungsnummer macht den Zettel „abgerechnet“; Nummer nur einmal; Format der Liste bleibt', async () => {
  const { app, call, cust, work } = await setup();
  work('2026-11-25', 3);
  const readKey = (await call('POST', '/api/agent-keys', { label: 'lesen' })).json();
  const markKey = (await call('POST', '/api/agent-keys', { label: 'melden', can_mark: true })).json();
  const a = (await call('POST', '/api/reports/release', { customer_id: cust, type: 'range', from: '2026-11-20', to: '2026-11-23', options: {} })).json();
  const b = (await call('POST', '/api/reports/release', { customer_id: cust, type: 'range', from: '2026-11-24', to: '2026-11-30', options: {} })).json();
  const ag = (key, method, url, payload) => app.inject({ method, url, payload, headers: { authorization: `Bearer ${key}` } });
  const before = (await ag(readKey.key, 'GET', '/api/agent/releases')).json()[0];
  assert.deepEqual(Object.keys(before).sort(), ['created_at', 'customer', 'days', 'from', 'hinweis', 'id', 'invoice_no', 'lexoffice_id', 'positions', 'rate', 'sn', 'status', 'status_text', 'to', 'total_net_amount', 'travel'].sort());
  // ohne Recht: 403, auch mit Nummer
  assert.equal((await ag(readKey.key, 'POST', `/api/agent/releases/${a.id}/draft`, { lexoffice_id: 'x', invoice_no: 'RE26055' })).statusCode, 403);
  // ungültig
  assert.equal((await ag(markKey.key, 'POST', `/api/agent/releases/${a.id}/draft`, { invoice_no: '<b>' })).statusCode, 400);
  // gültig
  const ok = await ag(markKey.key, 'POST', `/api/agent/releases/${a.id}/draft`, { lexoffice_id: 'lx-1', invoice_no: 'RE26055' });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().status, 'abgerechnet');
  assert.equal((await ag(readKey.key, 'GET', '/api/agent/releases')).json().length, 1); // nur noch der zweite
  assert.equal((await ag(readKey.key, 'GET', '/api/agent/releases?status=abgerechnet')).json()[0].lexoffice_id, 'lx-1');
  // gleiche Nummer für einen anderen Zettel: 409
  assert.equal((await ag(markKey.key, 'POST', `/api/agent/releases/${b.id}/draft`, { invoice_no: 're26055' })).statusCode, 409);
  // schon abgerechnet: nicht nochmal
  assert.equal((await ag(markKey.key, 'POST', `/api/agent/releases/${a.id}/draft`, { invoice_no: 'RE26099' })).statusCode, 409);
  // PDF trägt die Nummer, Archiv zeigt sie
  const row = (await call('GET', '/api/releases')).json().find((r) => r.id === a.id);
  assert.equal(row.invoice_no, 'RE26055'); assert.equal(row.status, 'abgerechnet');
  // von Hand für den zweiten Zettel
  assert.equal((await call('PATCH', `/api/releases/${b.id}`, { invoice_no: 'RE26056' })).statusCode, 200);
});

test('Rechnungsnummer nachträglich ändern: neue Nummer in Zettel, PDF und Markierung, alte Nummer wird gemerkt', async () => {
  const { db, call, cust } = await setup();
  const a = (await call('POST', '/api/reports/release', { customer_id: cust, type: 'range', from: '2026-11-20', to: '2026-11-23', options: {} })).json();
  await call('PATCH', `/api/releases/${a.id}`, { invoice_no: 'RE26055' });
  assert.equal((await call('PATCH', `/api/releases/${a.id}`, { invoice_no: 'RE26066' })).statusCode, 200);
  const row = db.prepare('SELECT status, invoice_no, prev_invoice_nos FROM report_releases WHERE id = ?').get(a.id);
  assert.equal(row.status, 'abgerechnet'); assert.equal(row.invoice_no, 'RE26066'); assert.equal(row.prev_invoice_nos, 'RE26055');
  assert.equal(db.prepare('SELECT invoice_no FROM billing_marks WHERE customer_id = ?').get(cust).invoice_no, 'RE26066');
  const list = (await call('GET', '/api/releases')).json();
  assert.equal(list[0].prev_invoice_nos, 'RE26055');
  const pdf = await call('GET', `/api/releases/${a.id}/pdf`);
  assert.match(decodeURIComponent(pdf.headers['content-disposition']), /Rechnung RE26066/);
});
