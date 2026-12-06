import { getSettings, setSetting, ensureSystemSites } from './db.js';

// Farben für Baustellen. Gelb (Anfahrt) und Nebelgrau (Pause, Privat) sind reserviert.
export const SITE_COLORS = [
  '#2E9E4F', // Grün
  '#7E57C2', // Lila
  '#1E88E5', // Blau
  '#FB8C00', // Orange
  '#00897B', // Türkis
  '#D81B60', // Pink
  '#8D6E63', // Braun
  '#3949AB', // Indigo
  '#7CB342', // Hellgrün
  '#00ACC1', // Cyan
  '#E53935', // Rot
  '#0D47A1', // Dunkelblau
  '#F48FB1', // Rosa
  '#1B5E20', // Dunkelgrün
  '#4FC3F7', // Hellblau
  '#8E0000', // Weinrot
  '#B39DDB', // Flieder
  '#FF8A65', // Koralle
  '#80CBC4', // Mint
  '#6A1B9A', // Dunkellila
];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
const KINDS = ['baustelle', 'haendler'];
const HAENDLER_COLOR = '#8D6E63';

function text(v, max = 200) {
  if (v == null) return null;
  const s = String(v).trim();
  return s === '' ? null : s.slice(0, max);
}

function checkPlace(b, partial = false) {
  const hasLat = b.lat !== undefined;
  const hasLng = b.lng !== undefined;
  if (!hasLat && !hasLng) return null;
  if (b.lat === null && b.lng === null) return null;
  if (!isNum(b.lat) || !isNum(b.lng) || Math.abs(b.lat) > 90 || Math.abs(b.lng) > 180) {
    return 'Koordinaten ungültig (Breite −90 bis 90, Länge −180 bis 180, beide zusammen)';
  }
  return null;
}


// --- Position aus einem Google-Maps-Link holen ---------------------------------------------------
const MAP_HOST_RE = /^(maps\.app\.goo\.gl|goo\.gl|((www|maps|consent)\.)?google\.(com|de|at|ch|fr|it|es|nl|pl|co\.uk))$/i;

// Sucht Breite und Länge in einer Google-Maps-Adresse. Die Stecknadel (!3d…!4d…) hat Vorrang vor der Kartenmitte (@…).
export function coordsFromText(text) {
  const s = String(text ?? '');
  const patterns = [
    /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/,
    /[?&](?:q|ll|query|destination|center)=(?:loc:)?(-?\d{1,2}\.\d+)(?:,|%2C)\s*(-?\d{1,3}\.\d+)/i,
    /\/place\/(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
    /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) {
      const lat = Number(m[1]);
      const lng = Number(m[2]);
      if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng };
    }
  }
  return null;
}

export async function resolveMapLink(rawUrl, fetchImpl = fetch) {
  let current;
  try {
    current = new URL(String(rawUrl).trim());
  } catch {
    throw Object.assign(new Error('Das ist kein gültiger Link.'), { status: 400 });
  }
  for (let hop = 0; hop < 6; hop++) {
    if (current.protocol !== 'https:' || !MAP_HOST_RE.test(current.hostname)) {
      throw Object.assign(new Error('Bitte einen Link von Google Maps einfügen (maps.app.goo.gl oder google.com/maps).'), { status: 400 });
    }
    const direct = coordsFromText(current.href);
    if (direct) return direct;
    // Die Einwilligungsseite von Google enthält die eigentliche Adresse im Parameter „continue“.
    if (/^consent\./i.test(current.hostname) && current.searchParams.get('continue')) {
      current = new URL(current.searchParams.get('continue'));
      continue;
    }
    const res = await fetchImpl(current.href, {
      redirect: 'manual',
      headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Accept-Language': 'de' },
      signal: AbortSignal.timeout(8000),
    });
    const location = res.headers?.get?.('location');
    if (res.status >= 300 && res.status < 400 && location) {
      current = new URL(location, current);
      continue;
    }
    const body = typeof res.text === 'function' ? await res.text() : '';
    const found = coordsFromText(body.slice(0, 400_000));
    if (found) return found;
    break;
  }
  throw Object.assign(new Error('In diesem Link steht keine Position. Öffne den Ort in Google Maps, wähle „Teilen“ und kopiere den Link, oder trage die Koordinaten von Hand ein.'), { status: 422 });
}

