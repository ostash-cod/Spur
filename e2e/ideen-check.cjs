// Prüft: Nebel und Tag im Balkenfenster, Suchfeld, Fahrt löschen, Frei/Urlaub/Krank, Heimfahrt-Hinweis, Foto-Link.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
let srv;
const ok = (cond, msg) => { console.log(cond ? 'OK  ' : 'FEHLER', msg); if (!cond) process.exitCode = 1; };
(async () => {
  fs.rmSync('/tmp/spur-e2e-ideen', { recursive: true, force: true });
  srv = spawn('node', ['--no-warnings', require('node:path').join(__dirname, '..', 'server', 'src', 'index.js')], { env: { ...process.env, SPUR_DATA_DIR: '/tmp/spur-e2e-ideen', PORT: '3128' }, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 2500));
  const base = 'http://127.0.0.1:3128';
  const code = fs.readFileSync('/tmp/spur-e2e-ideen/erster-zugang.txt', 'utf8').match(/: ([A-Z0-9-]+)/)[1];
  const post = async (url, token, body, method = 'POST') => (await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })).json();
  const boss = (await post('/api/login', null, { code })).token;
  const made = await post('/api/users', boss, { name: 'Serhii' });
  const uid = made.user.id;
  const wt = (await post('/api/login', null, { code: made.code })).token;
  const cust = await post('/api/customers', boss, { name: 'Angerer' });
  const site = async (name) => (await post('/api/sites', boss, { name, customer_id: cust.id, lat: 47.99, lng: 11.34 }));
  const s1 = await site('Seeweg Angerer');
  await site('Bergstraße Huber');
  const at = (h, m = 0, d = 24) => new Date(2026, 10, d, h, m).getTime();
  const day = await post('/api/days', wt, { client_id: 'e2e-day-0001', started_at: at(7), ended_at: at(7, 0, 25) });
  const seg = async (n, a, b) => post('/api/segments', boss, { user_id: uid, kind: 'work', site_id: s1.id, started_at: a, ended_at: b });
  await fetch(base + `/api/days/${day.id}/segments`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${wt}` }, body: JSON.stringify({ segments: [{ client_id: 'e2e-seg-0001', site_id: s1.id, kind: 'work', started_at: at(8), ended_at: at(12) }, { client_id: 'e2e-seg-0002', site_id: s1.id, kind: 'work', started_at: at(13), ended_at: at(17, 20) }] }) });
  const jpg = await (async () => { const b = await chromium.launch(); const p = await b.newPage(); await p.setViewportSize({ width: 300, height: 200 }); await p.setContent('<body style="background:#8a6">Foto</body>'); const j = await p.screenshot({ type: 'jpeg' }); await b.close(); return j; })();
  await fetch(base + '/api/photos', { method: 'POST', headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${wt}`, 'x-client-id': 'e2e-foto-0001', 'x-taken-at': String(at(9)), 'x-site-id': String(s1.id) }, body: jpg });

  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(base + '/');
  await page.fill('#code', code); await page.click('#login-form button'); await page.waitForSelector('a[data-page=lohn]', { timeout: 8000 });
  await page.goto(`${base}/#/woche/${uid}/2026-11-24`); await page.waitForSelector('.wblock');
  const blocks = page.locator('.wblock');
  const n = await blocks.count();
  ok(n >= 3, 'Balken da: ' + n);

  // Nebel + Tag
  await blocks.filter({ has: page.locator('strong', { hasText: 'Seeweg' }) }).first().click(); await page.waitForSelector('dialog[open]');
  ok(await page.locator('.wblock.gewaehlt').count() === 1 && await page.locator('.wblock.nebel').count() === n - 1, 'gewählter Balken klar, andere im Nebel');
  ok((await page.locator('dialog .bdate').innerText()).includes('Dienstag, 24.11.'), 'Tag steht im Fenster');
  const dr = await page.locator('dialog[open]').boundingBox(); const br = await page.locator('.wblock.gewaehlt').boundingBox();
  ok(dr.x >= br.x + br.width || dr.x + dr.width <= br.x, 'Fenster steht neben dem Balken');
  await page.screenshot({ path: '/tmp/ideen-nebel.png' });

  // Suchfeld beim Bearbeiten
  await page.click('dialog button:has-text("Bearbeiten")'); await page.waitForSelector('.site-search');
  ok(await page.locator('.wblock.nebel').count() === 0 && await page.locator('dialog.beside').count() === 0, 'Nebel weg beim nächsten Fenster');
  await page.fill('.site-search', 'bergstr');
  ok(await page.locator('#e-site option').count() === 1 && (await page.locator('#e-site option').innerText()).includes('Bergstraße'), 'Suche findet Bergstraße');
  await page.fill('.site-search', 'zzz');
  ok((await page.locator('#e-site option').innerText()) === 'Nichts gefunden', 'kein Treffer wird gesagt');
  await page.fill('.site-search', 'berg'); await page.press('.site-search', 'Enter');
  await page.click('dialog button:has-text("Speichern")'); await page.waitForSelector('dialog[open]', { state: 'hidden' }); await page.waitForTimeout(500);
  ok(await page.locator('.wblock', { has: page.locator('strong', { hasText: 'Bergstraße' }) }).count() === 1, 'gesuchte Baustelle gespeichert');

  // Fahrt am Ende löschen
  const trip = page.locator('.wblock', { has: page.locator('strong', { hasText: 'Heimfahrt' }) });
  ok(await trip.count() === 1, 'lange Heimfahrt da');
  await trip.click(); await page.click('dialog button:has-text("Löschen")'); await page.waitForTimeout(800);
  ok(await page.locator('.wblock', { has: page.locator('strong', { hasText: 'Heimfahrt' }) }).count() === 0, 'Heimfahrt gelöscht');
  ok((await page.locator('.wfootday').nth(1).innerText()).includes('17:20'), 'Tag endet 17:20');

  // Frei / Urlaub / Krank
  const col = page.locator('.wcol').nth(0);
  await col.click({ position: { x: 40, y: 60 } }); await page.waitForSelector('dialog[open]');
  await page.click('dialog button:has-text("Urlaub")'); await page.waitForTimeout(800);
  ok((await page.locator('.daymark').innerText()) === 'Urlaub', 'Urlaub steht am Montag');
  await page.screenshot({ path: '/tmp/ideen-woche.png' });
  await col.click({ position: { x: 40, y: 60 } }); await page.click('dialog button:has-text("Entfernen")'); await page.waitForTimeout(800);
  ok(await page.locator('.daymark').count() === 0, 'wieder entfernt');

  // Heimfahrt-Hinweis (ohne Startadresse: Hinweis zum Prüfen)
  await post(`/api/days/${day.id}/cut`, boss, { edge: 'start' });
  await fetch(base + '/api/days', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${wt}` }, body: JSON.stringify({ client_id: 'e2e-day-0002', started_at: at(7, 0, 26), ended_at: at(17, 0, 26) }) }).then((r) => r.json()).then((d2) => fetch(base + `/api/days/${d2.id}/segments`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${wt}` }, body: JSON.stringify({ segments: [{ client_id: 'e2e-seg-0003', site_id: s1.id, kind: 'work', started_at: at(7, 30, 26), ended_at: at(16, 0, 26) }] }) }));
  await page.reload(); await page.waitForSelector('.heim', { timeout: 8000 });
  await page.locator('.heim').first().click(); await page.waitForSelector('dialog[open]');
  ok((await page.locator('dialog').innerText()).includes('Startadresse'), 'Heimfahrt: sagt, was fehlt');
  await page.click('dialog button:has-text("So lassen")'); await page.waitForTimeout(300);

  // Tagesansicht: Nebel
  await page.goto(`${base}/#/mitarbeiter/${uid}/2026-11-24`); await page.waitForSelector('.timeline .block.site');
  await page.locator('.timeline .block.site').first().click(); await page.waitForSelector('dialog[open]');
  ok(await page.locator('.timeline .block.gewaehlt').count() === 1, 'auch in der Tagesansicht markiert');
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  ok(await page.locator('.nebel').count() === 0, 'Esc nimmt den Nebel weg');

  // Foto-Link
  await page.goto(`${base}/#/kunde/${cust.id}`);
  await page.click('button:has-text("Fotos für den Bauherrn")'); await page.waitForSelector('dialog[open] #sh-site');
  await page.fill('#sh-von', '2026-11-23'); await page.fill('#sh-bis', '2026-11-27');
  await page.selectOption('#sh-site', String(s1.id)); await page.locator('#sh-bis').dispatchEvent('change');
  await page.waitForSelector('.share-grid input');
  await page.click('dialog button:has-text("Link erstellen")'); await page.waitForSelector('dialog input[readonly]');
  const url = await page.locator('dialog input[readonly]').inputValue();
  await page.screenshot({ path: '/tmp/ideen-link.png' });
  const pub = await (await browser.newContext()).newPage();
  await pub.goto(url); await pub.waitForLoadState('load');
  ok(await pub.locator('figure img').count() === 1 && await pub.locator('figure img').evaluate((i) => i.complete && i.naturalWidth > 0), 'Bauherr sieht das Foto ohne Anmeldung');
  ok(errors.length === 0, 'keine Fehler im Browser ' + errors.join('; '));
  await browser.close();
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => srv && srv.kill());
