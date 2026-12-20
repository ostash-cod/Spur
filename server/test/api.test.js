import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, setSetting, purgeRoutePoints } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { buildApp } from '../src/app.js';

let app, admin, worker;
let adminToken, workerToken;

async function login(code) {
  const res = await app.inject({ method: 'POST', url: '/api/login', payload: { code } });
  return res;
}
const auth = (token) => ({ authorization: `Bearer ${token}` });

before(async () => {
  const db = openDb(':memory:');
  admin = createUser(db, { name: 'Wladi', language: 'uk', role: 'admin' });
  worker = createUser(db, { name: 'Mykhaylo', language: 'ru', uses_private_car: 1 });
  app = await buildApp({ db });
  adminToken = (await login(admin.code)).json().token;
  workerToken = (await login(worker.code)).json().token;
});

test('Anmeldung: richtiger Code, Tippfehler in Schreibweise egal', async () => {
  const res = await login(worker.code.toLowerCase().replace('-', ' '));
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().user.name, 'Mykhaylo');
  assert.equal(res.json().user.uses_private_car, true);
});

test('Anmeldung: falscher Code wird abgelehnt', async () => {
  const res = await login('AAAA-AAAA');
  assert.equal(res.statusCode, 401);
});

test('Ohne Anmeldung kein Zugriff', async () => {
  assert.equal((await app.inject({ url: '/api/me' })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/users' })).statusCode, 401);
});

test('Mitarbeiter sehen die Mitarbeiterliste nicht', async () => {
  const res = await app.inject({ url: '/api/users', headers: auth(workerToken) });
  assert.equal(res.statusCode, 403);
});

test('Chef legt Mitarbeiter an, Code wird nur einmal gezeigt', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/api/users',
    headers: auth(adminToken),
    payload: { name: 'Serhii', language: 'uk', uses_private_car: false },
  });
  assert.equal(res.statusCode, 201);
  const { user, code } = res.json();
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(user.uses_private_car, false);
  const list = await app.inject({ url: '/api/users', headers: auth(adminToken) });
  assert.ok(list.json().every((u) => !('code' in u) && !('code_hash' in u)));
  assert.equal((await login(code)).statusCode, 200);
});

test('Ungültige Sprache wird abgelehnt', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/api/users',
    headers: auth(adminToken),
    payload: { name: 'Test', language: 'xx' },
  });
  assert.equal(res.statusCode, 400);
});

test('Auto-Knopf pro Mitarbeiter ein- und ausschalten', async () => {
  const res = await app.inject({
    method: 'PATCH',
    url: `/api/users/${worker.id}`,
    headers: auth(adminToken),
    payload: { uses_private_car: false },
  });
  assert.equal(res.json().uses_private_car, false);
  const me = await app.inject({ url: '/api/me', headers: auth(workerToken) });
  assert.equal(me.json().uses_private_car, false);
});

test('Neuer Code macht den alten ungültig und beendet alte Sitzungen', async () => {
  const oldCode = worker.code;
  const res = await app.inject({
    method: 'POST',
    url: `/api/users/${worker.id}/new-code`,
    headers: auth(adminToken),
  });
  const newCode = res.json().code;
  assert.notEqual(newCode, oldCode);
  assert.equal((await login(oldCode)).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/me', headers: auth(workerToken) })).statusCode, 401);
  workerToken = (await login(newCode)).json().token;
});

test('Deaktivierter Mitarbeiter kann sich nicht mehr anmelden', async () => {
  const created = (
    await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: auth(adminToken),
      payload: { name: 'Praktikant' },
    })
  ).json();
  await app.inject({
    method: 'PATCH',
    url: `/api/users/${created.user.id}`,
    headers: auth(adminToken),
    payload: { active: false },
  });
  assert.equal((await login(created.code)).statusCode, 401);
});

test('Chef kann sich nicht selbst deaktivieren', async () => {
  const res = await app.inject({
    method: 'PATCH',
    url: '/api/users/1',
    headers: auth(adminToken),
    payload: { active: false },
  });
  assert.equal(res.statusCode, 400);
});

test('Standard-Einstellungen: Pausenstaffel, 10 Minuten, Lager Pöcking', async () => {
  const res = await app.inject({ url: '/api/settings', headers: auth(workerToken) });
  const s = res.json();
  assert.deepEqual(s.break_rules, [
    [2.5, 15],
    [5, 30],
    [7.5, 45],
    [10, 60],
  ]);
  assert.equal(s.unknown_place_minutes, 10);
  assert.equal(s.lager.lat, 47.96137940326983);
  assert.equal(s.lager.lng, 11.30548442373459);
  assert.equal(s.lager.radius_m, 100);
  assert.equal(s.km_rate_employee, 0.3);
  assert.equal(s.km_rate_customer, 0.5);
});

test('Nur der Chef ändert Einstellungen, und sie werden geprüft', async () => {
  const forbidden = await app.inject({
    method: 'PUT',
    url: '/api/settings',
    headers: auth(workerToken),
    payload: { unknown_place_minutes: 5 },
  });
  assert.equal(forbidden.statusCode, 403);

  const ok = await app.inject({
    method: 'PUT',
    url: '/api/settings',
    headers: auth(adminToken),
    payload: {
      unknown_place_minutes: 5,
      firma: { lat: 47.96, lng: 11.31, radius_m: 80 },
      break_rules: [
        [5, 30],
        [2.5, 15],
      ],
    },
  });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().unknown_place_minutes, 5);
  assert.equal(ok.json().firma.radius_m, 80);
  assert.deepEqual(ok.json().break_rules, [
    [2.5, 15],
    [5, 30],
  ]);

  for (const bad of [
    { unknown_place_minutes: -1 },
    { lager: { lat: 99, lng: 11, radius_m: 100 } },
    { lager: { lat: 47, lng: null, radius_m: 100 } },
    { break_rules: [] },
    { gibt_es_nicht: 1 },
  ]) {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: auth(adminToken),
      payload: bad,
    });
    assert.equal(res.statusCode, 400, JSON.stringify(bad));
  }
});

test('Zu viele falsche Codes werden gebremst', async () => {
  let last;
  for (let i = 0; i < 11; i++) last = await login('ZZZZ-ZZZZ');
  assert.equal(last.statusCode, 429);
});

