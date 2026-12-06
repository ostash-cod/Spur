// Prüft den schwarzen Rahmen in der Wochenansicht.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
let srv;
const ok = (cond, msg) => { console.log(cond ? 'OK  ' : 'FEHLER', msg); if (!cond) process.exitCode = 1; };
(async () => {
  fs.rmSync('/tmp/spur-e2e9', { recursive: true, force: true });
  srv = spawn('node', ['--no-warnings', require('node:path').join(__dirname, '..', 'server', 'src', 'index.js')], { env: { ...process.env, SPUR_DATA_DIR: '/tmp/spur-e2e9', PORT: '3120' }, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 1500));
  const base = 'http://127.0.0.1:3120';
  const code = fs.readFileSync('/tmp/spur-e2e9/erster-zugang.txt', 'utf8').match(/: ([A-Z0-9-]+)/)[1];
  const json = async (path, token, body, method = 'POST') => (await fetch(base + '/api' + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json();
  const login = async (c) => (await (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: c }) })).json()).token;
  const boss = await login(code);
  const w = await json('/users', boss, { name: 'Mykhaylo Yatsyshin' });
  const wt = await login(w.code);
  const w2 = await json('/users', boss, { name: 'Serhii Sokolik' });
  const site = await json('/sites', boss, { name: 'Lilienstraße 77' });
  const now = new Date();
  const d = (h, m) => new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m).getTime();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const r = await json('/sheets', wt, { date, start: d(7, 0), end: d(17, 0), pause_min: 30, lines: [
    { kind: 'travel', from: d(7, 0), to: d(7, 20), km: 14.5, vehicle: 'privat' },
    { kind: 'work', site_id: site.id, from: d(7, 20), to: d(16, 40) },
    { kind: 'travel', from: d(16, 40), to: d(17, 0), km: 14.5, vehicle: 'privat' } ] });
  ok(r.ok === true, 'Zettel abgegeben');
  await json('/segments', boss, { user_id: w.user.id, kind: 'work', site_id: site.id, started_at: d(7, 20), ended_at: d(16, 40) });
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + '/');
  await page.fill('#code', code); await page.click('#login-form button'); await page.waitForSelector('a[data-page=lohn]', { timeout: 8000 });
  // Kopieren
  await page.goto(base + `/#/woche/${w.user.id}/${date}`); await page.waitForSelector('.wblock', { timeout: 8000 });
  await page.click('.wblock'); await page.click('button:has-text("Kopieren")');
  await page.waitForSelector('text=Kopiert:');
  ok(true, 'Balken kopiert, Hinweis erscheint');
  await page.goto(base + `/#/woche/${w2.user.id}/${date}`); await page.waitForSelector('text=Kopiert:');
  const col = page.locator('.wcol').nth(((new Date()).getDay() + 6) % 7); const bx = await col.boundingBox();
  await page.mouse.click(bx.x + bx.width / 2, bx.y + 20);
  await page.waitForSelector('text=Kopiert von Mykhaylo');
  ok(true, 'Einfügen öffnet das Fenster mit den kopierten Werten');
  ok((await page.inputValue('dialog input[type=time] >> nth=0')) === '07:20', 'Von-Zeit 07:20 übernommen');
  await page.click('dialog button:text-is("Anlegen")'); await page.waitForTimeout(800);
  let days = await (await fetch(base + `/api/days?user_id=${w2.user.id}&from=${Date.now() - 86400000 * 8}&to=${Date.now() + 86400000}`, { headers: { Authorization: `Bearer ${boss}` } })).json();
  ok(days.length === 1 && days[0].segments.length === 1, 'Balken bei Serhii angelegt');
  // Tag übernehmen: Serhii löschen, dann über den Knopf zurückholen
  await fetch(base + `/api/segments/${days[0].segments[0].id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${boss}` } });
  await page.reload(); await page.waitForSelector('button:has-text("Tag vom Kollegen übernehmen")');
  await page.click('button:has-text("Tag vom Kollegen übernehmen")');
  await page.selectOption('dialog select >> nth=0', { label: 'Mykhaylo Yatsyshin' }); await page.selectOption('dialog select >> nth=2', date); await page.waitForSelector('dialog input[type=checkbox]');
  ok(await page.isVisible('text=Bei Serhii Sokolik ist der Tag leer'), 'Hinweis: Ziel ist leer');
  page.on('dialog', (dlg) => dlg.accept());
  await page.click('dialog button:text-is("Übernehmen")'); await page.waitForTimeout(800);
  days = await (await fetch(base + `/api/days?user_id=${w2.user.id}&from=${Date.now() - 86400000 * 8}&to=${Date.now() + 86400000}`, { headers: { Authorization: `Bearer ${boss}` } })).json();
  ok(days.some((x) => x.segments.some((sg) => sg.ended_at && !sg.deleted_at)), 'Tag vom Kollegen übernommen');
  ok(errors.length === 0, 'keine Fehler im Browser ' + errors.join('; '));
  await browser.close();
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => srv && srv.kill());
