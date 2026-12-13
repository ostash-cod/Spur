import PDFDocument from 'pdfkit';
import { routeBetween } from './maps.js';
import { getSettings } from './db.js';

// Kilometerzettel (Privatauto): pro Arbeitstag eine Rundfahrt Start (Zuhause) → Baustellen in der Reihenfolge der Zettel → Start.
// Die Strecken kommen von Google (Routes API) und werden gemerkt. Dazu kommen Parkgebühren, die der Chef von Hand einträgt.

const RATE = 0.3;
const BLUE = '#1F4E9E';
const GREEN = '#C6E0B4';
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const WD = ['So.', 'Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.'];
const deDate = (d) => d.split('-').reverse().join('.');
const wdOf = (d) => WD[new Date(`${d}T12:00:00Z`).getUTCDay()];
const eur = (n) => `${n.toFixed(2).replace('.', ',')} €`;
const kmTxt = (n) => n.toFixed(1).replace('.', ',');
const round2 = (n) => Math.round(n * 100) / 100;
const TZ = 'Europe/Berlin';

export function siteInfo(db, id, settings, cache) {
  if (cache.has(id)) return cache.get(id);
  const s = db.prepare('SELECT s.*, c.street, c.zip, c.city FROM sites s LEFT JOIN customers c ON c.id = s.customer_id WHERE s.id = ?').get(id);
  let address = s?.address || (s?.street ? `${s.street}, ${[s.zip, s.city].filter(Boolean).join(' ')}` : null);
  if (s?.system === 'firma') address = settings.company?.address || address || 'Keltenstraße 31, 82343 Pöcking';
  if (s?.system === 'lager') address = address || 'Schafflergraben 3, 82343 Pöcking';
  if (!address && s?.lat != null && s?.lng != null) address = `${s.lat},${s.lng}`;
  const info = { name: s?.name ?? 'Baustelle', address };
  cache.set(id, info);
  return info;
}

export async function legFull(db, from, to, fetchFn = fetch) {
  if (from === to) return { km: 0, minutes: 0 };
  const hit = db.prepare('SELECT km, minutes FROM route_cache WHERE origin = ? AND dest = ?').get(from, to);
  if (hit) return hit;
  const r = await routeBetween(db, from, to, fetchFn);
  db.prepare('INSERT OR REPLACE INTO route_cache (origin, dest, km, minutes) VALUES (?, ?, ?, ?)').run(from, to, r.km, r.minutes);
  return r;
}
async function leg(db, from, to, fetchFn) {
  return (await legFull(db, from, to, fetchFn)).km;
}

/** Rechnet den Kilometerzettel eines Monats. Wirft Fehler mit deutschem Text. */
export async function kmModel(db, user, month, parking = [], fetchFn = fetch) {
  if (!user.uses_private_car) throw new Error(`${user.name} fährt nicht mit dem Privatauto. Es gibt keinen Kilometerzettel.`);
  const start = String(user.start_address ?? '').trim();
  if (!start) throw new Error(`Für ${user.name} fehlt die Startadresse. Trage sie bei den Mitarbeitern ein.`);
  const settings = getSettings(db);
  const cache = new Map();
  const rows = [];
  const missing = new Set();
  const sheets = db.prepare('SELECT date, data FROM sheets WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date').all(user.id, `${month}-01`, `${month}-31`);
  for (const r of sheets) {
    const s = JSON.parse(r.data);
    const stations = [];
    for (const l of s.lines) {
      if (l.kind !== 'work' || !l.site_id) continue;
      if (stations.length && stations[stations.length - 1].id === l.site_id) continue;
      stations.push({ id: l.site_id, ...siteInfo(db, l.site_id, settings, cache) });
    }
    if (!stations.length) continue;
    const bad = stations.find((x) => !x.address);
    if (bad) { missing.add(bad.name); continue; }
    let km = 0;
    let prev = start;
    for (const st of stations) { km += await leg(db, prev, st.address, fetchFn); prev = st.address; }
    km += await leg(db, prev, start, fetchFn);
    km = Math.round(km * 10) / 10;
    rows.push({ date: r.date, place: stations[0].name, place2: stations.slice(1).map((x) => x.name).join(' / '), km, amount: round2(km * RATE), purpose: 'Fahrt zur Baustelle' });
  }
  if (missing.size) throw new Error(`Für diese Baustellen fehlt die Adresse: ${[...missing].join(', ')}. Bitte bei den Kunden und Baustellen eintragen.`);
  const park = parking
    .map((p) => ({ date: /^\d{4}-\d{2}-\d{2}$/.test(p.date) ? p.date : `${month}-01`, text: String(p.text ?? 'Parkgebühr').slice(0, 60), amount: round2(Number(p.amount) || 0) }))
    .filter((p) => p.amount > 0);
  const total_km = Math.round(rows.reduce((a, r) => a + r.km, 0) * 10) / 10;
  const km_amount = round2(rows.reduce((a, r) => a + r.amount, 0));
  const park_amount = round2(park.reduce((a, p) => a + p.amount, 0));
  return { user_name: user.name, start, month, rate: RATE, rows, parking: park, total_km, km_amount, park_amount, total: round2(km_amount + park_amount) };
}