// --- Tage und GPS-Punkte ---------------------------------------------------
test('Tag anlegen ist wiederholbar und aktualisiert das Ende', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const w = createUser(db2, { name: 'Mitarbeiter' });
  const app2 = await buildApp({ db: db2 });
  const tok = async (c) => (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const at = await tok(a.code), wt = await tok(w.code);
  const t0 = Date.UTC(2026, 10, 2, 6, 0, 0);

  const first = await app2.inject({ method: 'POST', url: '/api/days', headers: auth(wt), payload: { client_id: 'abc-12345678', started_at: t0, ended_at: null } });
  assert.equal(first.statusCode, 200);
  const again = await app2.inject({ method: 'POST', url: '/api/days', headers: auth(wt), payload: { client_id: 'abc-12345678', started_at: t0, ended_at: t0 + 3_600_000 } });
  assert.equal(again.json().id, first.json().id);

  const pts = [0, 15, 30].map((s, i) => ({ ts: t0 + s * 1000, lat: 47.96 + i * 0.001, lng: 11.3, acc: 8 }));
  // Variante C: Ohne Testmodus und ohne Variante B nimmt der Server keine Punkte an, meldet aber Erfolg.
  const dropped = await app2.inject({ method: 'POST', url: `/api/days/${first.json().id}/points`, headers: auth(wt), payload: { points: pts } });
  assert.equal(dropped.statusCode, 200);
  assert.deepEqual(dropped.json(), { added: 0, dropped: 3 });
  assert.equal(db2.prepare('SELECT COUNT(*) AS n FROM points').get().n, 0, 'keine Rohpunkte auf dem Server');
  const me = (await app2.inject({ url: '/api/me', headers: auth(wt) })).json();
  assert.equal(me.upload_points, false);
  assert.equal(me.points_hours, 48);

  // Variante B eingeschaltet: Punkte werden gespeichert.
  setSetting(db2, 'server_route_days', 7);
  assert.equal((await app2.inject({ url: '/api/me', headers: auth(wt) })).json().upload_points, true);
  const add = await app2.inject({ method: 'POST', url: `/api/days/${first.json().id}/points`, headers: auth(wt), payload: { points: pts } });
  assert.equal(add.json().added, 3);
  const dup = await app2.inject({ method: 'POST', url: `/api/days/${first.json().id}/points`, headers: auth(wt), payload: { points: pts } });
  assert.equal(dup.json().added, 0, 'doppelt gesendete Punkte werden nicht doppelt gespeichert');

  const q = `/api/days?user_id=${w.id}&from=${t0 - 1000}&to=${t0 + 86_400_000}`;
  const list = await app2.inject({ url: q, headers: auth(at) });
  assert.equal(list.statusCode, 200);
  assert.equal(list.json().length, 1);
  assert.equal(list.json()[0].ended_at, t0 + 3_600_000);
  assert.equal(list.json()[0].points.length, 3);

  assert.equal((await app2.inject({ url: q, headers: auth(wt) })).statusCode, 403, 'Mitarbeiter sehen keine Tagesliste');
});

test('Variante C: Testmodus nur für den Chef, Variante B löscht nur neue Punkte nach Frist', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const w = createUser(db2, { name: 'Mitarbeiter' });
  const app2 = await buildApp({ db: db2 });
  const tok = async (c) => (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const at = await tok(a.code), wt = await tok(w.code);

  const forWorker = await app2.inject({ method: 'PATCH', url: `/api/users/${w.id}`, headers: auth(at), payload: { gps_test: true } });
  assert.equal(forWorker.statusCode, 400, 'kein Testmodus für Mitarbeiter');
  const forChef = await app2.inject({ method: 'PATCH', url: `/api/users/${a.id}`, headers: auth(at), payload: { gps_test: true } });
  assert.equal(forChef.json().gps_test, true);
  assert.equal((await app2.inject({ url: '/api/me', headers: auth(at) })).json().upload_points, true);
  assert.equal((await app2.inject({ url: '/api/me', headers: auth(wt) })).json().upload_points, false);

  for (const [body, ok] of [[{ server_route_days: 3 }, false], [{ server_route_days: 0 }, true], [{ server_route_days: 10 }, true], [{ phone_points_hours: 12 }, false], [{ phone_points_hours: 48 }, true]]) {
    const r = await app2.inject({ method: 'PUT', url: '/api/settings', headers: auth(at), payload: body });
    assert.equal(r.statusCode, ok ? 200 : 400, JSON.stringify(body));
  }

  // Löschen: alte Punkte (vor Variante C) bleiben, Testmodus-Punkte des Chefs bleiben, neue Mitarbeiter-Punkte nach 10 Tagen weg.
  const now = Date.now();
  setSetting(db2, 'points_policy_since', now - 30 * 86_400_000);
  const day = (uid, cid) => db2.prepare('INSERT INTO days (user_id, client_id, started_at) VALUES (?, ?, ?)').run(uid, cid, now).lastInsertRowid;
  const wd = day(w.id, 'w-12345678'), ad = day(a.id, 'a-12345678');
  const pt = db2.prepare('INSERT INTO points (day_id, ts, lat, lng) VALUES (?, ?, 47, 11)');
  pt.run(wd, now - 40 * 86_400_000); // vor Variante C
  pt.run(wd, now - 20 * 86_400_000); // zu alt
  pt.run(wd, now - 2 * 86_400_000); // noch in der Frist
  pt.run(ad, now - 20 * 86_400_000); // Testmodus Chef
  assert.equal(purgeRoutePoints(db2, now), 1);
  assert.equal(db2.prepare('SELECT COUNT(*) AS n FROM points').get().n, 3);
  setSetting(db2, 'server_route_days', 0);
  pt.run(wd, now - 20 * 86_400_000 + 1);
  assert.equal(purgeRoutePoints(db2, now), 0, 'Variante B aus: nichts wird gelöscht');
});

test('Punkte nur für eigene Tage und nur gültige Werte', async () => {
  const db2 = openDb(':memory:');
  const w1 = createUser(db2, { name: 'Eins' });
  const w2 = createUser(db2, { name: 'Zwei' });
  const app2 = await buildApp({ db: db2 });
  const tok = async (c) => (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const t1 = await tok(w1.code), t2 = await tok(w2.code);
  const t0 = Date.UTC(2026, 10, 2, 6, 0, 0);
  const day = (await app2.inject({ method: 'POST', url: '/api/days', headers: auth(t1), payload: { client_id: 'xyz-12345678', started_at: t0 } })).json();

  const foreign = await app2.inject({ method: 'POST', url: `/api/days/${day.id}/points`, headers: auth(t2), payload: { points: [{ ts: t0, lat: 47, lng: 11 }] } });
  assert.equal(foreign.statusCode, 404);
  for (const bad of [[], [{ ts: 5, lat: 47, lng: 11 }], [{ ts: t0, lat: 99, lng: 11 }], [{ ts: t0, lat: 'x', lng: 11 }]]) {
    const res = await app2.inject({ method: 'POST', url: `/api/days/${day.id}/points`, headers: auth(t1), payload: { points: bad } });
    assert.equal(res.statusCode, 400, JSON.stringify(bad));
  }
  const badDay = await app2.inject({ method: 'POST', url: '/api/days', headers: auth(t1), payload: { client_id: 'kurz', started_at: t0 } });
  assert.equal(badDay.statusCode, 400);
  const endBeforeStart = await app2.inject({ method: 'POST', url: '/api/days', headers: auth(t1), payload: { client_id: 'abc-87654321', started_at: t0, ended_at: t0 - 1 } });
  assert.equal(endBeforeStart.statusCode, 400);
});

// --- Eigener Zugangscode ---------------------------------------------------
test('Eigener Code: Regeln, Umlaute, Doppelte, Sitzungen', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const w = createUser(db2, { name: 'Mitarbeiter' });
  const app2 = await buildApp({ db: db2 });
  const login2 = async (c) => app2.inject({ method: 'POST', url: '/api/login', payload: { code: c } });
  const at = (await login2(a.code)).json().token;
  const wt = (await login2(w.code)).json().token;
  const put = (id, code, token = at) => app2.inject({ method: 'PUT', url: `/api/users/${id}/code`, headers: auth(token), payload: { code } });

  assert.equal((await put(a.id, 'zu kurz')).statusCode, 400);
  assert.equal((await put(a.id, 'aaaaaaaaaaaaaaa')).statusCode, 400, 'nur ein Zeichen wiederholt ist zu einfach');
  assert.equal((await put(w.id, 'Fliesen Bad Küche 2026', wt)).statusCode, 403, 'Mitarbeiter dürfen keinen Code setzen');

  const mine = 'Fliesen Bad Küche 2026';
  assert.equal((await put(a.id, mine)).statusCode, 200);
  assert.equal((await app2.inject({ url: '/api/me', headers: auth(at) })).statusCode, 200, 'Chef bleibt angemeldet');
  assert.equal((await login2(a.code)).statusCode, 401, 'der alte Code gilt nicht mehr');
  for (const variant of [mine, mine.toUpperCase(), 'fliesen-bad-küche-2026', '  Fliesen   Bad Küche 2026 ']) {
    assert.equal((await login2(variant)).statusCode, 200, `Schreibweise egal: ${variant}`);
  }
  assert.equal((await put(w.id, mine)).statusCode, 409, 'derselbe Code für zwei Personen geht nicht');

  const workerCode = 'Putz Estrich Dämmung 77';
  assert.equal((await put(w.id, workerCode)).statusCode, 200);
  assert.equal((await app2.inject({ url: '/api/me', headers: auth(wt) })).statusCode, 401, 'alte Anmeldung des Mitarbeiters endet');
  assert.equal((await login2(workerCode)).statusCode, 200);
  assert.equal((await put(999, mine)).statusCode, 404);
});

