import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { buildApp } from '../src/app.js';

test('Kilometerzettel: Rundfahrt pro Tag, Parkgebühren, nur Privatauto, PDF', async () => {
  const db = openDb(':memory:');
  const a = createUser(db, { name: 'Chef', role: 'admin' });
  const w = createUser(db, { name: 'Misha', uses_private_car: 1 });
  const s2 = createUser(db, { name: 'Serhii' });
  const app = await buildApp({ db });
  const tok = async (c) => (await app.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const at = await tok(a.code);
  const call = (m, u, p) => app.inject({ method: m, url: u, headers: { authorization: `Bearer ${at}` }, payload: p });
  const siteA = Number(db.prepare("INSERT INTO sites (name, address, color, kind) VALUES ('Lilienstr', 'Lilienstraße 1, 82343 Pöcking', '#E91E63', 'baustelle')").run().lastInsertRowid);
  const siteB = Number(db.prepare("INSERT INTO sites (name, address, color, kind) VALUES ('Rosenweg', 'Rosenweg 2, 82319 Starnberg', '#2196F3', 'baustelle')").run().lastInsertRowid);
  const t0 = Date.UTC(2026, 10, 9, 6, 0);
  const sheet = (date, lines) => db.prepare('INSERT INTO sheets (user_id, date, submitted_at, data) VALUES (?, ?, 1, ?)').run(w.id, date, JSON.stringify({ start: t0, end: t0 + 8 * 3600000, pause_min: 30, lines }));
  const work = (id, from, to) => ({ kind: 'work', site_id: id, from: t0 + from * 3600000, to: t0 + to * 3600000 });
  sheet('2026-11-09', [work(siteA, 0, 4), work(siteB, 4, 8)]);
  sheet('2026-11-10', [work(siteA, 0, 8)]);

  // ohne Startadresse, ohne Privatauto
  assert.match((await call('GET', `/api/km-sheets/data?user_id=${w.id}&month=2026-11`)).json().error, /Startadresse/);
  assert.match((await call('GET', `/api/km-sheets/data?user_id=${s2.id}&month=2026-11`)).json().error, /Privatauto/);
  assert.equal((await call('PATCH', `/api/users/${w.id}`, { start_address: 'Isartalstraße 20, 82335 Berg' })).json().start_address, 'Isartalstraße 20, 82335 Berg');

  db.prepare("INSERT OR REPLACE INTO secrets (name, value) VALUES ('google_maps_key', ?)").run('K'.repeat(39));
  const real = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => { calls++; return { ok: true, status: 200, json: async () => ({ routes: [{ distanceMeters: 5000, duration: '600s' }] }) }; };
    const m = (await call('GET', `/api/km-sheets/data?user_id=${w.id}&month=2026-11&park=${encodeURIComponent(JSON.stringify([{ date: '2026-11-09', text: 'Parkhaus', amount: 3.5 }]))}`)).json();
    // Tag 1: Berg→A→B→Berg = 3 Strecken = 15 km. Tag 2: Berg→A→Berg = 10 km.
    assert.equal(m.rows.length, 2);
    assert.equal(m.rows[0].km, 15); assert.equal(m.rows[0].place, 'Lilienstr'); assert.equal(m.rows[0].place2, 'Rosenweg');
    assert.equal(m.rows[1].km, 10);
    assert.equal(m.total_km, 25); assert.equal(m.km_amount, 7.5); assert.equal(m.park_amount, 3.5); assert.equal(m.total, 11);
    // gemerkt: Berg→A und A→Berg kommen am zweiten Tag aus dem Speicher
    assert.equal(calls, 4);
    const pdf = await call('GET', `/api/km-sheets/preview?user_id=${w.id}&month=2026-11`);
    assert.equal(pdf.statusCode, 200);
    assert.equal(pdf.headers['content-type'], 'application/pdf');
    assert.equal(pdf.rawPayload.subarray(0, 4).toString(), '%PDF');
  } finally { globalThis.fetch = real; }
});
