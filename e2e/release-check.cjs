// Prüft im Browser: Haken bleiben beim Kundenwechsel, Freigeben, Archiv, Rechnungsnummer, Zurückziehen.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
let srv;
const ok = (cond, msg) => { console.log(cond ? 'OK  ' : 'FEHLER', msg); if (!cond) process.exitCode = 1; };
(async () => {
  fs.rmSync('/tmp/spur-e2e6', { recursive: true, force: true });
  srv = spawn('node', ['--no-warnings', require('node:path').join(__dirname, '..', 'server', 'src', 'index.js')], { env: { ...process.env, SPUR_DATA_DIR: '/tmp/spur-e2e6', PORT: '3117' }, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 1500));
  const base = 'http://127.0.0.1:3117';
  const code = fs.readFileSync('/tmp/spur-e2e6/erster-zugang.txt', 'utf8').match(/: ([A-Z0-9-]+)/)[1];
  const post = async (path, token, body) => (await fetch(base + '/api' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json();
  const login = async (c) => (await (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: c }) })).json()).token;
  const boss = await login(code);
  const w = await post('/users', boss, { name: 'Mykhaylo Yatsyshin' });
  const wt = await login(w.code);
  const c1 = await post('/customers', boss, { name: 'Kunde Eins', address: 'Lilienstraße 77, 82343 Pöcking', hourly_rate: 55 });
  const c2 = await post('/customers', boss, { name: 'Kunde Zwei', address: 'Rosenweg 2, 82319 Starnberg', hourly_rate: 60 });
  const site = await post('/sites', boss, { name: 'Lilienstraße 77', customer_id: c1.id });
  const day = await post('/days', wt, { client_id: 'day-e2e-r1', started_at: Date.UTC(2026, 4, 26, 5, 0), ended_at: Date.UTC(2026, 4, 26, 14, 0) });
  await post(`/days/${day.id}/segments`, wt, { segments: [{ client_id: 'seg-e2e-r1', site_id: site.id, kind: 'work', started_at: Date.UTC(2026, 4, 26, 5, 0), ended_at: Date.UTC(2026, 4, 26, 14, 0) }] });

  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 1100 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'RE-2026-77' : undefined));
  await page.goto(base + '/');
  await page.fill('#code', code); await page.click('#login-form button'); await page.waitForSelector('table');
  await page.click('a[data-page=berichte]'); await page.waitForSelector('#rb-kunde');

  // Haken bleiben beim Kundenwechsel
  await page.selectOption('#rb-kunde', { label: 'Kunde Eins' });
  const travel = page.locator('label:has-text("Anfahrten mitberechnen") input');
  await travel.check();
  await page.selectOption('#rb-kunde', { label: 'Kunde Zwei' });
  ok(await travel.isChecked(), 'Haken „Anfahrten“ bleibt nach Kundenwechsel');
  await page.selectOption('#rb-kunde', { label: 'Kunde Eins' });
  // Anfahrt pro Tag: Liste erscheint, Haken weg wird mitgeschickt
  await page.waitForSelector('.travel-days label:has-text("26.05.2026")');
  ok(await page.locator('.travel-days input:checked').count() === 1, 'Tag mit Anfahrt ist angehakt');
  await page.locator('.travel-days input').uncheck();
  const [pv] = await Promise.all([page.waitForRequest((r) => r.url().includes('/api/reports/customer')), page.click('text=Vorschau')]);
  ok(JSON.parse(pv.postData()).options.travel_skip.includes('2026-05-26'), 'Tag ohne Haken geht als „travel_skip“ an den Server');
  await page.selectOption('#rb-kunde', { label: 'Kunde Zwei' });
  await page.waitForTimeout(700);
  ok(await page.locator('.travel-days').isHidden(), 'Anderer Kunde ohne Arbeit: keine Tage-Liste');
  await page.selectOption('#rb-kunde', { label: 'Kunde Eins' });
  await travel.uncheck();

  // Freigeben
  ok(await page.locator('text=Noch kein Zettel freigegeben.').isVisible(), 'Archiv anfangs leer');
  await page.click('button:has-text("Freigeben")');
  await page.waitForSelector('text=Zettel freigeben?');
  await page.click('button:has-text("Ja, freigeben")');
  await page.waitForSelector('text=/Freigegeben als SN-\\d{4}-0001/');
  ok(await page.locator('tbody tr:has-text("Kunde Eins"):has-text("freigegeben")').count() === 1, 'Archiv zeigt den Zettel als „freigegeben“');
  await page.waitForTimeout(500);
  ok((await page.inputValue('#rb-von')) === '', 'Zeitraum ist danach nicht mehr offen');

  // Rechnungsnummer
  await page.click('button:has-text("Rechnungsnummer eintragen")');
  await page.waitForSelector('tbody tr:has-text("RE-2026-77")');
  ok(await page.locator('tbody tr:has-text("abgerechnet")').count() === 1, 'Status „abgerechnet“ mit Rechnungsnummer');
  ok(await page.locator('button:has-text("Zurückziehen")').count() === 0, 'abgerechneter Zettel nicht mehr zurückziehbar');
  ok(errors.length === 0, 'keine Fehler im Browser: ' + errors.join('; '));
  await page.screenshot({ path: '/tmp/release-check.png', fullPage: true });
  await browser.close();
  srv.kill();
})().catch((e) => { console.error(e); process.exitCode = 1; srv?.kill(); });