const MAX_EXTRA_POINT_DIST_M = 600;
const MIN_EXTRA_POINT_DIST_M = 60;
function distanceM(lat1, lng1, lat2, lng2) {
  const rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lng2 - lng1) * rad) / 2) ** 2;
  return 2 * 6371000 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function registerSiteRoutes(app, { db, requireUser, requireAdmin, fetchImpl = fetch }) {
  const siteRow = (r, defaultRadius) => ({
    id: r.id,
    customer_id: r.customer_id,
    customer_name: r.customer_name ?? null,
    name: r.name,
    address: r.address,
    lat: r.lat,
    lng: r.lng,
    radius_m: r.radius_m ?? defaultRadius,
    radius_custom: r.radius_m != null,
    color: r.color,
    active: !!r.active,
    archived: !!r.archived,
    system: r.system ?? null,
    kind: r.kind ?? 'baustelle',
    // Weitere Punkte des Ortes (zum Beispiel ein Parkplatz auf der anderen Seite). Die App erkennt den Ort an jedem dieser Punkte.
    extra_points: db.prepare('SELECT id, lat, lng FROM site_points WHERE site_id = ? ORDER BY id').all(r.id),
  });

  const SITE_SELECT = `SELECT s.*, c.name AS customer_name FROM sites s LEFT JOIN customers c ON c.id = s.customer_id`;

  // --- Kunden (nur Chef) ---
  const CUSTOMER_FIELDS = ['salutation', 'first_name', 'last_name', 'company', 'contact_person', 'street', 'zip', 'city', 'country', 'phone', 'customer_no', 'note'];
  const customerRow = (r) => ({
    id: r.id,
    name: r.name,
    address: r.address,
    email: r.email,
    hourly_rate: r.hourly_rate,
    archived: !!r.archived,
    lexware_id: r.lexware_id ?? null,
    kind: r.kind ?? 'firma',
    ...Object.fromEntries(CUSTOMER_FIELDS.map((f) => [f, r[f] ?? null])),
    site_count: db.prepare('SELECT COUNT(*) AS n FROM sites WHERE customer_id = ?').get(r.id).n,
  });

  /**
   * Prüft und vereinheitlicht einen Kunden. [row] = bisheriger Stand (bei Änderung).
   * Mit den neuen Feldern werden Name und Adresse daraus gebildet, sonst gelten name und address wie bisher.
   */
  function cleanCustomer(b, row = {}) {
    const pick = (f, max = 120) => (b[f] === undefined ? row[f] ?? null : text(b[f], max) || null);
    const c = { kind: b.kind === undefined ? row.kind ?? 'firma' : b.kind };
    if (!['firma', 'privat'].includes(c.kind)) throw new Error('Art muss Firma oder Privatperson sein');
    for (const f of CUSTOMER_FIELDS) c[f] = pick(f, f === 'note' ? 1000 : 120);
    if (c.zip && !/^[0-9A-Za-z -]{3,10}$/.test(c.zip)) throw new Error('PLZ ungültig');
    if (c.customer_no && !/^[0-9A-Za-z-]{1,20}$/.test(c.customer_no)) throw new Error('Kundennummer: nur Ziffern, Buchstaben und Bindestrich');
    const person = [c.first_name, c.last_name].filter(Boolean).join(' ');
    const structured = CUSTOMER_FIELDS.some((f) => b[f] !== undefined) || b.kind !== undefined;
    c.name = (structured ? (c.kind === 'firma' ? c.company : person) || c.company || person : null) || (b.name === undefined ? row.name : text(b.name));
    if (!c.name) throw new Error(c.kind === 'privat' ? 'Vor- oder Nachname fehlt' : 'Firmenname fehlt');
    const place = [c.zip, c.city].filter(Boolean).join(' ');
    const built = [c.street, place].filter(Boolean).join(', ');
    c.address = structured && built ? built : b.address === undefined ? row.address ?? null : text(b.address, 300);
    c.email = b.email === undefined ? row.email ?? null : text(b.email) || null;
    if (c.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) throw new Error('E-Mail ungültig');
    c.hourly_rate = b.hourly_rate === undefined ? row.hourly_rate ?? null : b.hourly_rate;
    if (c.hourly_rate != null && (!isNum(c.hourly_rate) || c.hourly_rate < 0)) throw new Error('Stundensatz ungültig');
    if (c.customer_no && db.prepare('SELECT 1 FROM customers WHERE customer_no = ? AND id != ?').get(c.customer_no, row.id ?? -1)) {
      throw new Error(`Die Kundennummer ${c.customer_no} gibt es schon`);
    }
    return c;
  }

  const saveCols = ['name', 'address', 'email', 'hourly_rate', 'kind', ...CUSTOMER_FIELDS];

  app.get('/api/customers', { preHandler: requireAdmin }, async () =>
    db.prepare('SELECT * FROM customers ORDER BY archived, name COLLATE NOCASE').all().map(customerRow),
  );

  // Vorschlag für die nächste Kundennummer (wie in LexOffice ab 10000).
  app.get('/api/customers/next-number', { preHandler: requireAdmin }, async () => {
    const nums = db.prepare('SELECT customer_no FROM customers WHERE customer_no IS NOT NULL').all().map((r) => Number(r.customer_no)).filter(Number.isInteger);
    return { customer_no: String(nums.length ? Math.max(...nums) + 1 : 10000) };
  });

  app.post('/api/customers', { preHandler: requireAdmin }, async (req, reply) => {
    let c;
    try {
      c = cleanCustomer(req.body ?? {});
    } catch (err) {
      return reply.code(400).send({ error: err.message });
    }
    const info = db
      .prepare(`INSERT INTO customers (${saveCols.join(', ')}) VALUES (${saveCols.map(() => '?').join(', ')})`)
      .run(...saveCols.map((k) => c[k] ?? null));
    return reply.code(201).send(customerRow(db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(info.lastInsertRowid))));
  });

  app.patch('/api/customers/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    if (!row) return reply.code(404).send({ error: 'Kunde nicht gefunden' });
    const b = req.body ?? {};
    let c;
    try {
      c = cleanCustomer(b, row);
    } catch (err) {
      return reply.code(400).send({ error: err.message });
    }
    db.prepare(`UPDATE customers SET ${saveCols.map((k) => `${k} = ?`).join(', ')}, archived = ?, updated_at = ? WHERE id = ?`).run(
      ...saveCols.map((k) => c[k] ?? null),
      b.archived === undefined ? row.archived : b.archived ? 1 : 0,
      new Date().toISOString(),
      id,
    );
    return customerRow(db.prepare('SELECT * FROM customers WHERE id = ?').get(id));
  });

  // Kunden aus der Lexware-Liste übernehmen (Chef lädt die Liste im Desktop hoch).
  // Neue Kunden kommen archiviert dazu. Vorhandene werden nur verknüpft (Lexware-ID, Kundennummer) und in leere Felder ergänzt.
  const normName = (s) => String(s ?? '').toLowerCase().replace(/[\s,.;]+/g, ' ').trim();
  app.post('/api/customers/import-lexware', { preHandler: requireAdmin }, async (req, reply) => {
    const list = req.body?.customers;
    if (!Array.isArray(list) || !list.length || list.length > 500) return reply.code(400).send({ error: 'Liste fehlt oder ist zu groß (höchstens 500 Kunden)' });
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const clean = (v, max = 120) => (text(v, max) ?? '').replace(/[\s,]+$/, '') || null;
    const all = db.prepare('SELECT * FROM customers').all();
    const usedNos = new Set(all.map((c) => c.customer_no).filter(Boolean));
    const res = { total: list.length, created: 0, linked: 0, known: 0, skipped: 0 };
    const now = new Date().toISOString();
    const fill = db.prepare(`UPDATE customers SET lexware_id = ?, customer_no = ?, street = ?, zip = ?, city = ?, email = ?, address = ?, updated_at = ? WHERE id = ?`);
    const create = db.prepare(`INSERT INTO customers (name, address, email, kind, company, street, zip, city, country, customer_no, lexware_id, archived, updated_at) VALUES (?, ?, ?, 'firma', ?, ?, ?, ?, ?, ?, ?, 1, ?)`);
    db.exec('BEGIN');
    try {
      for (const it of list) {
        const lid = String(it?.lexware_id ?? '').toLowerCase();
        const name = clean(it?.name, 200);
        if (!uuid.test(lid) || !name) { res.skipped++; continue; }
        let no = clean(it.customer_no, 20);
        if (no && !/^[0-9A-Za-z-]{1,20}$/.test(no)) no = null;
        let zip = clean(it.zip, 10);
        if (zip && !/^[0-9A-Za-z -]{3,10}$/.test(zip)) zip = null;
        let email = clean(it.email, 120);
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) email = null;
        const street = clean(it.street), city = clean(it.city);
        const built = [street, [zip, city].filter(Boolean).join(' ')].filter(Boolean).join(', ') || null;
        let row = all.find((c) => c.lexware_id === lid);
        const already = !!row;
        if (!row && no) row = all.find((c) => !c.lexware_id && c.customer_no === no);
        if (!row) {
          const n = normName(name);
          const same = all.filter((c) => !c.lexware_id && normName(c.name) === n);
          row = same.find((c) => !c.archived) ?? same[0];
        }
        if (row) {
          const keepNo = row.customer_no || (no && !usedNos.has(no) ? no : null);
          if (keepNo) usedNos.add(keepNo);
          const upd = {
            street: row.street || street, zip: row.zip || zip, city: row.city || city, email: row.email || email,
          };
          const addr = row.address || built;
          fill.run(lid, keepNo, upd.street ?? null, upd.zip ?? null, upd.city ?? null, upd.email ?? null, addr ?? null, now, row.id);
          Object.assign(row, { lexware_id: lid, customer_no: keepNo, ...upd, address: addr });
          if (already) res.known++; else res.linked++;
          continue;
        }
        const useNo = no && !usedNos.has(no) ? no : null;
        if (useNo) usedNos.add(useNo);
        const country = zip && /^\d{5}$/.test(zip) ? 'Deutschland' : null;
        const info = create.run(name, built, email, name.slice(0, 120), street, zip, city, country, useNo, lid, now);
        all.push({ id: Number(info.lastInsertRowid), name, lexware_id: lid, customer_no: useNo, archived: 1 });
        res.created++;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return res;
  });

  // Kontakte aus dem Lexware-Export (CSV, dazu optional vCard mit der Lexware-ID) übernehmen.
  // Nur Kontakte mit Kundennummer (Lieferanten bleiben draußen). Vorhandene Kunden werden nur verknüpft und in leeren Feldern ergänzt, nichts wird überschrieben.
  // Neue Kunden kommen ruhend dazu, oder gleich aktiv (activate: true).
  app.post('/api/customers/import-contacts', { preHandler: requireAdmin }, async (req, reply) => {
    const list = req.body?.contacts;
    if (!Array.isArray(list) || !list.length || list.length > 500) return reply.code(400).send({ error: 'Liste fehlt oder ist zu groß (höchstens 500 Kontakte)' });
    const activate = req.body?.activate === true;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const all = db.prepare('SELECT * FROM customers').all();
    const res = { total: list.length, created: [], linked: [], known: 0, skipped: [] };
    const now = new Date().toISOString();
    db.exec('BEGIN');
    try {
      for (const it of list) {
        const label = [it?.first_name, it?.last_name].filter(Boolean).join(' ') || it?.company || '?';
        const no = text(it?.customer_no, 20);
        const lidRaw = String(it?.lexware_id ?? '').toLowerCase();
        const lid = uuid.test(lidRaw) ? lidRaw : null;
        if (!no && !lid) { res.skipped.push({ name: label, reason: 'keine Kundennummer (Lieferant?)' }); continue; }
        const country = text(it.country, 60);
        const fields = {
          kind: text(it.company, 120) ? 'firma' : 'privat',
          company: text(it.company, 120), salutation: text(it.salutation, 40), first_name: text(it.first_name, 120), last_name: text(it.last_name, 120),
          contact_person: text(it.contact_person, 120), street: text(it.street, 120), zip: text(it.zip, 10), city: text(it.city, 120),
          country: country === 'DE' || country === 'DEU' ? 'Deutschland' : country, phone: text(it.phone, 60), customer_no: no, email: text(it.email, 120),
        };
        let row = (lid && all.find((c) => c.lexware_id === lid)) || (no && all.find((c) => c.customer_no === no));
        if (!row) {
          const n = normName(label);
          const same = all.filter((c) => !c.lexware_id && !c.customer_no && normName(c.name) === n);
          row = same.find((c) => !c.archived) ?? same[0];
        }
        if (row) {
          const upd = { lexware_id: row.lexware_id || lid || null, customer_no: row.customer_no || no || null };
          for (const f of ['street', 'zip', 'city', 'country', 'phone', 'email', 'salutation', 'first_name', 'last_name', 'company', 'contact_person']) upd[f] = row[f] || fields[f] || null;
          const place = [upd.zip, upd.city].filter(Boolean).join(' ');
          upd.address = row.address || [upd.street, place].filter(Boolean).join(', ') || null;
          const cols = Object.keys(upd);
          db.prepare(`UPDATE customers SET ${cols.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...cols.map((k) => upd[k]), now, row.id);
          const fresh = !row.lexware_id && !row.customer_no;
          Object.assign(row, upd);
          if (fresh) res.linked.push(row.name); else res.known++;
          continue;
        }
        let c;
        try { c = cleanCustomer({ ...fields }); } catch (err) { res.skipped.push({ name: label, reason: err.message }); continue; }
        const cols = [...saveCols];
        const info = db.prepare(`INSERT INTO customers (${cols.join(', ')}, lexware_id, archived, updated_at) VALUES (${cols.map(() => '?').join(', ')}, ?, ?, ?)`)
          .run(...cols.map((k) => c[k] ?? null), lid, activate ? 0 : 1, now);
        all.push({ id: Number(info.lastInsertRowid), name: c.name, lexware_id: lid, customer_no: c.customer_no, archived: activate ? 0 : 1 });
        res.created.push(c.name);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return res;
  });

  // Löschen nur, wenn nichts mehr daran hängt. Sonst archivieren.
  app.delete('/api/customers/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number(req.params.id);
    if (!db.prepare('SELECT 1 FROM customers WHERE id = ?').get(id)) {
      return reply.code(404).send({ error: 'Kunde nicht gefunden' });
    }
    if (db.prepare('SELECT 1 FROM sites WHERE customer_id = ?').get(id)) {
      return reply.code(409).send({ error: 'Zu diesem Kunden gibt es noch Baustellen. Bitte archiviere ihn stattdessen oder lösche zuerst die Baustellen.' });
    }
    db.prepare('DELETE FROM customers WHERE id = ?').run(id);
    return { ok: true };
  });

  // --- Baustellen ---
  // Jeder angemeldete Mitarbeiter bekommt die aktiven Baustellen (für die Kacheln und die Erkennung).
  app.get('/api/sites', { preHandler: requireUser }, async (req) => {
    const radius = getSettings(db).site_radius_m;
    const all = req.user.role === 'admin' && req.query.all === '1';
    const rows = db
      .prepare(`${SITE_SELECT} ${all ? '' : 'WHERE s.archived = 0 AND s.active = 1 AND COALESCE(c.archived, 0) = 0'} ORDER BY s.archived, (s.system IS NOT NULL), s.name COLLATE NOCASE`)
      .all();
    return rows.map((r) => siteRow(r, radius));
  });

  // Händler (zum Beispiel Brillux) darf jeder anlegen, der an Ort und Stelle steht. Baustellen nur der Chef.
  app.post('/api/sites', { preHandler: requireUser }, async (req, reply) => {
    const b = req.body ?? {};
    const kind = b.kind === undefined ? 'baustelle' : b.kind;
    if (!KINDS.includes(kind)) return reply.code(400).send({ error: 'Art ungültig' });
    if (kind !== 'haendler' && req.user.role !== 'admin') return reply.code(403).send({ error: 'Nur für den Chef' });
    if (kind === 'haendler' && req.user.role !== 'admin' && (b.customer_id != null || b.create_customer || b.color !== undefined || b.radius_m != null)) {
      return reply.code(403).send({ error: 'Nur für den Chef' });
    }
    const name = text(b.name);
    if (!name) return reply.code(400).send({ error: 'Name fehlt' });
    const placeErr = checkPlace(b);
    if (placeErr) return reply.code(400).send({ error: placeErr });
    if (b.radius_m != null && (!isNum(b.radius_m) || b.radius_m < 20 || b.radius_m > 2000)) {
      return reply.code(400).send({ error: 'Radius muss zwischen 20 und 2000 Metern liegen' });
    }
    if (b.customer_id != null && !db.prepare('SELECT 1 FROM customers WHERE id = ?').get(Number(b.customer_id))) {
      return reply.code(400).send({ error: 'Kunde nicht gefunden' });
    }
    let customerId = kind === 'haendler' ? null : (b.customer_id ?? null);
    if (kind === 'baustelle' && customerId == null && b.create_customer === true) {
      const c = db.prepare('INSERT INTO customers (name, address) VALUES (?, ?)').run(name, text(b.address, 300));
      customerId = Number(c.lastInsertRowid);
    }
    let color = b.color;
    if (color != null && !COLOR_RE.test(color)) return reply.code(400).send({ error: 'Farbe ungültig' });
    if (color == null && kind === 'haendler') color = HAENDLER_COLOR;
    if (color == null) {
      const used = new Set(db.prepare('SELECT color FROM sites WHERE archived = 0').all().map((r) => r.color.toUpperCase()));
      color = SITE_COLORS.find((c) => !used.has(c.toUpperCase())) ?? SITE_COLORS[used.size % SITE_COLORS.length];
    }
    const info = db
      .prepare('INSERT INTO sites (customer_id, name, address, lat, lng, radius_m, color, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(customerId, name, text(b.address, 300), b.lat ?? null, b.lng ?? null, b.radius_m ?? null, color.toUpperCase(), kind);
    const radius = getSettings(db).site_radius_m;
    return reply.code(201).send(siteRow(db.prepare(`${SITE_SELECT} WHERE s.id = ?`).get(Number(info.lastInsertRowid)), radius));
  });

  app.patch('/api/sites/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM sites WHERE id = ?').get(id);
    if (!row) return reply.code(404).send({ error: 'Baustelle nicht gefunden' });
    const b = req.body ?? {};
    if (row.system && Object.keys(b).some((k) => !['active', 'color'].includes(k))) {
      return reply.code(400).send({ error: 'Lager und Firma werden in den Einstellungen verwaltet. Hier kannst du nur Farbe und „aktiv“ ändern.' });
    }
    const name = b.name === undefined ? row.name : text(b.name);
    if (!name) return reply.code(400).send({ error: 'Name fehlt' });
    const placeErr = checkPlace(b);
    if (placeErr) return reply.code(400).send({ error: placeErr });
    if (b.radius_m != null && (!isNum(b.radius_m) || b.radius_m < 20 || b.radius_m > 2000)) {
      return reply.code(400).send({ error: 'Radius muss zwischen 20 und 2000 Metern liegen' });
    }
    if (b.customer_id != null && !db.prepare('SELECT 1 FROM customers WHERE id = ?').get(Number(b.customer_id))) {
      return reply.code(400).send({ error: 'Kunde nicht gefunden' });
    }
    if (b.color !== undefined && !COLOR_RE.test(b.color)) return reply.code(400).send({ error: 'Farbe ungültig' });
    if (b.kind !== undefined && !KINDS.includes(b.kind)) return reply.code(400).send({ error: 'Art ungültig' });
    const pick = (key, current) => (b[key] === undefined ? current : b[key]);
    db.prepare(
      `UPDATE sites SET customer_id = ?, name = ?, address = ?, lat = ?, lng = ?, radius_m = ?, color = ?, active = ?, archived = ?, kind = ? WHERE id = ?`,
    ).run(
      pick('customer_id', row.customer_id) ?? null,
      name,
      b.address === undefined ? row.address : text(b.address, 300),
      pick('lat', row.lat) ?? null,
      pick('lng', row.lng) ?? null,
      pick('radius_m', row.radius_m) ?? null,
      (pick('color', row.color)).toUpperCase(),
      b.active === undefined ? row.active : b.active ? 1 : 0,
      b.archived === undefined ? row.archived : b.archived ? 1 : 0,
      pick('kind', row.kind ?? 'baustelle'),
      id,
    );
    const radius = getSettings(db).site_radius_m;
    return siteRow(db.prepare(`${SITE_SELECT} WHERE s.id = ?`).get(id), radius);
  });

  // Position einer Baustelle, des Lagers oder der Firma setzen (zum Beispiel vom Handy vor Ort).
  app.post('/api/sites/:id/position', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM sites WHERE id = ?').get(id);
    if (!row) return reply.code(404).send({ error: 'Baustelle nicht gefunden' });
    const b = req.body ?? {};
    if (!isNum(b.lat) || !isNum(b.lng) || Math.abs(b.lat) > 90 || Math.abs(b.lng) > 180) {
      return reply.code(400).send({ error: 'Koordinaten ungültig' });
    }
    if (row.system) {
      // Lager und Firma: Die Position steht in den Einstellungen.
      const cur = getSettings(db)[row.system] ?? {};
      setSetting(db, row.system, { lat: b.lat, lng: b.lng, radius_m: cur.radius_m ?? 100 });
      ensureSystemSites(db);
    } else {
      db.prepare('UPDATE sites SET lat = ?, lng = ? WHERE id = ?').run(b.lat, b.lng, id);
    }
    return siteRow(db.prepare(`${SITE_SELECT} WHERE s.id = ?`).get(id), getSettings(db).site_radius_m);
  });

  // Zusätzlichen Punkt zu einem Ort merken (Parkplatz, andere Seite). Jeder angemeldete Mitarbeiter darf das,
  // aber nur in der Nähe des Ortes, damit nichts Falsches gelernt wird.
  app.post('/api/sites/:id/points', { preHandler: requireUser }, async (req, reply) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM sites WHERE id = ?').get(id);
    if (!row) return reply.code(404).send({ error: 'Ort nicht gefunden' });
    if (row.system) return reply.code(400).send({ error: 'Lager und Firma haben feste Orte.' });
    const b = req.body ?? {};
    if (!isNum(b.lat) || !isNum(b.lng) || Math.abs(b.lat) > 90 || Math.abs(b.lng) > 180) {
      return reply.code(400).send({ error: 'Koordinaten ungültig' });
    }
    const known = [{ lat: row.lat, lng: row.lng }, ...db.prepare('SELECT lat, lng FROM site_points WHERE site_id = ?').all(id)].filter((p) => p.lat != null && p.lng != null);
    const dist = Math.min(...known.map((p) => distanceM(p.lat, p.lng, b.lat, b.lng)));
    if (known.length && dist > MAX_EXTRA_POINT_DIST_M) return reply.code(422).send({ error: 'Der Punkt ist zu weit vom Ort entfernt.' });
    if (known.length && dist < MIN_EXTRA_POINT_DIST_M) return siteRow(db.prepare(`${SITE_SELECT} WHERE s.id = ?`).get(id), getSettings(db).site_radius_m); // schon abgedeckt
    const count = db.prepare('SELECT COUNT(*) AS n FROM site_points WHERE site_id = ?').get(id).n;
    if (count >= 10) return reply.code(422).send({ error: 'Dieser Ort hat schon 10 zusätzliche Punkte.' });
    db.prepare('INSERT INTO site_points (site_id, lat, lng) VALUES (?, ?, ?)').run(id, b.lat, b.lng);
    return reply.code(201).send(siteRow(db.prepare(`${SITE_SELECT} WHERE s.id = ?`).get(id), getSettings(db).site_radius_m));
  });

  app.delete('/api/sites/:id/points/:pid', { preHandler: requireAdmin }, async (req, reply) => {
    const info = db.prepare('DELETE FROM site_points WHERE id = ? AND site_id = ?').run(Number(req.params.pid), Number(req.params.id));
    if (!info.changes) return reply.code(404).send({ error: 'Punkt nicht gefunden' });
    return { ok: true };
  });

  // Art (Baustelle oder Händler) ändern. Für das Handy, das kein PATCH kann.
  app.post('/api/sites/:id/kind', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM sites WHERE id = ?').get(id);
    if (!row) return reply.code(404).send({ error: 'Ort nicht gefunden' });
    if (row.system) return reply.code(400).send({ error: 'Lager und Firma sind feste Orte.' });
    const kind = req.body?.kind;
    if (!KINDS.includes(kind)) return reply.code(400).send({ error: 'Art ungültig' });
    // Ein Händler hat keinen Kunden. Bei der Änderung zur Baustelle behält er seine braune Farbe nicht.
    let color = row.color;
    if (kind === 'baustelle' && row.color.toUpperCase() === HAENDLER_COLOR) {
      const used = new Set(db.prepare('SELECT color FROM sites WHERE archived = 0').all().map((r) => r.color.toUpperCase()));
      color = SITE_COLORS.find((c) => !used.has(c.toUpperCase())) ?? SITE_COLORS[used.size % SITE_COLORS.length];
    }
    if (kind === 'haendler') db.prepare('UPDATE sites SET kind = ?, customer_id = NULL, color = ? WHERE id = ?').run(kind, row.color.toUpperCase() === HAENDLER_COLOR ? row.color : HAENDLER_COLOR, id);
    else db.prepare('UPDATE sites SET kind = ?, color = ? WHERE id = ?').run(kind, color.toUpperCase(), id);
    return siteRow(db.prepare(`${SITE_SELECT} WHERE s.id = ?`).get(id), getSettings(db).site_radius_m);
  });

  // Name ändern und/oder einen Kunden mit dem Namen der Baustelle anlegen. Für das Handy, das kein PATCH kann.
  app.post('/api/sites/:id/edit', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM sites WHERE id = ?').get(id);
    if (!row) return reply.code(404).send({ error: 'Ort nicht gefunden' });
    if (row.system) return reply.code(400).send({ error: 'Lager und Firma sind feste Orte.' });
    const b = req.body ?? {};
    let name = row.name;
    if (b.name !== undefined) {
      name = text(b.name);
      if (!name) return reply.code(400).send({ error: 'Name fehlt' });
    }
    let customerId = row.customer_id;
    if (b.create_customer === true && customerId == null && row.kind !== 'haendler') {
      const c = db.prepare('INSERT INTO customers (name, address) VALUES (?, ?)').run(name, row.address ?? null);
      customerId = Number(c.lastInsertRowid);
    }
    db.prepare('UPDATE sites SET name = ?, customer_id = ? WHERE id = ?').run(name, customerId, id);
    return siteRow(db.prepare(`${SITE_SELECT} WHERE s.id = ?`).get(id), getSettings(db).site_radius_m);
  });

  app.delete('/api/sites/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number(req.params.id);
    if (!db.prepare('SELECT 1 FROM sites WHERE id = ?').get(id)) {
      return reply.code(404).send({ error: 'Baustelle nicht gefunden' });
    }
    if (db.prepare('SELECT 1 FROM sites WHERE id = ? AND system IS NOT NULL').get(id)) {
      return reply.code(409).send({ error: 'Lager und Firma sind feste Orte und können nicht gelöscht werden.' });
    }
    if (db.prepare('SELECT 1 FROM segments WHERE site_id = ?').get(id)) {
      return reply.code(409).send({ error: 'Für diese Baustelle sind schon Zeiten gebucht. Bitte archiviere sie stattdessen, sonst gehen Stunden verloren.' });
    }
    db.prepare('DELETE FROM site_points WHERE site_id = ?').run(id);
    db.prepare('DELETE FROM sites WHERE id = ?').run(id);
    return { ok: true };
  });

  app.get('/api/maplink', { preHandler: requireAdmin }, async (req, reply) => {
    try {
      return await resolveMapLink(req.query.url, fetchImpl);
    } catch (err) {
      if (err.status) return reply.code(err.status).send({ error: err.message });
      return reply.code(502).send({ error: 'Der Link konnte nicht geöffnet werden. Du kannst die Koordinaten auch von Hand eintragen.' });
    }
  });

  // --- Koordinaten aus einer Adresse suchen (OpenStreetMap, über den Server) ---
  let lastGeocode = 0;
  const cache = new Map();
  app.get('/api/geocode', { preHandler: requireAdmin }, async (req, reply) => {
    const q = text(req.query.q, 200);
    if (!q || q.length < 4) return reply.code(400).send({ error: 'Bitte eine Adresse eingeben' });
    if (cache.has(q)) return cache.get(q);
    // Der Kartendienst erlaubt höchstens eine Anfrage pro Sekunde.
    const wait = lastGeocode + 1100 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastGeocode = Date.now();
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&countrycodes=de&addressdetails=0&q=${encodeURIComponent(q)}`;
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': 'Spur-Zeiterfassung/0.1 (https://github.com/ostash-cod/Spur)', 'Accept-Language': 'de' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Status ${res.status}`);
      const data = await res.json();
      const out = data
        .map((d) => ({ label: String(d.display_name), lat: Number(d.lat), lng: Number(d.lon) }))
        .filter((d) => Number.isFinite(d.lat) && Number.isFinite(d.lng));
      if (cache.size > 200) cache.clear();
      cache.set(q, out);
      return out;
    } catch {
      return reply.code(502).send({ error: 'Die Adresssuche ist gerade nicht erreichbar. Du kannst die Koordinaten auch von Hand eintragen.' });
    }
  });
}
