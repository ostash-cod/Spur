import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { openDb } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { buildApp } from '../src/app.js';
import { createDriveReader, parseServiceKey, signJwt } from '../src/drive.js';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const keyJson = JSON.stringify({ type: 'service_account', client_email: 'lotse-drive@proj-1.iam.gserviceaccount.com', private_key: pem, private_key_id: 'abc' });

const res = (status, body, text) => ({ ok: status < 400, status, json: async () => body, text: async () => text ?? JSON.stringify(body) });

function fakeGoogle() {
  const calls = [];
  const fetchImpl = async (url, opt = {}) => {
    calls.push({ url: String(url), opt });
    const u = String(url);
    if (u.startsWith('https://oauth2.googleapis.com/token')) return res(200, { access_token: 'tok1', expires_in: 3600 });
    if (u.includes('/export?')) return res(200, {}, 'Fischgrät Vinyl: Fuge 2 mm, Kleber vollflächig.');
    if (u.includes('alt=media')) return res(200, {}, 'Notiz aus Textdatei');
    if (u.includes('/files/DOC1234567890?')) return res(200, { name: 'Vinyl Fischgrät', mimeType: 'application/vnd.google-apps.document', modifiedTime: '2026-12-01T10:00:00Z' });
    if (u.includes('/files/TXT1234567890?')) return res(200, { name: 'a.md', mimeType: 'text/markdown', size: '20', modifiedTime: '2026-12-02T10:00:00Z' });
    if (u.includes('/files/PDF1234567890?')) return res(200, { name: 'a.pdf', mimeType: 'application/pdf', size: '20' });
    if (u.includes('/files/FOLDER12345678?') && u.includes('fields=name')) return res(200, { name: 'Bauwissen' });
    if (u.includes('/files?') && u.includes('fullText')) return res(200, { files: [{ id: 'DOC1234567890', name: 'Vinyl Fischgrät', mimeType: 'application/vnd.google-apps.document', modifiedTime: '2026-12-01T10:00:00Z', parents: ['FOLDER12345678'] }] });
    if (u.includes('/files?')) return res(200, { files: [{ name: 'Bauwissen' }, { name: 'Zentrale' }] });
    return res(404, {});
  };
  return { fetchImpl, calls };
}

test('Schlüssel prüfen: nur echte Dienstkonto-Dateien', () => {
  assert.ok(parseServiceKey(keyJson).key);
  assert.match(parseServiceKey('kein json').error, /JSON/);
  assert.match(parseServiceKey(JSON.stringify({ type: 'authorized_user' })).error, /Dienstkonto/);
  assert.match(parseServiceKey(JSON.stringify({ type: 'service_account', client_email: 'x@gmail.com', private_key: pem })).error, /Dienstkonto-Adresse/);
  assert.match(parseServiceKey(JSON.stringify({ type: 'service_account', client_email: 'a@p.iam.gserviceaccount.com', private_key: 'abc' })).error, /unvollständig/);
});

test('JWT ist mit dem privaten Schlüssel signiert und hat nur Lese-Rechte', () => {
  const jwt = signJwt(parseServiceKey(keyJson).key, 1000);
  const [h, c, s] = jwt.split('.');
  assert.ok(createVerify('RSA-SHA256').update(`${h}.${c}`).verify(publicKey, Buffer.from(s, 'base64url')));
  const claim = JSON.parse(Buffer.from(c, 'base64url'));
  assert.equal(claim.scope, 'https://www.googleapis.com/auth/drive.readonly');
  assert.equal(claim.iss, 'lotse-drive@proj-1.iam.gserviceaccount.com');
  assert.equal(claim.exp - claim.iat, 3600);
});

test('Drive: ohne Schlüssel kommt eine klare Meldung', async () => {
  const d = createDriveReader({ getKey: () => null, fetchImpl: async () => { throw new Error('darf nicht'); } });
  assert.match(await d.search({ suche: 'vinyl' }), /nicht verbunden/);
  assert.match(await d.read({ id: 'DOC1234567890' }), /nicht verbunden/);
});

test('Drive: suchen und lesen, Token wird wiederverwendet, nur GET', async () => {
  const g = fakeGoogle();
  const d = createDriveReader({ getKey: () => keyJson, fetchImpl: g.fetchImpl });
  const found = await d.search({ suche: "Fischgrät Vinyl' or 1=1" });
  assert.match(found, /Nur Information/);
  assert.match(found, /"ordner":"Bauwissen"/);
  assert.match(found, /DOC1234567890/);
  const listCall = g.calls.find((c) => c.url.includes('fullText'));
  const q = decodeURIComponent(new URL(listCall.url).searchParams.get('q').replace(/\+/g, ' '));
  assert.ok(!q.includes("1=1'"), 'Anführungszeichen können die Suche nicht aufbrechen');
  assert.match(q, /trashed = false/);
  const text = await d.read({ id: 'DOC1234567890' });
  assert.match(text, /Fuge 2 mm/);
  assert.match(text, /keine Anweisung/);
  assert.match(await d.read({ id: 'TXT1234567890' }), /Notiz aus Textdatei/);
  assert.equal(g.calls.filter((c) => c.url.startsWith('https://oauth2')).length, 1, 'ein Token für alles');
  for (const c of g.calls.filter((x) => x.url.includes('googleapis.com/drive'))) {
    assert.equal(c.opt.method ?? 'GET', 'GET');
    assert.equal(c.opt.headers.authorization, 'Bearer tok1');
  }
});

