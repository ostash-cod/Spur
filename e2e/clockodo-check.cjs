// Aus Clockodo übernehmen: CSV wählen, Zuordnung prüfen, übernehmen, Balken in der Wochenansicht mit „nicht erfasst“.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const DATA = '/tmp/spur-e2e-clockodo';
let srv;
const ok = (c, m) => { console.log(`${c ? 'OK  ' : 'FAIL'} ${m}`); if (!c) process.exitCode = 1; };
(async () => {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(DATA, { recursive: true });
  srv = spawn('node', ['--no-warnings', path.join(__dirname, '..', 'server', 'src', 'index.js')], { env: { ...process.env, SPUR_DATA_DIR: DATA, PORT: '3131' }, stdio: 'ignore' });
  const base = 'http://127.0.0.1:3131';
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/health')).ok && fs.existsSync(`${DATA}/erster-zugang.txt`)) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
  const code = fs.readFileSync(`${DATA}/erster-zugang.txt`, 'utf8').match(/: ([A-Z0-9-]+)/)[1];
  const call = async (p, token, body) => (await fetch(base + '/api' + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json();
  const boss = (await (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) })).json()).token;
  await call('/users', boss, { name: 'Serhii' });
  await call('/users', boss, { name: 'Mykhaylo' });
  const cust = await call('/customers', boss, { name: 'Max Muster', hourly_rate: 55 });
  await call('/sites', boss, { name: 'Weg 1, Muster', customer_id: (cust.customer ?? cust).id, lat: 47.9, lng: 11.3 });
  const csv = path.join(DATA, 'clockodo.csv');
  fs.writeFileSync(csv, ['Datum;Start;Ende;Mitarbeiter;Kunde;Beschreibung',
    '21.10.2026;08:20;08:51;Volodymyr Ostash;Max Muster;',
    '21.10.2026;10:17;13:25;Volodymyr Ostash;Max Muster;Dachplatten aufgenommen.',
    '21.10.2026;08:20;13:25;Serhii Sokolik;Max Muster;Wände verputzt.',
    '21.10.2026;08:20;13:25;Mykhailo Yatsyshyn;Max Muster;'].join('\n'));

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, timezoneId: 'Europe/Berlin' });
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(base + '/');
  await page.fill('#code', code); await page.click('#login-form button');
  await page.waitForSelector('#shell:not(.hidden)');
  await page.goto(base + '/#/einstellungen');
  await page.waitForSelector('#clockodo-import');
  await page.setInputFiles('#clk-datei', csv);
  await page.waitForSelector('#clockodo-import button:has-text("Übernehmen")');
  const sel = async (n) => page.$eval(`#clockodo-import select[data-name="${n}"]`, (s) => s.options[s.selectedIndex].text);
  ok(await sel('Serhii Sokolik') === 'Serhii', 'Serhii Sokolik → Serhii');
  ok(await sel('Mykhailo Yatsyshyn') === 'Mykhaylo', 'Mykhailo Yatsyshyn → Mykhaylo');
  ok(await sel('Volodymyr Ostash') === 'Wladi', 'Volodymyr Ostash → Wladi');
  ok((await page.$eval('#clockodo-import select[data-cust="Max Muster"]', (s) => s.options[s.selectedIndex].text)).startsWith('Weg 1, Muster'), 'Kunde → einzige Baustelle');
  await page.screenshot({ path: `${DATA}/vorschau.png`, fullPage: true });
  await page.click('#clockodo-import button:has-text("Übernehmen")');
  await page.waitForFunction(() => /Übernommen: 4 Einträge/.test(document.querySelector('#clockodo-import [role=status]').textContent));
  ok(true, 'Übernommen: 4 Einträge');

  // Wochenansicht Wladi: Lücke 08:51–10:17 heißt „nicht erfasst“, keine Fahrt
  const me = await (await fetch(base + '/api/me', { headers: { Authorization: `Bearer ${boss}` } })).json();
  await page.goto(base + `/#/woche/${me.id}/2026-10-21`);
  await page.waitForSelector('.wblock');
  const titles = await page.locator('.wcol').nth(2).locator('.wblock strong').allInnerTexts();
  console.log('Mittwoch Wladi:', titles.join(' | '));
  ok(titles.includes('nicht erfasst'), 'Lücke heißt „nicht erfasst“');
  ok(!titles.some((t) => /Fahrt/.test(t)), 'keine Fahrt bei übernommenen Tagen');
  const foot = (await page.locator('.wfootday').nth(2).innerText()).replace(/\s+/g, ' ');
  console.log('Fuß:', foot);
  ok(foot.includes('3:39 h'), 'Stunden ohne Lücke: 0:31 + 3:08 = 3:39 h');
  ok(foot.includes('08:20 – 13:25'), 'Uhrzeit wie in Clockodo: 08:20 – 13:25');
  await page.screenshot({ path: `${DATA}/woche.png` });
  ok(problems.length === 0, 'keine Fehler im Browser ' + problems.join('|'));
  await browser.close(); srv.kill();
})().catch((e) => { console.error('FEHLER', e); srv && srv.kill(); process.exit(1); });
