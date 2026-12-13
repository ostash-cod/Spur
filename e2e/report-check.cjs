// Prüft die Seite „Berichte“ im Browser: Kunde wählen, Zeitraum, Vorschau und PDF-Download.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
let srv;
const ok = (cond, msg) => { console.log(cond ? 'OK  ' : 'FEHLER', msg); if (!cond) process.exitCode = 1; };
(async () => {
  fs.rmSync('/tmp/spur-e2e5', { recursive: true, force: true });
  srv = spawn('node', ['--no-warnings', require('node:path').join(__dirname, '..', 'server', 'src', 'index.js')], { env: { ...process.env, SPUR_DATA_DIR: '/tmp/spur-e2e5', PORT: '3116' }, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 1500));
  const base = 'http://127.0.0.1:3116';
  const code = fs.readFileSync('/tmp/spur-e2e5/erster-zugang.txt', 'utf8').match(/: ([A-Z0-9-]+)/)[1];
  const call = async (path, token, body, method = 'POST') => (await fetch(base + '/api' + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json();
  const boss = (await (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) })).json()).token;
  const w = await call('/users', boss, { name: 'Mykhaylo Yatsyshin' });
  const wt = (await (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: w.code }) })).json()).token;
  const cust = await call('/customers', boss, { name: 'SN 26055', address: 'Lilienstraße 77, 82343 Pöcking', hourly_rate: 55 });
  const site = await call('/sites', boss, { name: 'Lilienstraße 77', customer_id: cust.id });
  await call('/customers', boss, { name: 'Ohne Satz' });
  const day = await call('/days', wt, { client_id: 'day-e2e-0001', started_at: Date.UTC(2026, 4, 26, 5, 0), ended_at: Date.UTC(2026, 4, 26, 14, 0) });
  await call(`/days/${day.id}/segments`, wt, { segments: [{ client_id: 'seg-e2e-0001', site_id: site.id, kind: 'work', started_at: Date.UTC(2026, 4, 26, 5, 0), ended_at: Date.UTC(2026, 4, 26, 14, 0) }] });

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + '/');
  await page.fill('#code', code); await page.click('#login-form button'); await page.waitForSelector('table');
  await page.click('a[data-page=berichte]'); await page.waitForSelector('#rb-kunde');
  ok((await page.textContent('#rb-kunde')).includes('SN 26055'), 'Kunde steht in der Auswahl');
  ok((await page.inputValue('#rb-kunde')) === '' && (await page.inputValue('#rb-typ')) === 'open', 'Beim Öffnen: Kunde leer, „Noch nicht abgerechnet“');
  await page.click('text=Vorschau');
  await page.waitForSelector('text=Bitte zuerst einen Kunden wählen.');
  ok(await page.locator('iframe').isHidden(), 'ohne Kunde keine Vorschau');
  // Kunde ohne Stundensatz: Warnung, Satz direkt eintragen
  ok(await page.locator('.missingbox').isHidden(), 'ohne Kunde keine Satz-Warnung');
  await page.selectOption('#rb-kunde', { label: 'Ohne Satz' });
  ok(await page.locator('.missingbox').isVisible(), 'Stundensatz fehlt wird gezeigt');
  await page.fill('#rb-satz', '48,5'); await page.click('.missingbox button');
  await page.waitForSelector('text=gespeichert');
  ok(await page.locator('.missingbox').isHidden(), 'nach dem Speichern ist die Warnung weg');
  // „Noch nicht abgerechnet“ beim Kunden mit Arbeit: Zeitraum kommt von selbst, sofort Vorschau
  await page.selectOption('#rb-kunde', { label: 'SN 26055' });
  const [op] = await Promise.all([page.waitForResponse((r) => r.url().includes('/api/reports/customer')), page.click('text=Vorschau')]);
  const ob = JSON.parse(op.request().postData());
  ok(op.status() === 200 && ob.from === '2026-05-26' && ob.to === '2026-05-26' && ob.options.round_minutes === 5, 'Offener Zeitraum 26.05., auf 5 Minuten');
  // Kunde ohne Arbeit: kein alter Zeitraum, keine Vorschau
  await page.selectOption('#rb-kunde', { label: 'Ohne Satz' });
  await page.waitForTimeout(800);
  ok((await page.inputValue('#rb-von')) === '' && (await page.locator('iframe').isHidden()), 'nichts offen: Zeitraum leer, alte Vorschau weg');
  await page.selectOption('#rb-kunde', { label: 'SN 26055' });
  await page.selectOption('#rb-typ', 'range');
  await page.waitForTimeout(600);
  if (await page.locator('button:has-text("Vorschau schließen")').isVisible()) await page.click('button:has-text("Vorschau schließen")');

  await page.fill('#rb-von', '2026-05-26'); await page.fill('#rb-bis', '2026-05-31');
  const [res] = await Promise.all([page.waitForResponse((r) => r.url().includes('/api/reports/customer')), page.click('text=Vorschau')]);
  ok(res.status() === 200 && res.headers()['content-type'] === 'application/pdf', 'Vorschau liefert ein PDF');
  const sent = JSON.parse(res.request().postData()).options;
  ok(sent.head_site === true && sent.head_customer === true, 'Kopf: Baustelle und Kunde standardmäßig an');
  ok(await page.isVisible('label:has-text("Baustelle im Kopf") input') && await page.isVisible('label:has-text("Kunde im Kopf") input'), 'Haken „Baustelle im Kopf“ und „Kunde im Kopf“ sichtbar');
  await page.waitForFunction(() => document.querySelector('iframe').src.startsWith('blob:'));
  ok(true, 'Vorschau-Fenster zeigt das PDF');
  // Haken ändern, während die Vorschau offen ist: nichts springt, erst der Knopf lädt neu.
  const srcBefore = await page.getAttribute('iframe', 'src');
  await page.uncheck('label:has-text("Notiz") input');
  await page.waitForTimeout(900);
  ok((await page.getAttribute('iframe', 'src')) === srcBefore && await page.isVisible('#rb-neu-laden'), 'Haken ändern lädt nicht von selbst, Knopf erscheint');
  const [again] = await Promise.all([page.waitForResponse((r) => r.url().includes('/api/reports/customer')), page.click('#rb-neu-laden')]);
  ok(again.status() === 200 && await page.locator('#rb-neu-laden').isHidden(), 'Knopf lädt neu und verschwindet');
  await page.click('button:has-text("Vorschau schließen")');
  await page.waitForFunction(() => !document.querySelector('iframe').offsetParent);
  ok(true, 'Vorschau lässt sich schließen');
  await page.check('label:has-text("Notiz") input');
  await page.waitForTimeout(600);
  ok((await page.locator('iframe').isHidden()), 'geschlossene Vorschau lädt nicht von selbst neu');

  // Woche und Monat
  await page.selectOption('#rb-typ', 'week'); await page.fill('#rb-tag', '2026-05-27');
  const [wk] = await Promise.all([page.waitForResponse((r) => r.url().includes('/api/reports/customer')), page.click('text=Vorschau')]);
  ok(wk.status() === 200 && JSON.parse(wk.request().postData()).from === '2026-05-25' && JSON.parse(wk.request().postData()).to === '2026-05-31', 'Woche: Montag bis Sonntag');
  await page.selectOption('#rb-typ', 'month'); await page.fill('#rb-monat', '2026-02');
  const [mo] = await Promise.all([page.waitForResponse((r) => r.url().includes('/api/reports/customer')), page.click('text=Vorschau')]);
  const mb = JSON.parse(mo.request().postData());
  ok(mb.from === '2026-02-01' && mb.to === '2026-02-28', 'Monat: 1. bis letzter Tag');

  // Spalten abhaken und Download
  await page.selectOption('#rb-typ', 'range');
  await page.uncheck('label:has-text("Pause") input'); await page.uncheck('label:has-text("Notiz") input');
  // Playwright zeigt bei Blob-Downloads immer „download“; deshalb den Namen am Verweis lesen.
  await page.evaluate(() => { HTMLAnchorElement.prototype.click = function () { window.__dl = this.getAttribute('download'); }; });
  await page.click('text=PDF speichern');
  await page.waitForFunction(() => window.__dl);
  const name = await page.evaluate(() => window.__dl);
  ok(name === 'SN 26055, Lilienstraße 77, 26.05. bis 31.05.2026.pdf', 'Dateiname: ' + name);
  await page.click('text=Einstellungen für diesen Kunden merken');
  await page.reload(); await page.click('a[data-page=berichte]'); await page.waitForSelector('#rb-kunde');
  await page.selectOption('#rb-kunde', { label: 'SN 26055' });
  ok(!(await page.isChecked('label:has-text("Pause") input')), 'Vorlage pro Kunde wird wieder geladen');
  await page.screenshot({ path: '/tmp/berichte.png', fullPage: true });
  ok(errors.length === 0, 'keine Fehler im Browser ' + errors.join('|'));
  await browser.close();
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => srv.kill());