export function renderKmPdf(m, { preview = true } = {}) {
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((res) => doc.on('end', () => res(Buffer.concat(chunks))));
  const L = 40, W = 515;
  const [y0, mo] = m.month.split('-').map(Number);
  doc.font('Helvetica-Bold').fontSize(10).fillColor('#000000');
  doc.text('Ostash Volodymyr', L, 40, { lineBreak: false });
  doc.text('Fliesen, Trockenbau, Renovierungen', L, 53, { lineBreak: false });
  doc.text(m.user_name, L, 40, { width: W, align: 'right', lineBreak: false });
  doc.fontSize(14).text(`Kilometergeld ${MONTHS[mo - 1]} ${y0}`, L, 92, { width: W, align: 'center' });
  doc.font('Helvetica').fontSize(8.5).text(`Start und Ziel: ${m.start} · ${m.rate.toFixed(2).replace('.', ',')} € pro Kilometer (Privatauto)`, L, 112, { width: W, align: 'center' });
  const cols = [78, 150, 130, 77, 80];
  const heads = ['Datum', 'Baustelle / Einsatzort', '2. Station', 'km hin/zurück', 'Betrag'];
  let y = 140;
  const rowH = 17;
  const cell = (cells, yy, h0, { fill, bold, color } = {}) => {
    let x = L;
    cells.forEach((t, i) => {
      if (fill) doc.rect(x, yy, cols[i], h0).fill(fill);
      doc.lineWidth(0.5).strokeColor('#000000').rect(x, yy, cols[i], h0).stroke();
      doc.fillColor(color ?? '#000000').font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
      doc.text(String(t), x + 4, yy + (h0 - 8.5) / 2 + 0.5, { width: cols[i] - 8, align: i >= 3 ? 'right' : 'left', lineBreak: false, ellipsis: true });
      x += cols[i];
    });
  };
  // Summenzeile: Beschriftung über die ersten drei Spalten, dann km und Betrag
  const total = (label, kmVal, amt, h0 = rowH) => {
    const w3 = cols[0] + cols[1] + cols[2];
    doc.rect(L, y, W, h0).fill(GREEN);
    doc.lineWidth(0.5).strokeColor('#000000').rect(L, y, w3, h0).stroke().rect(L + w3, y, cols[3], h0).stroke().rect(L + w3 + cols[3], y, cols[4], h0).stroke();
    doc.fillColor('#000000').font('Helvetica-Bold').fontSize(8.5);
    doc.text(label, L + 4, y + (h0 - 8.5) / 2 + 0.5, { width: w3 - 8, lineBreak: false });
    doc.text(kmVal, L + w3 + 4, y + (h0 - 8.5) / 2 + 0.5, { width: cols[3] - 8, align: 'right', lineBreak: false });
    doc.text(amt, L + w3 + cols[3] + 4, y + (h0 - 8.5) / 2 + 0.5, { width: cols[4] - 8, align: 'right', lineBreak: false });
    y += h0;
  };
  const ensure = () => { if (y > 740) { doc.addPage(); y = 50; } };
  cell(heads, y, 22, { fill: BLUE, bold: true, color: '#FFFFFF' });
  y += 22;
  for (const r of m.rows) { ensure(); cell([`${wdOf(r.date)} ${deDate(r.date)}`, r.place, r.place2, kmTxt(r.km), eur(r.amount)], y, rowH); y += rowH; }
  ensure();
  total('Kilometergeld', kmTxt(m.total_km), eur(m.km_amount));
  y += 14;
  if (m.parking.length) {
    ensure();
    cell(['Datum', 'Parkgebühren', '', '', 'Betrag'], y, 20, { fill: BLUE, bold: true, color: '#FFFFFF' });
    y += 20;
    for (const p of m.parking) { ensure(); cell([`${wdOf(p.date)} ${deDate(p.date)}`, p.text, '', '', eur(p.amount)], y, rowH); y += rowH; }
    total('Parkgebühren', '', eur(m.park_amount));
    y += 14;
  }
  ensure();
  total('Auszahlung gesamt', '', eur(m.total), 20);
  y += 30;
  if (y > 690) { doc.addPage(); y = 50; }
  doc.font('Helvetica').fontSize(9).fillColor('#000000').text(`Pöcking, den ${new Date().toLocaleDateString('de-DE', { timeZone: TZ })}`, L, y, { lineBreak: false });
  y += 70;
  doc.lineWidth(0.8).strokeColor('#000000').moveTo(L, y).lineTo(L + 190, y).stroke().moveTo(325, y).lineTo(555, y).stroke();
  doc.fontSize(7.5).text('Unterschrift Arbeitgeber', L, y + 4, { width: 190, align: 'center', lineBreak: false });
  doc.text('Unterschrift Arbeitnehmer', 325, y + 4, { width: 230, align: 'center', lineBreak: false });
  if (preview) doc.fontSize(8).fillColor('#B00020').text('VORSCHAU. Noch nicht verschickt.', L, y + 30, { lineBreak: false });
  doc.end();
  return done;
}

export function registerKmSheetRoutes(app, { db, requireAdmin }) {
  const load = async (req, reply) => {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.query.user_id));
    const month = String(req.query.month ?? '');
    if (!user || !/^\d{4}-\d{2}$/.test(month)) { reply.code(400).send({ error: 'Mitarbeiter oder Monat ungültig' }); return null; }
    let parking = [];
    try { parking = req.query.park ? JSON.parse(String(req.query.park)) : []; if (!Array.isArray(parking)) parking = []; } catch { parking = []; }
    try { return await kmModel(db, user, month, parking.slice(0, 40)); }
    catch (e) { reply.code(400).send({ error: e.message }); return null; }
  };
  app.get('/api/km-sheets/data', { preHandler: requireAdmin }, async (req, reply) => load(req, reply));
  app.get('/api/km-sheets/preview', { preHandler: requireAdmin }, async (req, reply) => {
    const m = await load(req, reply);
    if (!m) return;
    if (!m.rows.length) return reply.code(400).send({ error: 'In diesem Monat gibt es keine Fahrten zu Baustellen.' });
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', 'inline; filename="kilometerzettel.pdf"');
    return reply.send(await renderKmPdf(m));
  });
}
