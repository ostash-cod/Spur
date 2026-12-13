import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { buildApp } from '../src/app.js';

const H = 3600000;
const t0 = Date.UTC(2026, 10, 9, 6, 0); // Montag 09.11.2026 07:00

async function setup(fetchImpl) {
  const db = openDb(':memory:');
  const a = createUser(db, { name: 'Chef', role: 'admin' });
  const w = createUser(db, { name: 'Misha' });
  const w2 = createUser(db, { name: 'Sergei' });
  const app = await buildApp({ db, fetchImpl });
  const tok = async (c) => (await app.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const [at, wt] = [await tok(a.code), await tok(w.code)];
  const call = (m, u, t, p) => app.inject({ method: m, url: u, headers: t ? { authorization: `Bearer ${t}` } : {}, payload: p });
  const site = Number(db.prepare("INSERT INTO sites (name, address, color, kind) VALUES ('Angerer', 'Seeweg 1, Starnberg', '#E91E63', 'baustelle')").run().lastInsertRowid);
  const lager = db.prepare("SELECT id FROM sites WHERE system = 'lager'").get().id;
  const day = (uid, segs, start, end) => {
    const id = Number(db.prepare('INSERT INTO days (user_id, client_id, started_at, ended_at) VALUES (?, ?, ?, ?)').run(uid, `c-${Math.random()}`, start, end).lastInsertRowid);
    for (const [s, from, to] of segs) db.prepare("INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at, source) VALUES (?, ?, ?, 'work', ?, ?, 'manual')").run(id, `s-${Math.random()}`, s, from, to);
    return id;
  };
  return { db, app, a, w, w2, at, wt, call, site, lager, day };
}

test('Frei/Urlaub/Krank: nur der Chef, setzen und entfernen', async () => {
  const { w, at, wt, call } = await setup();
  const url = `/api/day-marks?user_id=${w.id}&from=2026-11-09&to=2026-11-15`;
  assert.equal((await call('PUT', '/api/day-marks', wt, { user_id: w.id, date: '2026-11-09', kind: 'frei' })).statusCode, 403);
  assert.equal((await call('PUT', '/api/day-marks', at, { user_id: w.id, date: '2026-11-09', kind: 'party' })).statusCode, 400);
  assert.equal((await call('PUT', '/api/day-marks', at, { user_id: w.id, date: '2026-11-09', kind: 'urlaub' })).statusCode, 200);
  assert.deepEqual((await call('GET', url, at)).json().map((m) => m.kind), ['urlaub']);
  await call('PUT', '/api/day-marks', at, { user_id: w.id, date: '2026-11-09', kind: null });
  assert.equal((await call('GET', url, at)).json().length, 0);
});

test('Fahrt am Ende löschen: Tag und Zettel enden am letzten Balken, Original kommt zurück', async () => {
  const { db, w, at, call, site, day } = await setup();
  const id = day(w.id, [[site, t0 + H, t0 + 10 * H]], t0, t0 + 24 * H);
  db.prepare('INSERT INTO sheets (user_id, date, submitted_at, data) VALUES (?, ?, ?, ?)').run(w.id, '2026-11-09', t0, JSON.stringify({ start: t0, end: t0 + 24 * H, pause_min: 45, lines: [
    { kind: 'travel', site_id: null, from: t0, to: t0 + H, km: 5, vehicle: 'privat' },
    { kind: 'work', site_id: site, from: t0 + H, to: t0 + 10 * H, km: null, vehicle: null },
    { kind: 'travel', site_id: null, from: t0 + 10 * H, to: t0 + 24 * H, km: 7, vehicle: 'privat' }] }));
  assert.equal((await call('POST', `/api/days/${id}/cut`, at, { edge: 'end' })).statusCode, 200);
  assert.equal(db.prepare('SELECT ended_at FROM days WHERE id = ?').get(id).ended_at, t0 + 10 * H);
  let sheet = JSON.parse(db.prepare('SELECT data FROM sheets').get().data);
  assert.equal(sheet.end, t0 + 10 * H);
  assert.equal(sheet.lines.length, 2);
  assert.equal((await call('POST', `/api/days/${id}/cut`, at, { edge: 'end' })).statusCode, 400, 'keine Fahrt mehr');
  assert.equal((await call('POST', `/api/days/${id}/restore-original`, at)).statusCode, 200);
  sheet = JSON.parse(db.prepare('SELECT data FROM sheets').get().data);
  assert.equal(sheet.end, t0 + 24 * H);
  assert.equal(db.prepare('SELECT ended_at FROM days WHERE id = ?').get(id).ended_at, t0 + 24 * H);
  // Anfahrt: 07:00 bleibt Beginn, wenn der erste Balken bis 07:30 anfängt, sonst zählt der erste Balken.
  assert.equal((await call('POST', `/api/days/${id}/cut`, at, { edge: 'start' })).statusCode, 200);
  assert.equal(JSON.parse(db.prepare('SELECT data FROM sheets').get().data).start, t0 + H);
});

test('Abgegebener Tag endet bei der Abfahrt vom Lager nach Hause', async () => {
  const { db, wt, call, site, lager } = await setup();
  const send = (lines) => call('POST', '/api/sheets', wt, { date: '2026-11-09', start: t0, end: t0 + 10 * H, pause_min: 45, lines });
  const work = (s, a, b) => ({ kind: 'work', site_id: s, from: t0 + a * H, to: t0 + b * H });
  const home = { kind: 'travel', from: t0 + 9 * H, to: t0 + 10 * H, km: 12, vehicle: 'privat' };
  const stored = () => JSON.parse(db.prepare('SELECT data FROM sheets').get().data);
  assert.equal((await send([work(site, 0, 8), work(lager, 8, 9), home])).statusCode, 200);
  assert.equal(stored().end, t0 + 9 * H);
  assert.equal(stored().lines.length, 3, 'Kilometer bleiben');
  await send([work(site, 0, 9), home]);
  assert.equal(stored().end, t0 + 10 * H, 'Heimfahrt von der Baustelle bleibt wie abgegeben');
});

test('Heimfahrt-Vorschlag: bis zu Hause, höchstens so lange wie zur Firma', async () => {
  let homeFar = false;
  const fetchImpl = async (_url, opt) => {
    const to = JSON.parse(opt.body).destination.address;
    const near = to.startsWith('Heimweg');
    const [m, s] = near ? (homeFar ? [40000, 2700] : [8000, 900]) : [20000, 1500];
    return { ok: true, json: async () => ({ routes: [{ distanceMeters: m, duration: `${s}s` }] }) };
  };
  const { db, w, w2, at, call, site, day } = await setup(fetchImpl);
  day(w.id, [[site, t0, t0 + 8 * H]], t0, t0 + 9 * H);
  const url = `/api/homeway?user_id=${w.id}&date=2026-11-09`;
  assert.match((await call('GET', url, at)).json().reason, /Startadresse/);
  db.prepare("UPDATE users SET start_address = 'Heimweg 1, Berg' WHERE id = ?").run(w.id);
  db.prepare("INSERT INTO secrets (name, value) VALUES ('google_maps_key', 'x')").run();
  let r = (await call('GET', url, at)).json();
  assert.equal(r.to_home, true);
  assert.equal(r.end, t0 + 8 * H + 15 * 60000);
  homeFar = true;
  db.prepare('DELETE FROM route_cache').run();
  r = (await call('GET', url, at)).json();
  assert.equal(r.to_home, false);
  assert.equal(r.end, t0 + 8 * H + 25 * 60000);
  // Beifahrer: das Ende des Kollegen von derselben Baustelle wird angeboten.
  day(w2.id, [[site, t0, t0 + 8 * H]], t0, t0 + 9 * H);
  db.prepare('INSERT INTO sheets (user_id, date, submitted_at, data) VALUES (?, ?, ?, ?)').run(w2.id, '2026-11-09', t0, JSON.stringify({ start: t0, end: t0 + 9 * H, pause_min: 0, lines: [] }));
  assert.deepEqual((await call('GET', url, at)).json().others.map((o) => o.name), ['Sergei']);
});

test('Foto-Link: nur ausgewählte Fotos, ohne Anmeldung, sperrbar, läuft ab', async () => {
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200, 1)]);
  const env = await setup();
  const appRef = env.app;
  const wt2 = env.wt;
  const s1 = env.site;
  const s2 = Number(env.db.prepare("INSERT INTO sites (name, color, kind) VALUES ('Andere', '#111111', 'baustelle')").run().lastInsertRowid);
  const put = async (n, siteId) => (await appRef.inject({ method: 'POST', url: '/api/photos', headers: { authorization: `Bearer ${wt2}`, 'content-type': 'image/jpeg', 'x-client-id': `photo-000${n}`, 'x-taken-at': String(t0 + n * 60000), 'x-site-id': String(siteId) }, payload: jpg })).json().id;
  const a = await put(1, s1), b = await put(2, s1), c = await put(3, s2);
  const list = (await env.call('GET', `/api/shares/photos?site_id=${s1}&from=2026-11-09&to=2026-11-09`, env.at)).json();
  assert.deepEqual(list.map((p) => p.id), [a, b]);
  assert.equal((await env.call('POST', '/api/shares', wt2, { site_id: s1, photo_ids: [a] })).statusCode, 403);
  assert.equal((await env.call('POST', '/api/shares', env.at, { site_id: s1, photo_ids: [c] })).statusCode, 400);
  const made = (await env.call('POST', '/api/shares', env.at, { site_id: s1, photo_ids: [a] })).json();
  const page = await env.call('GET', `/f/${made.token}`);
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /Angerer/);
  assert.doesNotMatch(page.body, /Misha/);
  assert.equal((await env.call('GET', `/f/${made.token}/${a}`)).statusCode, 200);
  assert.equal((await env.call('GET', `/f/${made.token}/${b}`)).statusCode, 404, 'nicht ausgewählt');
  assert.equal((await env.call('GET', '/f/falsch')).statusCode, 404);
  env.db.prepare('UPDATE photo_shares SET expires_at = 1').run();
  assert.equal((await env.call('GET', `/f/${made.token}`)).statusCode, 404);
  assert.equal((await env.call('GET', `/f/${made.token}/${a}`)).statusCode, 404);
});