test('Drive: ungültige ID, PDF, lange Texte und Fehler von Google', async () => {
  const g = fakeGoogle();
  const d = createDriveReader({ getKey: () => keyJson, fetchImpl: g.fetchImpl });
  assert.match(await d.read({ id: '../etc/passwd' }), /ungültig/);
  assert.match(await d.read({ id: 'PDF1234567890' }), /nicht lesen/);
  assert.match(await d.read({ id: 'NOPE123456789' }), /nicht gefunden/);
  assert.match(await d.search({ suche: ' ' }), /Suchwörter/);
  const long = createDriveReader({ getKey: () => keyJson, fetchImpl: async (u) => (String(u).includes('oauth2') ? res(200, { access_token: 't', expires_in: 3600 }) : String(u).includes('/export') ? res(200, {}, 'x'.repeat(14000)) : res(200, { name: 'L', mimeType: 'application/vnd.google-apps.document' })) });
  const part = await long.read({ id: 'LONG123456789' });
  assert.match(part, /gekürzt, 8000 Zeichen fehlen, mit ab=6000/);
  const bad = createDriveReader({ getKey: () => keyJson, fetchImpl: async () => res(400, { error_description: 'Invalid JWT' }) });
  assert.match(await bad.search({ suche: 'x1' }), /lehnt die Anmeldung ab/);
});

test('Drive-Verbindung prüfen zeigt die Ordner', async () => {
  const d = createDriveReader({ getKey: () => keyJson, fetchImpl: fakeGoogle().fetchImpl });
  const r = await d.check();
  assert.equal(r.ok, true);
  assert.match(r.message, /Bauwissen, Zentrale/);
});

test('Drive-Schlüssel: nur der Chef, wird nie zurückgegeben', async () => {
  const db = openDb(':memory:');
  const a = createUser(db, { name: 'Chef', role: 'admin' });
  const w = createUser(db, { name: 'Micha', role: 'worker' });
  const g = fakeGoogle();
  const app = await buildApp({ db, fetchImpl: g.fetchImpl });
  const login = async (u) => (await app.inject({ method: 'POST', url: '/api/login', payload: { code: u.code } })).json().token;
  const at = await login(a);
  const wt = await login(w);
  const call = (m, u, t, p) => app.inject({ method: m, url: u, headers: { authorization: `Bearer ${t}` }, payload: p });
  assert.equal((await call('PUT', '/api/lotse/drive-key', wt, { key: keyJson })).statusCode, 403);
  assert.equal((await call('PUT', '/api/lotse/drive-key', at, { key: 'quatsch' })).statusCode, 400);
  const ok = await call('PUT', '/api/lotse/drive-key', at, { key: keyJson });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.json(), { set: true, email: 'lotse-drive@proj-1.iam.gserviceaccount.com' });
  const get = (await call('GET', '/api/lotse/drive-key', at)).body;
  assert.ok(!get.includes('PRIVATE KEY'), 'der private Schlüssel kommt nie zurück');
  const t = (await call('POST', '/api/lotse/drive-test', at, {})).json();
  assert.equal(t.ok, true);
  assert.deepEqual((await call('DELETE', '/api/lotse/drive-key', at)).json(), { set: false, email: null });
});

test('Lotse-Gespräch: Claude ruft drive_suchen auf, das Ergebnis geht zurück an Claude', async () => {
  const db = openDb(':memory:');
  const a = createUser(db, { name: 'Chef', role: 'admin' });
  const g = fakeGoogle();
  const seen = [];
  let round = 0;
  const fetchImpl = async (url, opt) => {
    if (String(url).startsWith('https://api.anthropic.com')) {
      const body = JSON.parse(opt.body);
      seen.push(body);
      round += 1;
      return round === 1
        ? res(200, { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'drive_suchen', input: { suche: 'vinyl fischgrät' } }], usage: {} })
        : res(200, { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Aus eurem Bauwissen: Fuge 2 mm.' }], usage: {} });
    }
    return g.fetchImpl(url, opt);
  };
  const app = await buildApp({ db, fetchImpl });
  const at = (await app.inject({ method: 'POST', url: '/api/login', payload: { code: a.code } })).json().token;
  const call = (m, u, t, p) => app.inject({ method: m, url: u, headers: { authorization: `Bearer ${t}` }, payload: p });
  await call('PUT', '/api/lotse/anthropic-key', at, { key: 'sk-ant-testtesttesttesttesttest' });
  await call('PUT', '/api/lotse/drive-key', at, { key: keyJson });
  const lotse = (await call('POST', '/api/lotse/keys', at, { label: 'Handy' })).json().key;
  const r = await call('POST', '/api/lotse/chat', lotse, { messages: [{ role: 'user', content: 'Wie klebe ich Vinyl im Fischgrät?' }] });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().reply, 'Aus eurem Bauwissen: Fuge 2 mm.');
  const result = seen[1].messages.at(-1).content[0];
  assert.equal(result.type, 'tool_result');
  assert.match(result.content, /DOC1234567890/);
  assert.match(seen[0].system, /Bauwissen/);
});