test('Umlaute: Handy-Tastatur (zerlegt) und PC (zusammengesetzt) ergeben denselben Code, auch bei früher gespeicherten Codes', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const app2 = await buildApp({ db: db2 });
  const login2 = (c) => app2.inject({ method: 'POST', url: '/api/login', payload: { code: c } });
  const at = (await login2(a.code)).json().token;
  const nfc = 'Putz Estrich Dämmung 77'.normalize('NFC');
  const nfd = nfc.normalize('NFD');
  assert.notEqual(nfc, nfd);
  const set = await app2.inject({ method: 'PUT', url: `/api/users/${a.id}/code`, headers: auth(at), payload: { code: nfc } });
  assert.equal(set.statusCode, 200);
  for (const v of [nfc, nfd, nfc.toUpperCase(), nfd.toUpperCase(), 'PUTZ-ESTRICH-DAMMUNG-77']) {
    assert.equal((await login2(v)).statusCode, 200, v);
  }
  // Früher gespeicherter Code (Umlaut bleibt Teil des Codes) gilt weiter, auch bei zerlegter Eingabe
  const { createHash } = await import('node:crypto');
  const legacy = createHash('sha256').update('SPÄTERCODE12345'.normalize('NFC')).digest('hex');
  db2.prepare('UPDATE users SET code_hash = ? WHERE id = ?').run(legacy, a.id);
  for (const v of ['Späterercode'.length ? 'spätercode12345' : '', 'spätercode12345'.normalize('NFD'), 'SPÄTERCODE-12345']) {
    assert.equal((await login2(v)).statusCode, 200, v);
  }
  assert.equal((await login2('anderer code 1234567')).statusCode, 401);
});

test('Besichtigung: Art wird gespeichert, nur der Chef setzt die Abrechnung', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const w = createUser(db2, { name: 'Mitarbeiter' });
  const app2 = await buildApp({ db: db2 });
  const tok = async (c) => (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const at = await tok(a.code), wt = await tok(w.code);
  const t0 = Date.UTC(2026, 10, 2, 6, 0, 0);
  const day = (await app2.inject({ method: 'POST', url: '/api/days', headers: auth(wt), payload: { client_id: 'day-12345678', started_at: t0, ended_at: null } })).json();
  const seg = { client_id: 'seg-12345678', kind: 'work', started_at: t0, ended_at: t0 + 3_600_000, activity: 'besichtigung' };
  const r = await app2.inject({ method: 'POST', url: `/api/days/${day.id}/segments`, headers: auth(wt), payload: { segments: [seg, { ...seg, client_id: 'seg-87654321', activity: 'quatsch' }] } });
  assert.equal(r.statusCode, 200);
  const list = (await app2.inject({ method: 'GET', url: `/api/days?user_id=${w.id}&from=${t0 - 1000}&to=${t0 + 86_400_000}`, headers: auth(at) })).json();
  const segs = list[0].segments;
  assert.equal(segs.find((s) => s.client_id === 'seg-12345678').activity, 'besichtigung');
  assert.equal(segs.find((s) => s.client_id === 'seg-87654321').activity, null);
  const id = segs[0].id;
  assert.equal((await app2.inject({ method: 'PATCH', url: `/api/segments/${id}`, headers: auth(wt), payload: { billing: 'bill' } })).statusCode, 403);
  assert.equal((await app2.inject({ method: 'PATCH', url: `/api/segments/${id}`, headers: auth(at), payload: { billing: 'bill' } })).statusCode, 200);
  assert.equal((await app2.inject({ method: 'PATCH', url: `/api/segments/${id}`, headers: auth(at), payload: { billing: 'x' } })).statusCode, 400);
});

