import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { buildApp } from '../src/app.js';
import { cleanErinnerung } from '../src/notizen.js';

async function setup() {
  const db = openDb(':memory:');
  const a = createUser(db, { name: 'Chef', role: 'admin' });
  const app = await buildApp({ db });
  const at = (await app.inject({ method: 'POST', url: '/api/login', payload: { code: a.code } })).json().token;
  const call = (m, u, t, p) => app.inject({ method: m, url: u, headers: { authorization: `Bearer ${t}` }, payload: p });
  const lotse = (await call('POST', '/api/lotse/keys', at, { label: 'Handy' })).json().key;
  return { call, lotse, at };
}

test('Erinnerungszeit: nur echtes Datum mit Uhrzeit', () => {
  assert.equal(cleanErinnerung('2026-12-26T07:00'), '2026-12-26T07:00');
  assert.equal(cleanErinnerung(' 2026-12-26T07:00 '), '2026-12-26T07:00');
  assert.equal(cleanErinnerung('2026-13-40T07:00'), null);
  assert.equal(cleanErinnerung('morgen um 7'), null);
  assert.equal(cleanErinnerung(''), null);
});

test('Notizen: speichern, lesen, erledigen', async () => {
  const { call, lotse, at } = await setup();
  assert.equal((await call('POST', '/api/lotse/notizen', lotse, { text: '  ' })).statusCode, 400);
  const a = await call('POST', '/api/lotse/notizen', lotse, { text: 'Fliesenkleber bei Vahl bestellen', erinnerung: '2026-12-26T07:00' });
  assert.equal(a.statusCode, 201);
  const b = await call('POST', '/api/lotse/notizen', lotse, { text: 'Silikon kaufen', erinnerung: 'Quatsch' });
  assert.equal(b.statusCode, 201);
  let list = (await call('GET', '/api/lotse/notizen', lotse)).json();
  assert.equal(list.length, 2);
  assert.equal(list[0].text, 'Fliesenkleber bei Vahl bestellen', 'mit Erinnerung zuerst');
  assert.equal(list[1].erinnerung, null, 'ungültige Zeit wird weggelassen');
  assert.equal((await call('POST', `/api/lotse/notizen/${a.json().id}/erledigt`, lotse)).statusCode, 200);
  assert.equal((await call('POST', `/api/lotse/notizen/${a.json().id}/erledigt`, lotse)).statusCode, 404);
  list = (await call('GET', '/api/lotse/notizen', lotse)).json();
  assert.equal(list.length, 1);
  assert.equal((await call('GET', '/api/lotse/notizen', at)).statusCode, 401, 'ohne Lotse-Schlüssel kein Zugriff');
});

test('Lotse schlägt eine Notiz vor, speichert aber nichts selbst', async () => {
  const calls = [];
  const fetchImpl = async (url, opt) => {
    calls.push(JSON.parse(opt.body));
    if (calls.length === 1) {
      return { ok: true, status: 200, json: async () => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'notiz_vorbereiten', input: { text: 'Kleber bestellen', erinnerung: '2026-12-26T07:00' } }], usage: {} }) };
    }
    return { ok: true, status: 200, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Notiz: Kleber bestellen, morgen um 7. Gut so?' }], usage: {} }) };
  };
  const db = openDb(':memory:');
  const a = createUser(db, { name: 'Chef', role: 'admin' });
  const app = await buildApp({ db, fetchImpl });
  const at = (await app.inject({ method: 'POST', url: '/api/login', payload: { code: a.code } })).json().token;
  const call = (m, u, t, p) => app.inject({ method: m, url: u, headers: { authorization: `Bearer ${t}` }, payload: p });
  const lotse = (await call('POST', '/api/lotse/keys', at, { label: 'Handy' })).json().key;
  await call('PUT', '/api/lotse/anthropic-key', at, { key: 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789' });
  const r = await call('POST', '/api/lotse/chat', lotse, { messages: [{ role: 'user', content: 'Merk dir morgen um 7: Kleber bestellen' }] });
  assert.equal(r.statusCode, 200);
  const j = r.json();
  assert.deepEqual(j.actions, [{ type: 'notiz', kontakt: '2026-12-26T07:00', text: 'Kleber bestellen' }]);
  assert.equal((await call('GET', '/api/lotse/notizen', lotse)).json().length, 0, 'ohne Gut ist nichts gespeichert');
});
