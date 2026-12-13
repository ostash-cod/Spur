import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { buildApp } from '../src/app.js';

test('Wochenzettel: schicken, bestätigen, sperren, PDF, Rechte', async () => {
  const db = openDb(':memory:');
  const a = createUser(db, { name: 'Chef', role: 'admin' });
  const w = createUser(db, { name: 'Mitarbeiter' });
  const w2 = createUser(db, { name: 'Zweiter' });
  const app = await buildApp({ db });
  const tok = async (c) => (await app.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const [at, wt, w2t] = [await tok(a.code), await tok(w.code), await tok(w2.code)];
  const call = (m, u, t, p) => app.inject({ method: m, url: u, headers: { authorization: `Bearer ${t}` }, payload: p });
  const site = Number(db.prepare("INSERT INTO sites (name, color, kind) VALUES ('Lilienstraße', '#E91E63', 'baustelle')").run().lastInsertRowid);
  const t0 = Date.UTC(2026, 10, 9, 6, 0); // Montag 09.11.2026 07:00
  const sheet = (date, off = 0) => ({
    date, start: t0 + off, end: t0 + off + 9 * 3600000, pause_min: 30,
    lines: [{ kind: 'travel', from: t0 + off, to: t0 + off + 1800000, km: 10, vehicle: 'privat' }, { kind: 'work', site_id: site, from: t0 + off + 1800000, to: t0 + off + 9 * 3600000 }],
  });
  assert.equal((await call('POST', '/api/sheets', wt, sheet('2026-11-09'))).statusCode, 200);
  assert.equal((await call('POST', '/api/sheets', wt, sheet('2026-11-10', 86400000))).statusCode, 200);

  // Rechte und Prüfung
  assert.equal((await call('POST', '/api/week-sheets', wt, { user_id: w.id, week_start: '2026-11-09' })).statusCode, 403);
  assert.equal((await call('POST', '/api/week-sheets', at, { user_id: w.id, week_start: '2026-11-16' })).statusCode, 400, 'leere Woche');
  assert.equal((await call('POST', '/api/week-sheets', at, { user_id: w.id, week_start: 'x' })).statusCode, 400);

  // Chef korrigiert einen Zettel
  const list = (await call('GET', '/api/sheets?from=2026-11-09&to=2026-11-15', at)).json();
  assert.equal(list.length, 2);
  const mon = list.find((s) => s.date === '2026-11-09');
  assert.equal((await call('PUT', `/api/sheets/${mon.id}`, wt, { ...mon })).statusCode, 403);
  assert.equal((await call('PUT', `/api/sheets/${mon.id}`, at, { ...mon, pause_min: 45 })).statusCode, 200);

  // Schicken (Mittwoch im Wochenbereich zählt zur selben Woche)
  const sent = await call('POST', '/api/week-sheets', at, { user_id: w.id, week_start: '2026-11-11' });
  assert.equal(sent.statusCode, 200);
  const ws = sent.json();
  assert.equal(ws.status, 'sent');
  assert.equal(ws.week_start, '2026-11-09');
  assert.equal(ws.snapshot.days.length, 2);
  assert.equal(ws.snapshot.days[0].pause_min, 45);
  assert.equal(ws.snapshot.km_privat, 20);
  assert.equal(ws.snapshot.days[0].lines[1].site_name, 'Lilienstraße');

  // Sichtbarkeit
  assert.equal((await call('GET', '/api/week-sheets', wt)).json().length, 1);
  assert.equal((await call('GET', '/api/week-sheets', w2t)).json().length, 0);
  assert.equal((await call('POST', `/api/week-sheets/${ws.id}/confirm`, w2t, { agree: true })).statusCode, 404);

  // Ändert sich ein Tag nach dem Schicken, wird die Woche zurückgenommen
  assert.equal((await call('PUT', `/api/sheets/${mon.id}`, at, { ...mon, pause_min: 30 })).statusCode, 200);
  assert.equal((await call('GET', '/api/week-sheets', at)).json().length, 0);
  const again = (await call('POST', '/api/week-sheets', at, { user_id: w.id, week_start: '2026-11-09' })).json();

  // „Etwas stimmt nicht“
  assert.equal((await call('POST', `/api/week-sheets/${again.id}/reject`, wt, { note: '' })).statusCode, 400);
  const rej = (await call('POST', `/api/week-sheets/${again.id}/reject`, wt, { note: 'Dienstag war ich länger' })).json();
  assert.equal(rej.status, 'rejected');
  assert.equal(rej.reject_note, 'Dienstag war ich länger');
  const re = (await call('POST', '/api/week-sheets', at, { user_id: w.id, week_start: '2026-11-09' })).json();
  assert.equal(re.status, 'sent');
  assert.equal(re.reject_note, null);

  // Bestätigen
  assert.equal((await call('POST', `/api/week-sheets/${re.id}/confirm`, wt, {})).statusCode, 400);
  const before = Date.now();
  const conf = (await call('POST', `/api/week-sheets/${re.id}/confirm`, wt, { agree: true })).json();
  assert.equal(conf.status, 'confirmed');
  assert.ok(conf.confirmed_at >= before);

  // Gesperrt
  assert.equal((await call('POST', '/api/sheets', wt, sheet('2026-11-09'))).statusCode, 409);
  assert.equal((await call('PUT', `/api/sheets/${mon.id}`, at, { ...mon, pause_min: 10 })).statusCode, 409);
  assert.equal((await call('POST', '/api/week-sheets', at, { user_id: w.id, week_start: '2026-11-09' })).statusCode, 409);
  assert.equal((await call('POST', `/api/week-sheets/${re.id}/reject`, wt, { note: 'doch nicht' })).statusCode, 409);
  assert.equal((await call('POST', `/api/week-sheets/${re.id}/confirm`, wt, { agree: true })).statusCode, 409);
  // andere Woche bleibt frei
  assert.equal((await call('POST', '/api/sheets', wt, sheet('2026-11-16', 7 * 86400000))).statusCode, 200);

  // PDF
  const pdf = await call('GET', `/api/week-sheets/${re.id}/pdf`, wt);
  assert.equal(pdf.statusCode, 200);
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.equal(pdf.rawPayload.subarray(0, 4).toString(), '%PDF');
  assert.equal((await call('GET', `/api/week-sheets/${re.id}/pdf`, w2t)).statusCode, 404);

  // Sicherung: nur Chef, echte SQLite-Datei
  assert.equal((await call('GET', '/api/backup', wt)).statusCode, 403);
  const bk = await call('GET', '/api/backup', at);
  assert.equal(bk.statusCode, 200);
  assert.equal(bk.rawPayload.subarray(0, 15).toString(), 'SQLite format 3');
});

test('Wochenzettel: Chef trägt Tag nach und löscht Tag, nur in unbestätigter Woche', async () => {
  const db = openDb(':memory:');
  const a = createUser(db, { name: 'Chef', role: 'admin' });
  const w = createUser(db, { name: 'Mitarbeiter' });
  const app = await buildApp({ db });
  const tok = async (c) => (await app.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const [at, wt] = [await tok(a.code), await tok(w.code)];
  const call = (m, u, t, p) => app.inject({ method: m, url: u, headers: { authorization: `Bearer ${t}` }, payload: p });
  const site = Number(db.prepare("INSERT INTO sites (name, color, kind) VALUES ('Lilienstraße', '#E91E63', 'baustelle')").run().lastInsertRowid);
  const t0 = Date.UTC(2026, 10, 9, 6, 0);
  const day = (date, off) => ({ user_id: w.id, date, start: t0 + off, end: t0 + off + 9 * 3600000, pause_min: 45, lines: [{ kind: 'work', site_id: site, from: t0 + off, to: t0 + off + 9 * 3600000 }] });
  // Mitarbeiter darf das nicht
  assert.equal((await call('POST', '/api/sheets/add-day', wt, day('2026-11-09', 0))).statusCode, 403);
  assert.equal((await call('POST', '/api/sheets/add-day', at, day('2026-11-09', 0))).statusCode, 201);
  assert.equal((await call('POST', '/api/sheets/add-day', at, day('2026-11-09', 0))).statusCode, 409, 'schon vorhanden');
  assert.equal((await call('POST', '/api/sheets/add-day', at, day('2026-11-10', 86400000))).statusCode, 201);
  const list = (await call('GET', `/api/sheets?from=2026-11-09&to=2026-11-15&user_id=${w.id}`, at)).json();
  assert.equal(list.length, 2);
  assert.equal(list[0].by_boss, true);
  // Chef korrigiert: Markierung bleibt
  assert.equal((await call('PUT', `/api/sheets/${list[0].id}`, at, { ...list[0], pause_min: 30 })).statusCode, 200);
  assert.equal((await call('GET', `/api/sheets?from=2026-11-09&to=2026-11-09`, at)).json()[0].by_boss, true);
  // Woche schicken: Wochenzettel zeigt die Markierung
  const sent = await call('POST', '/api/week-sheets', at, { user_id: w.id, week_start: '2026-11-09' });
  assert.equal(sent.statusCode, 200);
  assert.equal(sent.json().snapshot.days[0].by_boss, true);
  // Tag löschen nimmt die geschickte Woche zurück (muss neu geschickt werden)
  assert.equal((await call('DELETE', `/api/sheets/${list[1].id}`, wt)).statusCode, 403);
  assert.equal((await call('DELETE', `/api/sheets/${list[1].id}`, at)).statusCode, 200);
  assert.equal((await call('GET', `/api/week-sheets?user_id=${w.id}`, at)).json().length, 0);
  const sent2 = await call('POST', '/api/week-sheets', at, { user_id: w.id, week_start: '2026-11-09' });
  assert.equal(sent2.json().snapshot.days.length, 1);
  // Bestätigt = gesperrt: nachtragen und löschen gehen nicht mehr
  assert.equal((await call('POST', `/api/week-sheets/${sent2.json().id}/confirm`, wt, { agree: true })).statusCode, 200);
  assert.equal((await call('POST', '/api/sheets/add-day', at, day('2026-11-11', 2 * 86400000))).statusCode, 409);
  assert.equal((await call('DELETE', `/api/sheets/${list[0].id}`, at)).statusCode, 409);
  // PDF enthält den Hinweis
  const pdf = await call('GET', `/api/week-sheets/${sent2.json().id}/pdf`, at);
  assert.equal(pdf.statusCode, 200);
});


test('Chef legt einen Balken an (Klick in der Wochenansicht)', async () => {
  const db = openDb(':memory:');
  const a = createUser(db, { name: 'Chef', role: 'admin' });
  const w = createUser(db, { name: 'Mitarbeiter' });
  const app = await buildApp({ db });
  const tok = async (c) => (await app.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const [at, wt] = [await tok(a.code), await tok(w.code)];
  const call = (m, u, t, p) => app.inject({ method: m, url: u, headers: { authorization: `Bearer ${t}` }, payload: p });
  const site = Number(db.prepare("INSERT INTO sites (name, color, kind) VALUES ('Lilienstraße', '#E91E63', 'baustelle')").run().lastInsertRowid);
  const t0 = Date.UTC(2026, 10, 11, 7, 0); // Mittwoch 08:00 Ortszeit
  const body = { user_id: w.id, kind: 'work', site_id: site, started_at: t0, ended_at: t0 + 4 * 3600000 };
  assert.equal((await call('POST', '/api/segments', wt, body)).statusCode, 403);
  assert.equal((await call('POST', '/api/segments', at, { ...body, site_id: 9999 })).statusCode, 400);
  assert.equal((await call('POST', '/api/segments', at, { ...body, ended_at: body.started_at })).statusCode, 400);
  const ok = await call('POST', '/api/segments', at, body);
  assert.equal(ok.statusCode, 201);
  // zweiter Balken am selben Tag: gleicher Tag, kein Überschneiden
  assert.equal((await call('POST', '/api/segments', at, { ...body, started_at: t0 + 3600000, ended_at: t0 + 2 * 3600000 })).statusCode, 409);
  const ok2 = await call('POST', '/api/segments', at, { ...body, started_at: t0 + 5 * 3600000, ended_at: t0 + 8 * 3600000 });
  assert.equal(ok2.statusCode, 201);
  assert.equal(ok2.json().day_id, ok.json().day_id);
  const day = db.prepare('SELECT * FROM days WHERE id = ?').get(ok.json().day_id);
  assert.equal(day.started_at, t0);
  assert.equal(day.ended_at, t0 + 8 * 3600000);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM segments WHERE day_id = ?').get(day.id).c, 2);
  // der Zettel wird nicht angelegt und nicht verändert
  assert.equal(db.prepare('SELECT COUNT(*) c FROM sheets').get().c, 0);
});

test('Wochenzettel aus den Balken: Rahmen ab 07:00, Pause nach Regel, bestehende Zettel bleiben', async () => {
  const db = openDb(':memory:');
  const a = createUser(db, { name: 'Chef', role: 'admin' });
  const w = createUser(db, { name: 'Mitarbeiter' });
  const app = await buildApp({ db });
  const tok = async (c) => (await app.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const [at, wt] = [await tok(a.code), await tok(w.code)];
  const call = (m, u, t, p) => app.inject({ method: m, url: u, headers: { authorization: `Bearer ${t}` }, payload: p });
  const site = Number(db.prepare("INSERT INTO sites (name, color, kind) VALUES ('Lilienstraße', '#E91E63', 'baustelle')").run().lastInsertRowid);
  const t0 = Date.UTC(2026, 10, 11, 6, 20); // Mittwoch 07:20 Ortszeit
  await call('POST', '/api/segments', at, { user_id: w.id, kind: 'work', site_id: site, started_at: t0, ended_at: t0 + 9 * 3600000 });
  assert.equal((await call('POST', '/api/sheets/from-bars', wt, { user_id: w.id, week_start: '2026-11-09' })).statusCode, 403);
  const r = await call('POST', '/api/sheets/from-bars', at, { user_id: w.id, week_start: '2026-11-11' });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.json().made, ['2026-11-11']);
  const sh = JSON.parse(db.prepare('SELECT data FROM sheets').get().data);
  assert.equal(sh.start, Date.UTC(2026, 10, 11, 6, 0)); // 07:00 Ortszeit
  assert.equal(sh.end, t0 + 9 * 3600000);
  assert.equal(sh.pause_min, 45); // 9:30 Std
  // zweiter Aufruf ändert nichts
  const r2 = await call('POST', '/api/sheets/from-bars', at, { user_id: w.id, week_start: '2026-11-09' });
  assert.deepEqual(r2.json().kept, ['2026-11-11']);
  assert.deepEqual(r2.json().made, []);
});

test('Mitarbeiter gibt Tag später ab, den der Chef gemacht hat: Chef wählt', async () => {
  const db = openDb(':memory:');
  const a = createUser(db, { name: 'Chef', role: 'admin' });
  const w = createUser(db, { name: 'Mitarbeiter' });
  const app = await buildApp({ db });
  const tok = async (c) => (await app.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const [at, wt] = [await tok(a.code), await tok(w.code)];
  const call = (m, u, t, p) => app.inject({ method: m, url: u, headers: { authorization: `Bearer ${t}` }, payload: p });
  const s0 = Date.UTC(2026, 10, 11, 6, 0);
  const body = (end) => ({ date: '2026-11-11', start: s0, end, pause_min: 30, lines: [{ kind: 'work', site_id: null, from: s0, to: end }] });
  assert.equal((await call('POST', '/api/sheets/add-day', at, { user_id: w.id, ...body(s0 + 8 * 3600000) })).statusCode, 201);
  const r = await call('POST', '/api/sheets', wt, body(s0 + 9 * 3600000));
  assert.equal(r.json().pending, true);
  const list = (await call('GET', '/api/sheets?from=2026-11-11&to=2026-11-11&user_id=' + w.id, at)).json();
  assert.equal(list[0].end, s0 + 8 * 3600000); // Chef-Fassung bleibt
  assert.equal(list[0].employee_version.end, s0 + 9 * 3600000);
  // Woche schicken geht erst nach der Wahl
  assert.equal((await call('POST', '/api/week-sheets', at, { user_id: w.id, week_start: '2026-11-09' })).statusCode, 409);
  assert.equal((await call('POST', `/api/sheets/${list[0].id}/resolve`, wt, { take: 'employee' })).statusCode, 403);
  assert.equal((await call('POST', `/api/sheets/${list[0].id}/resolve`, at, { take: 'employee' })).statusCode, 200);
  const after = (await call('GET', '/api/sheets?from=2026-11-11&to=2026-11-11&user_id=' + w.id, at)).json()[0];
  assert.equal(after.end, s0 + 9 * 3600000);
  assert.equal(after.employee_version, undefined);
  assert.equal(after.by_boss, undefined);
  assert.equal((await call('POST', '/api/week-sheets', at, { user_id: w.id, week_start: '2026-11-09' })).statusCode, 200);
});

test('Zettel für einen Tag aus den Balken, mit eigenem Beginn und Ende (Klick auf den gestrichelten Rahmen)', async () => {
  const db = openDb(':memory:');
  const a = createUser(db, { name: 'Chef', role: 'admin' });
  const w = createUser(db, { name: 'Mitarbeiter' });
  const app = await buildApp({ db });
  const tok = async (c) => (await app.inject({ method: 'POST', url: '/api/login', payload: { code: c } })).json().token;
  const at = await tok(a.code);
  const call = (m, u, t, p) => app.inject({ method: m, url: u, headers: { authorization: `Bearer ${t}` }, payload: p });
  const site = Number(db.prepare("INSERT INTO sites (name, color, kind) VALUES ('Lilienstraße', '#E91E63', 'baustelle')").run().lastInsertRowid);
  const t0 = Date.UTC(2026, 10, 11, 6, 20);
  await call('POST', '/api/segments', at, { user_id: w.id, kind: 'work', site_id: site, started_at: t0, ended_at: t0 + 9 * 3600000 });
  await call('POST', '/api/segments', at, { user_id: w.id, kind: 'work', site_id: site, started_at: t0 + 24 * 3600000, ended_at: t0 + 33 * 3600000 });
  const r = await call('POST', '/api/sheets/from-bars', at, { user_id: w.id, week_start: '2026-11-09', date: '2026-11-11', start: Date.UTC(2026, 10, 11, 6, 30), end: Date.UTC(2026, 10, 11, 14, 0) });
  assert.deepEqual(r.json().made, ['2026-11-11']); // nur dieser Tag
  const sh = JSON.parse(db.prepare('SELECT data FROM sheets').get().data);
  assert.equal(sh.start, Date.UTC(2026, 10, 11, 6, 30));
  assert.equal(sh.end, Date.UTC(2026, 10, 11, 14, 0));
  assert.equal(db.prepare('SELECT COUNT(*) c FROM sheets').get().c, 1);
});

test('Abgegebener Tag zählt ab 07:00; Abschnitte und Kilometer bleiben, späterer Beginn bleibt', async () => {
  const db = openDb(':memory:');
  const w = createUser(db, { name: 'Mitarbeiter' });
  const app = await buildApp({ db });
  const t = (await app.inject({ method: 'POST', url: '/api/login', payload: { code: w.code } })).json().token;
  const at = (day, h, m) => Date.UTC(2026, 10, day, h - 1, m); // Ortszeit im November
  const send = async (day, start, end, pause_min) => {
    const date = `2026-11-${day}`;
    const lines = [{ kind: 'travel', site_id: null, from: start, to: start + 1800000, km: 20, vehicle: 'privat' }];
    const r = await app.inject({ method: 'POST', url: '/api/sheets', headers: { authorization: `Bearer ${t}` }, payload: { date, start, end, pause_min, lines } });
    assert.equal(r.statusCode, 200);
    return JSON.parse(db.prepare('SELECT data FROM sheets WHERE date = ?').get(date).data);
  };
  const a = await send(16, at(16, 6, 15), at(16, 16, 10), 45);
  assert.equal(a.start, at(16, 7, 0));
  assert.equal(a.lines[0].from, at(16, 6, 15));
  assert.equal(a.lines[0].km, 20);
  assert.equal(a.pause_min, 45);
  assert.equal((await send(17, at(17, 6, 20), at(17, 14, 20), 45)).pause_min, 30); // 8:00 -> 7:20, unter 7,5 h
  assert.equal((await send(18, at(18, 9, 0), at(18, 15, 0), 30)).start, at(18, 9, 0));
  assert.equal((await send(19, at(19, 4, 0), at(19, 12, 0), 45)).start, at(19, 4, 0));
});