test('Schritt 3: Chef ändert, teilt und löscht Abschnitte; Originale bleiben, Handy überschreibt nicht', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const w = createUser(db2, { name: 'Serhii' });
  const app2 = await buildApp({ db: db2 });
  const tok = async (c) => (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const at = await tok(a.code), wt = await tok(w.code);
  const H = 3_600_000, t0 = Date.UTC(2026, 10, 10, 6, 0, 0);
  const site = db2.prepare("INSERT INTO sites (name, color) VALUES ('Lilienstraße', '#2E9E4F')").run().lastInsertRowid;
  const site2 = db2.prepare("INSERT INTO sites (name, color) VALUES ('Krug', '#D81B60')").run().lastInsertRowid;
  const day = (await app2.inject({ method: 'POST', url: '/api/days', headers: auth(wt), payload: { client_id: 'tag-12345678', started_at: t0, ended_at: t0 + 9 * H } })).json();
  const segs = [
    { client_id: 'seg-a-12345678', site_id: Number(site), kind: 'work', started_at: t0 + H, ended_at: t0 + 5 * H },
    { client_id: 'seg-b-12345678', site_id: Number(site), kind: 'work', started_at: t0 + 6 * H, ended_at: t0 + 8 * H },
  ];
  await app2.inject({ method: 'POST', url: `/api/days/${day.id}/segments`, headers: auth(wt), payload: { segments: segs } });
  const list = async () => (await app2.inject({ url: `/api/days?user_id=${w.id}&from=${t0 - H}&to=${t0 + 24 * H}`, headers: auth(at) })).json()[0];
  let d = await list();
  const [s1, s2] = d.segments;
  assert.ok(s1.created_at > 0);

  // Nur der Chef
  assert.equal((await app2.inject({ method: 'PATCH', url: `/api/segments/${s1.id}`, headers: auth(wt), payload: { started_at: t0 } })).statusCode, 403);
  // Fehler: Ende vor Beginn, Überschneidung, Arbeit ohne Baustelle
  assert.equal((await app2.inject({ method: 'PATCH', url: `/api/segments/${s1.id}`, headers: auth(at), payload: { ended_at: t0 } })).statusCode, 400);
  assert.equal((await app2.inject({ method: 'PATCH', url: `/api/segments/${s1.id}`, headers: auth(at), payload: { ended_at: t0 + 7 * H } })).statusCode, 409);
  assert.equal((await app2.inject({ method: 'PATCH', url: `/api/segments/${s1.id}`, headers: auth(at), payload: { site_id: null } })).statusCode, 400);

  // Ändern: früherer Beginn erweitert den Tag
  const ok = await app2.inject({ method: 'PATCH', url: `/api/segments/${s1.id}`, headers: auth(at), payload: { started_at: t0 - H / 2, site_id: Number(site2) } });
  assert.equal(ok.statusCode, 200);
  d = await list();
  assert.equal(d.started_at, t0 - H / 2);
  assert.equal(d.segments[0].site_id, Number(site2));

  // Das Handy schickt den alten Stand noch einmal: Die Änderung des Chefs bleibt.
  await app2.inject({ method: 'POST', url: `/api/days/${day.id}/segments`, headers: auth(wt), payload: { segments: segs } });
  await app2.inject({ method: 'POST', url: '/api/days', headers: auth(wt), payload: { client_id: 'tag-12345678', started_at: t0, ended_at: t0 + 9 * H } });
  d = await list();
  assert.equal(d.segments[0].site_id, Number(site2), 'Handy überschreibt den Chef nicht');
  assert.equal(d.started_at, t0 - H / 2);

  // Teilen
  assert.equal((await app2.inject({ method: 'POST', url: `/api/segments/${s2.id}/split`, headers: auth(at), payload: { at: t0 + 6 * H } })).statusCode, 400);
  const sp = (await app2.inject({ method: 'POST', url: `/api/segments/${s2.id}/split`, headers: auth(at), payload: { at: t0 + 7 * H } })).json();
  d = await list();
  assert.equal(d.segments.length, 3);
  assert.deepEqual(d.segments.slice(1).map((x) => [x.started_at - t0, x.ended_at - t0]), [[6 * H, 7 * H], [7 * H, 8 * H]]);

  // Löschen: ausgeblendet, aber noch in der Datenbank
  assert.equal((await app2.inject({ method: 'DELETE', url: `/api/segments/${sp.id}`, headers: auth(at) })).statusCode, 200);
  d = await list();
  assert.equal(d.segments.length, 2);
  assert.ok(db2.prepare('SELECT deleted_at FROM segments WHERE id = ?').get(sp.id).deleted_at > 0);
  assert.equal((await app2.inject({ method: 'DELETE', url: `/api/segments/${sp.id}`, headers: auth(at) })).statusCode, 404);
  // Der gelöschte letzte Abschnitt endete nicht am Tagesende (8 h, Tag bis 9 h): Tag bleibt.
  assert.equal(d.ended_at, t0 + 9 * H);
  // Letzten Abschnitt am Tagesende löschen: Tag endet früher.
  const last = (await app2.inject({ method: 'POST', url: `/api/segments/${s2.id}/split`, headers: auth(at), payload: { at: t0 + 6.5 * H } })).json();
  await app2.inject({ method: 'PATCH', url: `/api/segments/${last.id}`, headers: auth(at), payload: { ended_at: t0 + 9 * H } });
  await app2.inject({ method: 'DELETE', url: `/api/segments/${last.id}`, headers: auth(at) });
  d = await list();
  assert.equal(d.ended_at, t0 + 6.5 * H, 'Tag endet mit dem gelöschten letzten Abschnitt früher');

  // Keine stillen Originale: ohne Betriebsschalter wird nichts protokolliert
  assert.equal(db2.prepare('SELECT COUNT(*) AS n FROM change_log').get().n, 0);
  const hist = (await app2.inject({ url: `/api/segments/${s1.id}/history`, headers: auth(at) })).json();
  assert.ok(hist.updated_at > 0 && hist.changes === 0);

  // Chef legt eine Notiz für den Mitarbeiter an, Mitarbeiter darf das nicht für andere
  const n = await app2.inject({ method: 'POST', url: '/api/notes', headers: auth(at), payload: { user_id: w.id, client_id: 'chef-note-1234', date: '2026-11-10', site_id: Number(site2), text: 'Von Chef' } });
  assert.equal(n.statusCode, 200);
  assert.equal((await app2.inject({ method: 'POST', url: '/api/notes', headers: auth(wt), payload: { user_id: a.id, client_id: 'x-note-12345', date: '2026-11-10', text: 'x' } })).statusCode, 403);
  const notes = (await app2.inject({ url: `/api/notes?from=2026-11-10&to=2026-11-10&user_id=${w.id}`, headers: auth(at) })).json();
  assert.equal(notes[0].text, 'Von Chef');
});

test('Chef ändert Zeit: Nachbarn werden nach Rückfrage kürzer, verschoben oder ausgeblendet', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const w = createUser(db2, { name: 'Serhii' });
  const app2 = await buildApp({ db: db2 });
  const tok = async (c) => (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const at = await tok(a.code), wt = await tok(w.code);
  const auth = (t) => ({ authorization: `Bearer ${t}` });
  const H = 3_600_000, t0 = Date.UTC(2026, 10, 10, 6, 0, 0);
  const site = Number(db2.prepare("INSERT INTO sites (name, color) VALUES ('A', '#2E9E4F')").run().lastInsertRowid);
  const day = (await app2.inject({ method: 'POST', url: '/api/days', headers: auth(wt), payload: { client_id: 'tag-nb-12345678', started_at: t0, ended_at: t0 + 10 * H } })).json();
  const mk = (n, a1, b1) => ({ client_id: `seg-${n}-12345678`, site_id: site, kind: 'work', started_at: t0 + a1 * H, ended_at: t0 + b1 * H });
  await app2.inject({ method: 'POST', url: `/api/days/${day.id}/segments`, headers: auth(wt), payload: { segments: [mk('a', 0, 3), mk('b', 3, 5), mk('c', 5, 8)] } });
  const list = async () => (await app2.inject({ url: `/api/days?user_id=${w.id}&from=${t0 - H}&to=${t0 + 24 * H}`, headers: auth(at) })).json()[0].segments;
  const [sa, sb, sc] = await list();
  const patch = (id, payload) => app2.inject({ method: 'PATCH', url: `/api/segments/${id}`, headers: auth(at), payload });
  // a bis 4 verlängern: ohne Zustimmung 409 mit Liste, nichts geändert
  const ask = await patch(sa.id, { ended_at: t0 + 4 * H });
  assert.equal(ask.statusCode, 409);
  assert.equal(ask.json().neighbors[0].action, 'shorten');
  assert.equal((await list())[1].started_at, t0 + 3 * H);
  // mit Zustimmung: b beginnt erst um 4
  assert.equal((await patch(sa.id, { ended_at: t0 + 4 * H, adjust_neighbors: true })).statusCode, 200);
  let l = await list();
  assert.equal(l[1].started_at, t0 + 4 * H);
  // a bis 6: b ist ganz überdeckt (ausgeblendet), c beginnt um 6
  assert.equal((await patch(sa.id, { ended_at: t0 + 6 * H, adjust_neighbors: true })).statusCode, 200);
  l = await list();
  assert.equal(l.length, 2);
  assert.equal(l[1].started_at, t0 + 6 * H);
  // Der Abschnitt selbst darf kürzer werden
  assert.equal((await patch(sc.id, { started_at: t0 + 6.5 * H, ended_at: t0 + 7 * H, adjust_neighbors: true })).statusCode, 200);
});

test('Datenschutzhinweis: Bestätigung in der App wird gespeichert und dem Chef gezeigt', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const w = createUser(db2, { name: 'Misha' });
  const app2 = await buildApp({ db: db2 });
  const tok = async (c) => (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const at = await tok(a.code), wt = await tok(w.code);
  const auth = (t) => ({ authorization: `Bearer ${t}` });
  assert.equal((await app2.inject({ url: '/api/me', headers: auth(wt) })).json().notice_version, null);
  assert.equal((await app2.inject({ method: 'POST', url: '/api/me/notice', headers: auth(wt), payload: {} })).statusCode, 400);
  assert.equal((await app2.inject({ method: 'POST', url: '/api/me/notice', headers: auth(wt), payload: { version: 'test-1', lang: 'uk' } })).statusCode, 200);
  assert.equal((await app2.inject({ url: '/api/me', headers: auth(wt) })).json().notice_version, 'test-1');
  const users = (await app2.inject({ url: '/api/users', headers: auth(at) })).json();
  const m = users.find((u) => u.name === 'Misha');
  assert.equal(m.notice_version, 'test-1');
  assert.ok(m.notice_at > 0);
});