test('Bericht: Anfahrt pro Person, ohne Haken steht der Tag mit 0 da', async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ routes: [{ distanceMeters: 10000, duration: '1800s' }] }) });
  const { db, w, w2, day, site } = await setup(fetchImpl);
  const { buildCustomerReport } = await import('../src/report-routes.js');
  const cust = Number(db.prepare("INSERT INTO customers (name, hourly_rate) VALUES ('Huber', 60)").run().lastInsertRowid);
  db.prepare('UPDATE sites SET customer_id = ? WHERE id = ?').run(cust, site);
  db.exec('CREATE TABLE IF NOT EXISTS secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.prepare("INSERT INTO secrets (name, value) VALUES ('google_maps_key', 'x')").run();
  day(w.id, [[site, t0, t0 + 8 * H]], t0, t0 + 8 * H);
  day(w2.id, [[site, t0, t0 + 8 * H]], t0, t0 + 8 * H);
  const realFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    const run = async (skip) => (await buildCustomerReport(db, { customer_id: cust, type: 'range', from: '2026-11-09', to: '2026-11-09', options: { travel: true, travel_skip_persons: skip } })).model.travel;
    let t = await run([]);
    assert.deepEqual([t.days[0].persons, t.days[0].timeAmount, t.days[0].km], [2, 120, 20]);
    t = await run(['2026-11-09|Misha']);
    assert.deepEqual([t.days[0].persons, t.days[0].timeAmount, t.days[0].km], [1, 60, 20]);
    t = await run(['2026-11-09|Misha', '2026-11-09|Sergei']);
    assert.deepEqual([t.days.length, t.days[0].persons, t.totals.timeAmount, t.totals.km, t.totals.kmAmount], [1, 0, 0, 0, 0]);
  } finally { globalThis.fetch = realFetch; }
});
