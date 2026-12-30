import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { buildApp } from '../src/app.js';

const t0 = Date.UTC(2026, 7, 3, 7, 0); // 03.08.2026, weit mehr als 14 Tage zurück

async function setup() {
  const db = openDb(':memory:');
  const a = createUser(db, { name: 'Chef', role: 'admin' });
  const w = createUser(db, { name: 'Misha' });
  const app = await buildApp({ db });
  const tok = async (c) => (await app.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const [at, wt] = [await tok(a.code), await tok(w.code)];
  const call = (method, url, t, payload) => app.inject({ method, url, headers: t ? { authorization: `Bearer ${t}` } : {}, payload });
  const site = (name) => Number(db.prepare("INSERT INTO sites (name, address, color, kind) VALUES (?, 'Geheimweg 7, Starnberg', '#E91E63', 'baustelle')").run(name).lastInsertRowid);
  let n = 0;
  const photo = async (siteId, at) => (await app.inject({ method: 'POST', url: '/api/photos', headers: { authorization: `Bearer ${wt}`, 'content-type': 'image/jpeg', 'x-client-id': `foto-${String(++n).padStart(5, '0')}`, 'x-taken-at': String(at), 'x-site-id': String(siteId) }, payload: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200, n)]) })).json().id;
  return { db, at, wt, call, site, photo };
}

test('Baustellen-Seite: nur freigegebene Fotos, Link bleibt gleich, Sperren wirkt sofort', async () => {
  const { db, at, wt, call, site, photo } = await setup();
  const s1 = site('Bad <Muster>'), s2 = site('Andere');
  const a = await photo(s1, t0), b = await photo(s1, t0 + 60000), other = await photo(s2, t0);
  const url = `/api/site-pages/${s1}`;
  const states = async () => Object.fromEntries((await call('GET', url, at)).json().photos.map((p) => [p.id, p.state]));
  const put = (ids, state, t = at) => call('PUT', `${url}/photos`, t, { photo_ids: ids, state });

  assert.deepEqual(await states(), { [a]: 'neu', [b]: 'neu' }, 'auch alte Fotos, ohne Zeitraum');
  const { token } = (await call('POST', `${url}/link`, at)).json();
  assert.ok(token.length >= 32);
  assert.doesNotMatch((await call('GET', `/b/${token}`)).body, /<img loading/, 'ohne OK sieht der Kunde nichts');
  assert.equal((await call('GET', `/b/${token}/${a}`)).statusCode, 404);

  assert.equal((await put([other], 'an')).statusCode, 400, 'fremde Baustelle');
  assert.equal((await put([a], 'egal')).statusCode, 400);
  assert.equal((await put([], 'an')).statusCode, 400);
  assert.equal((await put([a], 'an')).statusCode, 200);
  const page = await call('GET', `/b/${token}`);
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /Bad &lt;Muster&gt;/);
  assert.match(page.body, /03\.08\.2026/);
  assert.match(page.body, /noindex/);
  assert.match(page.headers['x-robots-tag'], /noindex/);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.doesNotMatch(page.body, /Misha|Geheimweg|09:00/);
  assert.equal((await call('GET', `/b/${token}/${a}`)).headers['content-type'], 'image/jpeg');
  assert.equal((await call('GET', `/b/${token}/${b}`)).statusCode, 404, 'nicht freigegeben');
  assert.equal((await call('GET', `/b/${token}/${other}`)).statusCode, 404);

  // Neues Foto: Link gleich, aber erst nach OK sichtbar
  const c = await photo(s1, t0 + 86400000);
  assert.equal((await call('POST', `${url}/link`, at)).json().token, token);
  assert.deepEqual(await states(), { [a]: 'an', [b]: 'neu', [c]: 'neu' });
  assert.equal((await call('GET', `/b/${token}/${c}`)).statusCode, 404);
  await put([b, c], 'an');
  const body = (await call('GET', `/b/${token}`)).body;
  assert.ok(body.indexOf('04.08.2026') < body.indexOf('03.08.2026'), 'neuester Tag oben');

  // Wieder herunternehmen
  await put([a], 'aus');
  assert.equal((await call('GET', `/b/${token}/${a}`)).statusCode, 404);
  assert.equal((await states())[a], 'aus');

  // Sperren: sofort ungültig, neuer Link hat eine andere Adresse
  await call('DELETE', `${url}/link`, at);
  assert.equal((await call('GET', `/b/${token}`)).statusCode, 404);
  assert.equal((await call('GET', `/b/${token}/${b}`)).statusCode, 404);
  const next = (await call('POST', `${url}/link`, at)).json().token;
  assert.notEqual(next, token);
  assert.equal((await call('GET', `/b/${token}`)).statusCode, 404);
  assert.equal((await call('GET', `/b/${next}/${b}`)).statusCode, 200);

  // Gelöschtes Foto verschwindet
  assert.equal((await call('DELETE', `/api/photos/${b}`, at)).statusCode, 200);
  assert.equal((await call('GET', `/b/${next}/${b}`)).statusCode, 404);

  // Nur der Chef, und nur richtige Baustellen
  for (const [m, u] of [['GET', url], ['PUT', `${url}/photos`], ['POST', `${url}/link`], ['DELETE', `${url}/link`]]) {
    assert.equal((await call(m, u, wt, m === 'PUT' ? { photo_ids: [c], state: 'an' } : undefined)).statusCode, 403);
    assert.equal((await call(m, u, null, m === 'PUT' ? { photo_ids: [c], state: 'an' } : undefined)).statusCode, 401);
  }
  const lager = db.prepare("SELECT id FROM sites WHERE system = 'lager'").get().id;
  assert.equal((await call('POST', `/api/site-pages/${lager}/link`, at)).statusCode, 404);
});