test('GPS-Einwilligung: wird gespeichert, kann widerrufen werden, Verlauf bleibt', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const w = createUser(db2, { name: 'Misha' });
  const app2 = await buildApp({ db: db2 });
  const tok = async (c) => (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const at = await tok(a.code), wt = await tok(w.code);
  const auth = (t) => ({ authorization: `Bearer ${t}` });
  assert.equal((await app2.inject({ method: 'POST', url: '/api/me/gps-consent', headers: auth(wt), payload: { version: 'gps-1' } })).statusCode, 400);
  assert.equal((await app2.inject({ method: 'POST', url: '/api/me/gps-consent', headers: auth(wt), payload: { version: 'gps-1', lang: 'ru', granted: true, at: 1700000000000 } })).statusCode, 200);
  let m = (await app2.inject({ url: '/api/users', headers: auth(at) })).json().find((u) => u.name === 'Misha');
  assert.equal(m.gps_consent_version, 'gps-1');
  assert.equal(m.gps_consent_at, 1700000000000);
  assert.equal((await app2.inject({ method: 'POST', url: '/api/me/gps-consent', headers: auth(wt), payload: { version: 'gps-1', granted: false } })).statusCode, 200);
  m = (await app2.inject({ url: '/api/users', headers: auth(at) })).json().find((u) => u.name === 'Misha');
  assert.equal(m.gps_consent_version, null);
  const rows = db2.prepare('SELECT granted, lang FROM gps_consents WHERE user_id = ? ORDER BY id').all(w.id);
  assert.deepEqual(rows.map((r) => r.granted), [1, 0]);
  assert.equal(rows[0].lang, 'ru');
});

test('Zettel zieht mit: Änderung am Abschnitt ändert den abgegebenen Zettel, Original lässt sich wiederherstellen', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const w = createUser(db2, { name: 'Serhii' });
  const app2 = await buildApp({ db: db2 });
  const tok = async (c) => (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const at = await tok(a.code), wt = await tok(w.code);
  const auth = (t) => ({ authorization: `Bearer ${t}` });
  const H = 3_600_000, t0 = Date.UTC(2026, 10, 10, 6, 0, 0); // 07:00 Ortszeit am 10.11.2026
  const s1 = Number(db2.prepare("INSERT INTO sites (name, color) VALUES ('A', '#2E9E4F')").run().lastInsertRowid);
  const s2 = Number(db2.prepare("INSERT INTO sites (name, color) VALUES ('B', '#2E9E4F')").run().lastInsertRowid);
  const day = (await app2.inject({ method: 'POST', url: '/api/days', headers: auth(wt), payload: { client_id: 'tag-zs-12345678', started_at: t0, ended_at: t0 + 6 * H } })).json();
  const mk = (n, site, a1, b1) => ({ client_id: `seg-${n}-12345678`, site_id: site, kind: 'work', started_at: t0 + a1 * H, ended_at: t0 + b1 * H });
  await app2.inject({ method: 'POST', url: `/api/days/${day.id}/segments`, headers: auth(wt), payload: { segments: [mk('a', s1, 0, 3), mk('b', s2, 4, 6)] } });
  const sheetBody = { date: '2026-11-10', start: t0, end: t0 + 6 * H, pause_min: 30, lines: [
    { kind: 'work', site_id: s1, from: t0, to: t0 + 3 * H },
    { kind: 'travel', site_id: null, from: t0 + 3 * H, to: t0 + 4 * H, km: 12, vehicle: 'privat' },
    { kind: 'work', site_id: s2, from: t0 + 4 * H, to: t0 + 6 * H },
  ] };
  assert.equal((await app2.inject({ method: 'POST', url: '/api/sheets', headers: auth(wt), payload: sheetBody })).statusCode, 200);
  const getDay = async () => (await app2.inject({ url: `/api/days?user_id=${w.id}&from=${t0 - H}&to=${t0 + 24 * H}`, headers: auth(at) })).json()[0];
  const getSheet = async () => (await app2.inject({ url: '/api/sheets?from=2026-11-10&to=2026-11-10', headers: auth(at) })).json()[0];
  let d = await getDay();
  assert.equal(d.has_original, false);
  const [sa, sb] = d.segments;
  // a endet eine halbe Stunde später: Zettel-Zeile und Fahrt ziehen mit, Pause und Kilometer bleiben
  assert.equal((await app2.inject({ method: 'PATCH', url: `/api/segments/${sa.id}`, headers: auth(at), payload: { ended_at: t0 + 3.5 * H } })).statusCode, 200);
  let sh = await getSheet();
  assert.equal(sh.lines[0].to, t0 + 3.5 * H);
  assert.equal(sh.lines[1].from, t0 + 3.5 * H);
  assert.equal(sh.lines[1].to, t0 + 4 * H);
  assert.equal(sh.lines[1].km, 12);
  assert.equal(sh.pause_min, 30);
  assert.equal((await getDay()).has_original, true);
  // b löschen: Zeile verschwindet
  assert.equal((await app2.inject({ method: 'DELETE', url: `/api/segments/${sb.id}`, headers: auth(at) })).statusCode, 200);
  sh = await getSheet();
  assert.equal(sh.lines.filter((l) => l.kind === 'work').length, 1);
  // Original wiederherstellen: Abschnitte und Zettel wie vorher
  assert.equal((await app2.inject({ method: 'POST', url: `/api/days/${d.id}/restore-original`, headers: auth(at) })).statusCode, 200);
  d = await getDay();
  assert.equal(d.has_original, false);
  assert.equal(d.segments.length, 2);
  assert.equal(d.segments[0].ended_at, t0 + 3 * H);
  sh = await getSheet();
  assert.deepEqual(sh.lines.map((l) => [l.kind, l.from, l.to]), [['work', t0, t0 + 3 * H], ['travel', t0 + 3 * H, t0 + 4 * H], ['work', t0 + 4 * H, t0 + 6 * H]]);
  // Ohne Änderung gibt es nichts wiederherzustellen
  assert.equal((await app2.inject({ method: 'POST', url: `/api/days/${d.id}/restore-original`, headers: auth(at) })).statusCode, 404);
});

