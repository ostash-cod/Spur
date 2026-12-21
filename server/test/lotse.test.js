import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { buildApp } from '../src/app.js';

const KEY = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

async function setup(fetchImpl) {
  const db = openDb(':memory:');
  const a = createUser(db, { name: 'Chef', role: 'admin' });
  const w = createUser(db, { name: 'Mitarbeiter' });
  const app = await buildApp({ db, fetchImpl });
  const tok = async (c) => (await app.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const [at, wt] = [await tok(a.code), await tok(w.code)];
  const call = (m, u, t, p) => app.inject({ method: m, url: u, headers: { authorization: `Bearer ${t}` }, payload: p });
  return { db, app, at, wt, call };
}

test('Lotse-Schlüssel und Anthropic-Schlüssel: nur Chef, Schlüssel wird nie ausgegeben', async () => {
  const { call, at, wt } = await setup();
  assert.equal((await call('POST', '/api/lotse/keys', wt, { label: 'x' })).statusCode, 403);
  assert.equal((await call('PUT', '/api/lotse/anthropic-key', wt, { key: KEY })).statusCode, 403);
  assert.equal((await call('PUT', '/api/lotse/anthropic-key', at, { key: 'kein-schluessel' })).statusCode, 400);
  const put = await call('PUT', '/api/lotse/anthropic-key', at, { key: KEY });
  assert.equal(put.json().hint, '…6789');
  assert.ok(!JSON.stringify((await call('GET', '/api/lotse/anthropic-key', at)).json()).includes(KEY));
  const k = (await call('POST', '/api/lotse/keys', at, { label: 'Handy' })).json();
  assert.match(k.key, /^spur_lt_[0-9a-f]{64}$/);
  const list = (await call('GET', '/api/lotse/keys', at)).json();
  assert.ok(!JSON.stringify(list).includes(k.key));
  assert.equal((await call('DELETE', `/api/lotse/keys/${k.id}`, at)).statusCode, 200);
  assert.equal((await call('GET', '/api/lotse/ping', k.key)).statusCode, 401, 'gesperrter Schlüssel');
});

test('Lotse-Chat: ohne Schlüssel kein Zugang, normale Anmeldung reicht nicht', async () => {
  const { call, at, app } = await setup();
  assert.equal((await app.inject({ method: 'POST', url: '/api/lotse/chat', payload: { messages: [] } })).statusCode, 401);
  assert.equal((await call('POST', '/api/lotse/chat', at, { messages: [{ role: 'user', content: 'Hallo' }] })).statusCode, 401, 'Chef-Login ist kein Lotse-Schlüssel');
});

test('Lotse-Chat: Antwort, Zentrale und Projekt im Systemtext, Fehlerfälle', async () => {
  let seen;
  const fake = async (url, o) => {
    seen = { url, o, body: JSON.parse(o.body) };
    return { ok: true, status: 200, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Hallo Wladi.' }], usage: { input_tokens: 5000, output_tokens: 20 } }) };
  };
  const { call, at } = await setup(fake);
  const k = (await call('POST', '/api/lotse/keys', at, { label: 'Handy' })).json().key;
  assert.equal((await call('POST', '/api/lotse/chat', k, { messages: [{ role: 'user', content: 'Hi' }] })).statusCode, 503, 'ohne Anthropic-Schlüssel');
  await call('PUT', '/api/lotse/anthropic-key', at, { key: KEY });
  await call('PUT', '/api/lotse/zentrale', at, { text: 'Wladi hat zwei Mitarbeiter.' });
  assert.equal((await call('POST', '/api/lotse/chat', k, { messages: [] })).statusCode, 400);
  assert.equal((await call('POST', '/api/lotse/chat', k, { messages: [{ role: 'assistant', content: 'x' }] })).statusCode, 400, 'muss mit der Frage enden');
  const r = await call('POST', '/api/lotse/chat', k, { project: 'Spur', mode: 'ueben', messages: [{ role: 'user', content: 'Hallo Lotse' }] });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().reply, 'Hallo Wladi.');
  assert.equal(r.json().percent, 5);
  assert.equal(seen.o.headers['x-api-key'], KEY);
  assert.match(seen.body.system, /Aktuelles Projekt: Spur/);
  assert.match(seen.body.system, /zwei Mitarbeiter/);
  assert.match(seen.body.system, /Übungsmodus/);
  assert.equal((await call('GET', '/api/lotse/ping', k)).json().claude, true);
});

test('Lotse-Chat: Werkzeuge – WhatsApp-Entwurf wird nur vorbereitet, offene Stunden werden gelesen', async () => {
  const rounds = [];
  const fake = async (url, o) => {
    const body = JSON.parse(o.body);
    rounds.push(body.messages.length);
    if (rounds.length === 1) {
      return { ok: true, status: 200, json: async () => ({ stop_reason: 'tool_use', content: [
        { type: 'tool_use', id: 't1', name: 'whatsapp_vorbereiten', input: { kontakt: 'Herr Bauer', text: 'Wir sind in zwei Stunden auf der Baustelle.' } },
        { type: 'tool_use', id: 't2', name: 'offene_stunden', input: {} },
      ], usage: { input_tokens: 100, output_tokens: 10 } }) };
    }
    const last = body.messages[body.messages.length - 1].content;
    assert.equal(last.length, 2);
    assert.match(last[0].content, /Gesendet ist nichts/);
    assert.equal(last[1].content, 'Keine offenen Stunden gefunden.');
    return { ok: true, status: 200, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Gut so?' }], usage: { input_tokens: 200, output_tokens: 5 } }) };
  };
  const { call, at } = await setup(fake);
  const k = (await call('POST', '/api/lotse/keys', at, { label: 'Handy' })).json().key;
  await call('PUT', '/api/lotse/anthropic-key', at, { key: KEY });
  const r = (await call('POST', '/api/lotse/chat', k, { messages: [{ role: 'user', content: 'WhatsApp an Herrn Bauer' }] })).json();
  assert.equal(r.reply, 'Gut so?');
  assert.deepEqual(r.actions, [{ type: 'whatsapp', kontakt: 'Herr Bauer', text: 'Wir sind in zwei Stunden auf der Baustelle.' }]);
});

test('Lotse-Chat: Fehler von Anthropic werden auf Deutsch gemeldet', async () => {
  let status = 401;
  const fake = async () => ({ ok: false, status, json: async () => ({ error: { message: 'Your credit balance is too low' } }) });
  const { call, at } = await setup(fake);
  const k = (await call('POST', '/api/lotse/keys', at, { label: 'Handy' })).json().key;
  await call('PUT', '/api/lotse/anthropic-key', at, { key: KEY });
  const msg = { messages: [{ role: 'user', content: 'Hi' }] };
  let r = await call('POST', '/api/lotse/chat', k, msg);
  assert.equal(r.statusCode, 502); assert.match(r.json().error, /lehnt den Schlüssel ab/);
  status = 400;
  r = await call('POST', '/api/lotse/chat', k, msg);
  assert.match(r.json().error, /Guthaben/);
});
