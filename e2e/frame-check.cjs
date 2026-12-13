// Prüft den schwarzen Rahmen in der Wochenansicht.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
let srv;
const ok = (cond, msg) => { console.log(cond ? 'OK  ' : 'FEHLER', msg); if (!cond) process.exitCode = 1; };
(async () => {
  fs.rmSync('/tmp/spur-e2e8', { recursive: true, force: true });
  srv = spawn('node', ['--no-warnings', require('node:path').join(__dirname, '..', 'server', 'src', 'index.js')], { env: { ...process.env, SPUR_DATA_DIR: '/tmp/spur-e2e8', PORT: '3119' }, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 1500));
  const base = 'http://127.0.0.1:3119';
  const code = fs.readFileSync('/tmp/spur-e2e8/erster-zugang.txt', 'utf8').match(/: ([A-Z0-9-]+)/)[1];
  const json = async (path, token, body, method = 'POST') => (await fetch(base + '/api' + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json();
  const login = async (c) => (await (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: c }) })).json()).token;
  const boss = await login(code);
  const w = await json('/users', boss, { name: 'Mykhaylo Yatsyshin' });
  const wt = await login(w.code);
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
  await page.goto(base + `/#/woche/${w.user.id}/${date}`); await page.waitForSelector('.wframe', { timeout: 8000 });
  ok((await page.locator('.wframe:not(.prev)').count()) === 1, 'schwarzer Rahmen für den Tag mit Zettel');
  ok((await page.textContent('.wframe-t')) === '07:00' && (await page.textContent('.wframe-b')) === '17:00', 'Rahmen 07:00 bis 17:00');
  const hd = page.locator('.wframe-grip').last(); const bb = await hd.boundingBox();
  await page.mouse.move(bb.x + bb.width / 2, bb.y + 6); await page.mouse.down(); await page.mouse.move(bb.x + bb.width / 2, bb.y + 6 - 60); await page.mouse.up();
  await page.waitForTimeout(800);
  const sh = (await (await fetch(base + `/api/sheets?from=${date}&to=${date}&user_id=${w.user.id}`, { headers: { Authorization: `Bearer ${boss}` } })).json())[0];
  ok(sh.end < d(17, 0) && sh.end % 300000 === 0, 'Ziehen am unteren Rand ändert das Ende des Zettels: ' + new Date(sh.end).toTimeString().slice(0, 5));
  // Zettel löschen: Rahmen wird gestrichelt, Knopf "Zettel anlegen" macht ihn wieder
  await fetch(base + `/api/sheets/${sh.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${boss}` } });
  await page.reload(); await page.waitForSelector('.wframe.prev');
  await page.click('.wframe-make'); await page.waitForTimeout(800);
  const sh2 = (await (await fetch(base + `/api/sheets?from=${date}&to=${date}&user_id=${w.user.id}`, { headers: { Authorization: `Bearer ${boss}` } })).json())[0];
  ok(!!sh2 && (await page.locator('.wframe:not(.prev)').count()) === 1, 'Klick auf "Zettel anlegen" macht aus der Vorschau einen Zettel');
  // Griff kurz anfassen ohne Änderung: Rahmen darf nicht gelb bleiben
  const g = await page.locator('.wframe-grip').last().boundingBox();
  await page.mouse.move(g.x + g.width / 2, g.y + 6); await page.mouse.down(); await page.mouse.move(g.x + g.width / 2, g.y + 8); await page.mouse.up();
  await page.waitForTimeout(500);
  ok((await page.locator('.wframe.snapped').count()) === 0, 'Rahmen bleibt nach dem Loslassen nicht gelb');
  await page.keyboard.press('Escape'); await page.waitForTimeout(300); // kurzes Anfassen = Klick, öffnet das Fenster
  // Klick auf die Uhrzeit am Rahmen: Fenster, Zeit eintippen, Enter speichert
  const zettel = async () => (await (await fetch(base + `/api/sheets?from=${date}&to=${date}&user_id=${w.user.id}`, { headers: { Authorization: `Bearer ${boss}` } })).json())[0];
  await page.click('.wframe-b'); await page.waitForSelector('dialog[open] input[type=time]');
  ok((await page.locator('dialog[open]').count()) === 1, 'Klick auf die Uhrzeit öffnet nur das Zeit-Fenster');
  await page.keyboard.type('1550'); await page.keyboard.press('Enter'); await page.waitForTimeout(800);
  ok((await zettel()).end === d(15, 50), 'Eintippen 15:50 und Enter speichert: ' + new Date((await zettel()).end).toTimeString().slice(0, 5));
  await page.locator('.wframe-side.left').click(); await page.waitForSelector('dialog[open] input[type=time]');
  await page.locator('dialog[open] input[type=time]').last().fill('15:00'); await page.keyboard.press('Enter'); await page.waitForTimeout(800);
  ok((await zettel()).end === d(15, 0), 'Klick auf den linken Rand, 15:00, Enter');
  await page.locator('.wframe-grip').first().click(); await page.waitForSelector('dialog[open] input[type=time]');
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  ok((await zettel()).start === d(7, 0) && (await page.locator('dialog[open]').count()) === 0, 'Klick auf den Griff öffnet das Fenster, Esc ändert nichts');
  ok(errors.length === 0, 'keine Fehler im Browser ' + errors.join('; '));
  await browser.close();
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => srv && srv.kill());