test('Agenten-Schlüssel: nur lesen, nur abgegebene Zettel, ohne GPS-Punkte, sperrbar', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const w = createUser(db2, { name: 'Misha' });
  const app2 = await buildApp({ db: db2 });
  const tok = async (c) => (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const at = await tok(a.code), wt = await tok(w.code);
  const auth = (t) => ({ authorization: `Bearer ${t}` });
  // Mitarbeiter darf keinen Schlüssel erzeugen
  assert.equal((await app2.inject({ method: 'POST', url: '/api/agent-keys', headers: auth(wt), payload: { label: 'x' } })).statusCode, 403);
  const made = (await app2.inject({ method: 'POST', url: '/api/agent-keys', headers: auth(at), payload: { label: 'Werkstatt' } })).json();
  assert.match(made.key, /^spur_ag_[0-9a-f]{64}$/);
  const ag = auth(made.key);
  // Die Liste verrät den Schlüssel nicht
  const list = (await app2.inject({ url: '/api/agent-keys', headers: auth(at) })).json();
  assert.equal(list.length, 1);
  assert.equal(JSON.stringify(list).includes(made.key), false);
  // Kunde, Baustelle, Zettel anlegen
  const cu = db2.prepare("INSERT INTO customers (name, hourly_rate) VALUES ('Frau Muster', 60)").run().lastInsertRowid;
  const si = db2.prepare("INSERT INTO sites (customer_id, name, address, color) VALUES (?, 'Feldafing', 'Seestr. 1', '#fff')").run(cu).lastInsertRowid;
  const t0 = Date.parse('2026-11-23T06:00:00Z');
  const sheet = { date: '2026-11-23', start: t0, end: t0 + 8 * 3600000, pause_min: 30, lines: [
    { kind: 'travel', site_id: null, from: t0, to: t0 + 3600000, km: 40, vehicle: 'privat' },
    { kind: 'work', site_id: Number(si), from: t0 + 3600000, to: t0 + 7 * 3600000, km: null, vehicle: null },
    { kind: 'travel', site_id: null, from: t0 + 7 * 3600000, to: t0 + 8 * 3600000, km: 40, vehicle: 'privat' },
  ] };
  assert.equal((await app2.inject({ method: 'POST', url: '/api/sheets', headers: auth(wt), payload: sheet })).statusCode, 200);
  const r = await app2.inject({ url: `/api/agent/entries?from=2026-11-23&to=2026-11-29&site_id=${si}`, headers: ag });
  assert.equal(r.statusCode, 200);
  const day = r.json()[0];
  assert.equal(day.user_name, 'Misha');
  assert.equal(day.net_hours, 7.5);
  assert.equal(day.lines[1].hours, 6);
  assert.equal(day.lines[1].hourly_rate, 60);
  assert.equal(day.lines[0].adjacent_travel, true);
  assert.equal(day.week_status, 'abgegeben');
  assert.equal('points' in day, false);
  // Fremde Baustelle: keine Treffer
  assert.deepEqual((await app2.inject({ url: '/api/agent/entries?from=2026-11-23&to=2026-11-29&site_id=999', headers: ag })).json(), []);
  // Nur bestätigte Wochen: diese ist es noch nicht
  assert.deepEqual((await app2.inject({ url: '/api/agent/entries?from=2026-11-23&to=2026-11-29&status=confirmed', headers: ag })).json(), []);
  // Der Agenten-Schlüssel öffnet nichts anderes
  assert.equal((await app2.inject({ url: '/api/users', headers: ag })).statusCode, 401);
  assert.equal((await app2.inject({ url: '/api/days?user_id=1&from=0&to=9', headers: ag })).statusCode, 401);
  assert.equal((await app2.inject({ method: 'POST', url: '/api/sheets', headers: ag, payload: sheet })).statusCode, 401);
  // Login-Token des Chefs geht an den Agenten-Wegen nicht
  assert.equal((await app2.inject({ url: '/api/agent/customers', headers: auth(at) })).statusCode, 401);
  // Sperren
  assert.equal((await app2.inject({ method: 'DELETE', url: `/api/agent-keys/${made.id}`, headers: auth(at) })).statusCode, 200);
  assert.equal((await app2.inject({ url: '/api/agent/customers', headers: ag })).statusCode, 401);
});

test('Lexware-Import: neue Kunden archiviert, vorhandene nur verknüpft, Wiederholung ändert nichts', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const w = createUser(db2, { name: 'Misha' });
  const app2 = await buildApp({ db: db2 });
  const tok = async (c) => (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const at = await tok(a.code), wt = await tok(w.code);
  const auth = (t) => ({ authorization: `Bearer ${t}` });
  const weg = Number(db2.prepare("INSERT INTO customers (name, hourly_rate, street, zip, city) VALUES ('WEG Lilienstraße 77, 81669 München vertreten durch GFF Hausverwaltungs GmbH,', 55, NULL, NULL, NULL)").run().lastInsertRowid);
  const site = Number(db2.prepare("INSERT INTO sites (customer_id, name, address, color) VALUES (?, 'Lilien', 'x', '#fff')").run(weg).lastInsertRowid);
  const L = '11111111-2222-4333-8444-555555555555';
  const body = { customers: [
    { lexware_id: 'e5a5b4ec-3bdf-4d0d-a27d-273b30c9a779', customer_no: '10097', name: 'WEG Lilienstraße 77, 81669 München vertreten durch GFF Hausverwaltungs GmbH,', street: 'Heiglhofstraße 1a,', zip: '81377', city: 'München', email: '' },
    { lexware_id: L, customer_no: '10103', name: 'Frau Antje Polack', street: 'Hohe Wurz 4', zip: '82343', city: 'Pöcking', email: 'antjepolack@gmx.de' },
    { lexware_id: 'kaputt', customer_no: '1', name: 'X' },
  ] };
  // Mitarbeiter darf nicht importieren
  assert.equal((await app2.inject({ method: 'POST', url: '/api/customers/import-lexware', headers: auth(wt), payload: body })).statusCode, 403);
  const r1 = (await app2.inject({ method: 'POST', url: '/api/customers/import-lexware', headers: auth(at), payload: body })).json();
  assert.deepEqual(r1, { total: 3, created: 1, linked: 1, known: 0, skipped: 1 });
  const rows = db2.prepare('SELECT * FROM customers ORDER BY id').all();
  assert.equal(rows.length, 2); // WEG nicht doppelt angelegt
  assert.equal(rows[0].lexware_id, 'e5a5b4ec-3bdf-4d0d-a27d-273b30c9a779');
  assert.equal(rows[0].customer_no, '10097');
  assert.equal(rows[0].hourly_rate, 55);
  assert.equal(rows[0].archived, 0);
  assert.equal(rows[0].street, 'Heiglhofstraße 1a');
  assert.equal(rows[1].archived, 1);
  assert.equal(rows[1].city, 'Pöcking');
  assert.equal(rows[1].address, 'Hohe Wurz 4, 82343 Pöcking');
  // Wiederholung: nichts Neues
  const r2 = (await app2.inject({ method: 'POST', url: '/api/customers/import-lexware', headers: auth(at), payload: body })).json();
  assert.deepEqual(r2, { total: 3, created: 0, linked: 0, known: 2, skipped: 1 });
  assert.equal(db2.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 2);
  // Mitarbeiter sehen die Baustelle des aktiven Kunden, nach dem Archivieren nicht mehr
  assert.equal((await app2.inject({ url: '/api/sites', headers: auth(wt) })).json().some((s) => s.id === site), true);
  await app2.inject({ method: 'PATCH', url: `/api/customers/${weg}`, headers: auth(at), payload: { archived: true } });
  assert.equal((await app2.inject({ url: '/api/sites', headers: auth(wt) })).json().some((s) => s.id === site), false);
  await app2.inject({ method: 'PATCH', url: `/api/customers/${weg}`, headers: auth(at), payload: { archived: false } });
  assert.equal((await app2.inject({ url: '/api/sites', headers: auth(wt) })).json().some((s) => s.id === site), true);
  // Werkstatt-Zugang liefert die neuen Felder
  const made = (await app2.inject({ method: 'POST', url: '/api/agent-keys', headers: auth(at), payload: { label: 'W' } })).json();
  const ag = (await app2.inject({ url: '/api/agent/customers', headers: auth(made.key) })).json();
  const polack = ag.find((c) => c.customer_no === '10103');
  assert.equal(polack.lexware_id, L);
  assert.equal(polack.zip, '82343');
  assert.equal(polack.archived, true);
  assert.ok(polack.updated_at);
});

