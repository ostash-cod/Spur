// Prüft: Lexware-Export (CSV + vCard) per Datei-Auswahl und per Ablegen in die Kunden-Maske übernehmen (mit der echten Datei von Wladi).
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
let srv;
const ok = (cond, msg) => { console.log(cond ? 'OK  ' : 'FEHLER', msg); if (!cond) process.exitCode = 1; };
const CSV = '/mnt/user-data/uploads/Downloads/Kontakte.csv', VCF = '/mnt/user-data/uploads/Downloads/Kontakte.vcf';
(async () => {
  fs.rmSync('/tmp/spur-e2e7', { recursive: true, force: true });
  srv = spawn('node', ['--no-warnings', require('node:path').join(__dirname, '..', 'server', 'src', 'index.js')], { env: { ...process.env, SPUR_DATA_DIR: '/tmp/spur-e2e7', PORT: '3118' }, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 1500));
  const base = 'http://127.0.0.1:3118';
  const code = fs.readFileSync('/tmp/spur-e2e7/erster-zugang.txt', 'utf8').match(/: ([A-Z0-9-]+)/)[1];
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1300, height: 1000 } })).newPage();
  const errors = [], alerts = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => { alerts.push(d.message()); d.accept(); });
  await page.goto(base + '/');
  await page.fill('#code', code); await page.click('#login-form button'); await page.waitForSelector('table');
  await page.click('a[data-page=kunden]'); await page.waitForSelector('#sec-kunden');

  // 1) per Datei-Auswahl: CSV + vCard zusammen
  await page.setInputFiles('#sec-kunden input[type=file]', [CSV, VCF]);
  await page.waitForSelector('text=1 Kontakt aus Lexware');
  ok((await page.textContent('dialog')).includes('Herr Ralf Schwenninger'), 'Dialog nennt den Kontakt');
  await page.click('dialog button:has-text("Übernehmen")');
  while (!alerts.length) await page.waitForTimeout(100);
  await page.waitForSelector('#sec-kunden tbody tr:has-text("10106")');
  ok(alerts.some((a) => a.includes('Neu: 1 (Ralf Schwenninger)')), 'Meldung: 1 neu übernommen');
  ok(await page.locator('#sec-kunden tbody tr:has-text("Ralf Schwenninger"):has-text("10106")').count() === 1, 'Kunde steht aktiv in der Liste mit Nummer 10106');
  const customers = await page.evaluate(async () => (await (await fetch('/api/customers', { headers: { Authorization: 'Bearer ' + localStorage.getItem('spur-token') } })).json()));
  const c = Array.isArray(customers) ? customers.find((x) => x.customer_no === '10106') : null;
  if (c) { ok(c.lexware_id === '5a88eaa0-b0f9-4120-afa5-ed1fdc7d1abf', 'Lexware-ID aus der vCard übernommen'); ok(c.address === 'Waldschmidtstr. 8 c, 82327 Tutzing' && c.kind === 'privat', 'Adresse und Art stimmen'); }

  // 2) nochmal ablegen (Drop): nichts doppelt
  const dt = await page.evaluateHandle(async ([csvText]) => { const d = new DataTransfer(); d.items.add(new File([csvText], 'Kontakte.csv', { type: 'text/csv' })); return d; }, [fs.readFileSync(CSV, 'utf8')]);
  await page.dispatchEvent('#sec-kunden', 'drop', { dataTransfer: dt });
  await page.waitForSelector('text=1 Kontakt aus Lexware');
  await page.click('dialog button:has-text("Übernehmen")');
  while (alerts.length < 2) await page.waitForTimeout(100);
  ok(alerts.some((a) => a.includes('Schon bekannt: 1') && a.includes('Neu: 0')), 'zweites Mal: schon bekannt, nichts doppelt');
  ok(errors.length === 0, 'keine Fehler im Browser: ' + errors.join('; '));
  await browser.close(); srv.kill();
})().catch((e) => { console.error(e); process.exitCode = 1; srv?.kill(); });
