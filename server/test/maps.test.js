import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { buildApp } from '../src/app.js';

test('Google-Schlüssel: nur Chef, speichern, testen, entfernen', async () => {
  const db = openDb(':memory:');
  const a = createUser(db, { name: 'Chef', role: 'admin' });
  const w = createUser(db, { name: 'Mitarbeiter' });
  const app = await buildApp({ db });
  const tok = async (c) => (await app.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const [at, wt] = [await tok(a.code), await tok(w.code)];
  const call = (m, u, t, p) => app.inject({ method: m, url: u, headers: { authorization: `Bearer ${t}` }, payload: p });
  assert.equal((await call('GET', '/api/maps/key', wt)).statusCode, 403);
  assert.equal((await call('PUT', '/api/maps/key', wt, { key: 'A'.repeat(39) })).statusCode, 403);
  assert.equal((await call('GET', '/api/maps/key', at)).json().set, false);
  assert.equal((await call('POST', '/api/maps/test', at, {})).statusCode, 400, 'ohne Schlüssel');
  assert.equal((await call('PUT', '/api/maps/key', at, { key: 'zu kurz!' })).statusCode, 400);
  const key = 'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ123456';
  const r = await call('PUT', '/api/maps/key', at, { key });
  assert.equal(r.json().hint, '…3456');
  assert.ok(!JSON.stringify((await call('GET', '/api/maps/key', at)).json()).includes(key), 'Schlüssel wird nie ausgegeben');
  const real = globalThis.fetch;
  try {
    let seen;
    globalThis.fetch = async (url, o) => { seen = o; return { ok: true, status: 200, json: async () => ({ routes: [{ distanceMeters: 1234, duration: '300s' }] }) }; };
    const t = (await call('POST', '/api/maps/test', at, {})).json();
    assert.equal(t.km, 1.2); assert.equal(t.minutes, 5);
    assert.equal(seen.headers['X-Goog-Api-Key'], key);
    globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({ error: { message: 'Routes API has not been used in project' } }) });
    const e = await call('POST', '/api/maps/test', at, {});
    assert.equal(e.statusCode, 400); assert.match(e.json().error, /noch nicht eingeschaltet/);
  } finally { globalThis.fetch = real; }
  await call('DELETE', '/api/maps/key', at);
  assert.equal((await call('GET', '/api/maps/key', at)).json().set, false);
});