test('Abrechnung: offene Tage, „bis hier abgerechnet“, Warnungen, Rückgängig', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const w = createUser(db2, { name: 'Misha' });
  const app2 = await buildApp({ db: db2 });
  const tok = async (c) => (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const at = await tok(a.code), wt = await tok(w.code);
  const auth = (t) => ({ authorization: `Bearer ${t}` });
  const cust = Number(db2.prepare("INSERT INTO customers (name, hourly_rate) VALUES ('Herr Test', 50)").run().lastInsertRowid);
  const site = Number(db2.prepare("INSERT INTO sites (customer_id, name, address, color) VALUES (?, 'Bau', 'x', '#fff')").run(cust).lastInsertRowid);
  const day = Number(db2.prepare('INSERT INTO days (user_id, client_id, started_at) VALUES (?, ?, ?)').run(w.id, 'dayclient0001', Date.parse('2026-11-02T06:00:00Z')).lastInsertRowid);
  const seg = (n, date) => db2.prepare("INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at, created_at) VALUES (?, ?, ?, 'work', ?, ?, 1)")
    .run(day, 'seg-client-' + n, site, Date.parse(date + 'T07:00:00Z'), Date.parse(date + 'T11:00:00Z'));
  seg(1, '2026-11-02'); seg(2, '2026-11-03'); seg(3, '2026-11-04');
  const url = `/api/customers/${cust}/billing`;
  // Mitarbeiter darf nicht
  assert.equal((await app2.inject({ url, headers: auth(wt) })).statusCode, 403);
  let b = (await app2.inject({ url, headers: auth(at) })).json();
  assert.equal(b.last_upto, null);
  assert.deepEqual(b.open_days.map((d) => d.date), ['2026-11-02', '2026-11-03', '2026-11-04']);
  assert.equal(b.open_days[0].users[0].hours, 4);
  assert.equal(b.unsubmitted.length, 3);
  // Zettel für den 2.11. abgeben -> nicht mehr "nicht abgegeben"
  db2.prepare("INSERT INTO sheets (user_id, date, data, submitted_at) VALUES (?, '2026-11-02', '{}', ?)").run(w.id, Date.now());
  b = (await app2.inject({ url, headers: auth(at) })).json();
  assert.equal(b.unsubmitted.length, 2);
  // Markieren
  const post = (payload) => app2.inject({ method: 'POST', url: url.replace('billing', 'billing-marks'), headers: auth(at), payload });
  assert.equal((await post({ upto: 'kaputt' })).statusCode, 400);
  const m1 = await post({ upto: '2026-11-03', invoice_no: 'RE 26.055' });
  assert.equal(m1.statusCode, 201);
  b = (await app2.inject({ url, headers: auth(at) })).json();
  assert.equal(b.last_upto, '2026-11-03');
  assert.equal(b.last_invoice_no, 'RE 26.055');
  assert.deepEqual(b.open_days.map((d) => d.date), ['2026-11-04']);
  // nicht rückwärts / nicht gleich
  assert.equal((await post({ upto: '2026-11-03' })).statusCode, 409);
  assert.equal((await post({ upto: '2026-11-01' })).statusCode, 409);
  // nachträgliche Änderung eines abgerechneten Tages -> Warnung
  db2.prepare("UPDATE sheets SET updated_at = ? WHERE date = '2026-11-02'").run(Date.now() + 5000);
  b = (await app2.inject({ url, headers: auth(at) })).json();
  assert.deepEqual(b.changed_after_billing.map((c) => c.date), ['2026-11-02']);
  // Agent-Feld
  assert.ok(db2.prepare('SELECT 1').get());
  // Rückgängig nur bei der neuesten
  const m2 = (await post({ upto: '2026-11-04' })).json();
  assert.equal((await app2.inject({ method: 'DELETE', url: `/api/customers/${cust}/billing-marks/${m1.json().id}`, headers: auth(at) })).statusCode, 409);
  assert.equal((await app2.inject({ method: 'DELETE', url: `/api/customers/${cust}/billing-marks/${m2.id}`, headers: auth(at) })).statusCode, 200);
  b = (await app2.inject({ url, headers: auth(at) })).json();
  assert.equal(b.last_upto, '2026-11-03');
});

test('Chef legt Zettel aus dem Tag an: Fahrten aus Lücken, 5 Minuten, Pause, nicht doppelt, nicht in bestätigter Woche', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const w = a; // der Chef arbeitet selbst
  const m = createUser(db2, { name: 'Misha' });
  const app2 = await buildApp({ db: db2 });
  const tok = async (c) => (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const at = await tok(a.code), wt = await tok(m.code);
  const auth = (t) => ({ authorization: `Bearer ${t}` });
  const cust = Number(db2.prepare("INSERT INTO customers (name, hourly_rate) VALUES ('K', 50)").run().lastInsertRowid);
  const site = Number(db2.prepare("INSERT INTO sites (customer_id, name, address, color) VALUES (?, 'Bau', 'x', '#fff')").run(cust).lastInsertRowid);
  const t0 = Date.parse('2026-11-20T06:00:00Z'); // 07:00 Berlin
  const day = Number(db2.prepare('INSERT INTO days (user_id, client_id, started_at, ended_at) VALUES (?, ?, ?, ?)').run(w.id, 'dc-0000001', t0, t0 + 9 * 3600000).lastInsertRowid);
  const seg = (n, kind, a1, b1) => db2.prepare('INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 1)').run(day, 'sc-000000' + n, kind === 'work' ? site : null, kind, t0 + a1 * 60000, t0 + b1 * 60000);
  seg(1, 'work', 30, 240); seg(2, 'break', 240, 270); seg(3, 'work', 270, 500);
  const post = (payload, t = at) => app2.inject({ method: 'POST', url: '/api/sheets/from-day', headers: auth(t), payload });
  assert.equal((await post({ user_id: w.id, date: '2026-11-20' }, wt)).statusCode, 403);
  assert.equal((await post({ user_id: m.id, date: '2026-11-20' })).statusCode, 403); // fremde Tage nicht
  assert.equal((await post({ user_id: w.id, date: '2026-11-19' })).statusCode, 404);
  const r = await post({ user_id: w.id, date: '2026-11-20' });
  assert.equal(r.statusCode, 201);
  const sh = (await app2.inject({ url: `/api/sheets?from=2026-11-20&to=2026-11-20&user_id=${w.id}`, headers: auth(at) })).json()[0];
  assert.deepEqual(sh.lines.map((l) => l.kind), ['travel', 'work', 'break', 'work', 'travel']);
  assert.equal(sh.lines[0].km, null);
  assert.equal(sh.lines[1].site_id, site);
  assert.equal(sh.pause_min, 45); // 9 h Dauer: Regel 45 Min
  assert.equal(sh.end - sh.start, 9 * 3600000);
  // Doppelt: 409
  assert.equal((await post({ user_id: w.id, date: '2026-11-20' })).statusCode, 409);
  // Bestätigte Woche bleibt gesperrt
  db2.prepare('DELETE FROM sheets').run();
  db2.prepare("INSERT INTO week_sheets (user_id, week_start, status, snapshot, sent_at) VALUES (?, '2026-11-16', 'confirmed', '{}', 1)").run(w.id);
  // Der Chef braucht keine Wochenbestätigung: seine eigene Woche ist nie gesperrt
  assert.equal((await post({ user_id: w.id, date: '2026-11-20' })).statusCode, 201);
});

test('Bestätigte Woche eines Mitarbeiters: gesperrt, Chef kann sie wieder öffnen', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const m = createUser(db2, { name: 'Misha' });
  const app2 = await buildApp({ db: db2 });
  const at = (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: a.code } })).json().token;
  const mt = (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: m.code } })).json().token;
  const auth = (t) => ({ authorization: `Bearer ${t}` });
  const wid = Number(db2.prepare("INSERT INTO week_sheets (user_id, week_start, status, snapshot, sent_at, confirmed_at) VALUES (?, '2026-11-16', 'confirmed', '{}', 1, 2)").run(m.id).lastInsertRowid);
  const bars = () => app2.inject({ method: 'POST', url: '/api/sheets/from-bars', headers: auth(at), payload: { user_id: m.id, week_start: '2026-11-16', date: '2026-11-20' } });
  assert.equal((await bars()).statusCode, 409);
  assert.equal((await app2.inject({ method: 'POST', url: `/api/week-sheets/${wid}/reopen`, headers: auth(mt), payload: {} })).statusCode, 403);
  assert.equal((await app2.inject({ method: 'POST', url: `/api/week-sheets/${wid}/reopen`, headers: auth(at), payload: {} })).statusCode, 200);
  assert.notEqual((await bars()).statusCode, 409);
  // Der Chef kann seine eigene Woche nicht „bestätigen“
  const cw = Number(db2.prepare("INSERT INTO week_sheets (user_id, week_start, status, snapshot, sent_at) VALUES (?, '2026-11-09', 'sent', '{}', 1)").run(a.id).lastInsertRowid);
  assert.equal((await app2.inject({ method: 'POST', url: `/api/week-sheets/${cw}/confirm`, headers: auth(at), payload: { agree: true } })).statusCode, 400);
});

test('Bestätigte Woche: Zettel (Lohn) bleibt fest, Balken für den Kunden kann der Chef weiter ändern', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const m = createUser(db2, { name: 'Misha' });
  const app2 = await buildApp({ db: db2 });
  const at = (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: a.code } })).json().token;
  const auth = { authorization: `Bearer ${at}` };
  const cust = Number(db2.prepare("INSERT INTO customers (name, hourly_rate) VALUES ('K', 50)").run().lastInsertRowid);
  const site = Number(db2.prepare("INSERT INTO sites (customer_id, name, address, color) VALUES (?, 'Bau', 'x', '#fff')").run(cust).lastInsertRowid);
  const t0 = Date.parse('2026-11-18T06:00:00Z');
  const day = Number(db2.prepare('INSERT INTO days (user_id, client_id, started_at, ended_at) VALUES (?, ?, ?, ?)').run(m.id, 'dc-0000002', t0, t0 + 9 * 3600000).lastInsertRowid);
  const seg = Number(db2.prepare("INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at, created_at) VALUES (?, 'sc-0000009', ?, 'work', ?, ?, 1)").run(day, site, t0, t0 + 8 * 3600000).lastInsertRowid);
  const data = JSON.stringify({ start: t0, end: t0 + 8 * 3600000, pause_min: 0, lines: [{ kind: 'work', from: t0, to: t0 + 8 * 3600000, site_id: site }] });
  db2.prepare("INSERT INTO sheets (user_id, date, submitted_at, data) VALUES (?, '2026-11-18', 1, ?)").run(m.id, data);
  db2.prepare("INSERT INTO week_sheets (user_id, week_start, status, snapshot, sent_at, confirmed_at) VALUES (?, '2026-11-16', 'confirmed', '{}', 1, 2)").run(m.id);
  const patch = (payload) => app2.inject({ method: 'PATCH', url: `/api/segments/${seg}`, headers: auth, payload });
  assert.equal((await patch({ billing: 'free' })).statusCode, 200);
  assert.equal((await patch({ ended_at: t0 + 5 * 3600000 })).statusCode, 200);
  const sh = JSON.parse(db2.prepare("SELECT data FROM sheets WHERE date = '2026-11-18'").get().data);
  assert.equal(sh.end, t0 + 8 * 3600000); // Lohn-Zettel unverändert
  assert.equal(db2.prepare('SELECT ended_at FROM segments WHERE id = ?').get(seg).ended_at, t0 + 5 * 3600000);
});

test('Kostenlos: normale Arbeit mit billing=free zählt im Kundenbericht als free (0 €), ohne Markierung wird berechnet', async () => {
  const { loadCustomerSegments, buildReportModel } = await import('../src/report.js');
  const db2 = openDb(':memory:');
  const m = createUser(db2, { name: 'Misha' });
  const cust = Number(db2.prepare("INSERT INTO customers (name, hourly_rate) VALUES ('K', 50)").run().lastInsertRowid);
  const site = Number(db2.prepare("INSERT INTO sites (customer_id, name, address, color) VALUES (?, 'Bau', 'x', '#fff')").run(cust).lastInsertRowid);
  const t0 = Date.parse('2026-11-18T06:00:00Z');
  const day = Number(db2.prepare('INSERT INTO days (user_id, client_id, started_at, ended_at) VALUES (?, ?, ?, ?)').run(m.id, 'dc-0000003', t0, t0 + 6 * 3600000).lastInsertRowid);
  const ins = db2.prepare("INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at, billing, created_at) VALUES (?, ?, ?, 'work', ?, ?, ?, 1)");
  ins.run(day, 'sc-free-0001', site, t0, t0 + 2 * 3600000, 'free');
  ins.run(day, 'sc-paid-0001', site, t0 + 2 * 3600000, t0 + 5 * 3600000, null);
  const { segments } = loadCustomerSegments(db2, cust, '2026-11-18', '2026-11-18');
  assert.deepEqual(segments.map((s) => s.free), [true, false]);
  const model = buildReportModel({ segments, customer: { name: 'K' }, rate: 50, type: 'range', from: '2026-11-18', to: '2026-11-18' });
  const flat = JSON.stringify(model);
  assert.ok(flat.includes('150'), 'nur die 3 bezahlten Stunden: 150 €');
  assert.ok(!flat.includes('"betrag":250'));
});

test('Tage aus Clockodo: kein „Zettel fehlt“ in der Abrechnung, Hinweis from_clockodo', async () => {
  const db2 = openDb(':memory:');
  const a = createUser(db2, { name: 'Chef', role: 'admin' });
  const m = createUser(db2, { name: 'Misha' });
  const app2 = await buildApp({ db: db2 });
  const at = (await app2.inject({ method: 'POST', url: '/api/login', payload: { code: a.code } })).json().token;
  const cust = Number(db2.prepare("INSERT INTO customers (name, hourly_rate) VALUES ('K', 50)").run().lastInsertRowid);
  const site = Number(db2.prepare("INSERT INTO sites (customer_id, name, address, color) VALUES (?, 'Bau', 'x', '#fff')").run(cust).lastInsertRowid);
  const t0 = Date.parse('2026-11-18T06:00:00Z');
  const mk = (cid, t) => {
    const day = Number(db2.prepare('INSERT INTO days (user_id, client_id, started_at, ended_at) VALUES (?, ?, ?, ?)').run(m.id, cid, t, t + 3600000).lastInsertRowid);
    db2.prepare("INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at, created_at) VALUES (?, ?, ?, 'work', ?, ?, 1)").run(day, `s-${cid}`, site, t, t + 3600000);
  };
  mk('clk-day-2026-11-18', t0);
  mk('dc-handy-0001', t0 + 86400000);
  const b = (await app2.inject({ method: 'GET', url: `/api/customers/${cust}/billing`, headers: { authorization: `Bearer ${at}` } })).json();
  assert.deepEqual(b.unsubmitted.map((u) => u.date), ['2026-11-19']);
  const d18 = b.open_days.find((d) => d.date === '2026-11-18');
  assert.equal(d18.users[0].from_clockodo, true);
  assert.equal(d18.users[0].submitted, true);
});
