import Fastify from 'fastify';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import { registerSiteRoutes } from './sites.js';
import { registerReportRoutes } from './report-routes.js';
import { registerReleaseRoutes } from './releases.js';
import { registerNoteRoutes } from './notes.js';
import { registerSheetRoutes } from './sheets.js';
import { registerWeekSheetRoutes } from './weeksheets.js';
import { registerMapsRoutes } from './maps.js';
import { registerClockodoRoutes } from './clockodo.js';
import { registerKmSheetRoutes } from './kmsheets.js';
import { registerAgentRoutes } from './agent.js';
import { registerLotseRoutes } from './lotse.js';
import { registerBillingRoutes } from './billing.js';
import { registerReceiptRoutes } from './receipts.js';
import { registerPayrollRoutes } from './payroll.js';
import { registerExtraRoutes } from './extras.js';
import { registerSitePageRoutes } from './sitepage.js';
import { dateKey } from './report.js';
import { snapshotDay, syncSheet, restoreDay, hasOriginal } from './daysync.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { getSettings, setSetting, DEFAULT_SETTINGS, ensureSystemSites, mayUploadPoints, logChange } from './db.js';
import {
  candidateHashes,
  createUser,
  foldCode,
  hashCode,
  hashToken,
  newToken,
  publicUser,
  rotateCode,
} from './auth.js';

const LANGUAGES = ['de', 'ru', 'uk'];
const MAX_FAILED_LOGINS = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isNumOrNull = (v) => v === null || isNum(v);

// Prüft eine Einstellung. Gibt den bereinigten Wert zurück oder wirft einen Fehler mit deutscher Meldung.
const VALIDATORS = {
  company(v) {
    if (typeof v?.name !== 'string' || typeof v?.address !== 'string') {
      throw new Error('Firma braucht Name und Adresse');
    }
    const email = typeof v.email === 'string' ? v.email.trim().slice(0, 200) : '';
    return { name: v.name.trim(), address: v.address.trim(), email };
  },
  firma: place,
  lager: place,
  site_radius_m: positiveNumber('Radius der Baustellen'),
  unknown_place_minutes: positiveNumber('Minuten für unbekannte Orte'),
  km_rate_customer: positiveNumber('Kilometersatz Kunde'),
  km_rate_employee: positiveNumber('Kilometergeld Mitarbeiter'),
  phone_points_hours(v) {
    if (!Number.isInteger(v) || v < 24 || v > 168) throw new Error('Löschfrist auf dem Handy: 24 bis 168 Stunden');
    return v;
  },
  server_route_days(v) {
    if (!Number.isInteger(v) || (v !== 0 && (v < 7 || v > 14))) throw new Error('Weg auf dem Server: 0 (aus) oder 7 bis 14 Tage');
    return v;
  },
  break_rules(v) {
    if (!Array.isArray(v) || v.length === 0) throw new Error('Pausenregel fehlt');
    const rules = v.map((r) => {
      if (!Array.isArray(r) || r.length !== 2 || !isNum(r[0]) || !isNum(r[1]) || r[0] <= 0 || r[1] < 0) {
        throw new Error('Pausenregel: je Zeile [ab Stunden, Pause in Minuten]');
      }
      return [r[0], r[1]];
    });
    rules.sort((a, b) => a[0] - b[0]);
    return rules;
  },
};

function place(v) {
  if (!isNumOrNull(v?.lat) || !isNumOrNull(v?.lng) || !isNum(v?.radius_m) || v.radius_m <= 0) {
    throw new Error('Ort braucht lat, lng (oder leer) und einen Radius in Metern');
  }
  if ((v.lat === null) !== (v.lng === null)) throw new Error('Breite und Länge nur zusammen leer lassen');
  if (v.lat !== null && (v.lat < -90 || v.lat > 90 || v.lng < -180 || v.lng > 180)) {
    throw new Error('Koordinaten außerhalb des gültigen Bereichs');
  }
  return { lat: v.lat, lng: v.lng, radius_m: v.radius_m };
}

function positiveNumber(label) {
  return (v) => {
    if (!isNum(v) || v <= 0) throw new Error(`${label} muss eine Zahl größer 0 sein`);
    return v;
  };
}

export async function buildApp({ db, staticDir, logger = false, fetchImpl, apkDir, photoDir } = {}) {
  const PHOTO_DIR = photoDir ?? process.env.SPUR_PHOTO_DIR ?? mkdtempSync(join(tmpdir(), 'spur-photos-'));
  const APK_DIR = apkDir ?? process.env.SPUR_APK_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'apk');
  // Hinter dem Webserver (Caddy) kommt die echte Adresse des Handys im Kopf der Anfrage.
  const app = Fastify({ logger, trustProxy: process.env.SPUR_TRUST_PROXY === '1' });
  const failedLogins = new Map(); // ip -> [Zeitstempel]

  if (staticDir) {
    await app.register(fastifyStatic, { root: staticDir, prefix: '/' });
  }

  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
  });

  // Anmeldung prüfen: Authorization: Bearer <token>
  async function requireUser(req, reply) {
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const row = token
      ? db
          .prepare(
            `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
             WHERE s.token_hash = ? AND u.active = 1`,
          )
          .get(hashToken(token))
      : undefined;
    if (!row) return reply.code(401).send({ error: 'Nicht angemeldet' });
    db.prepare("UPDATE sessions SET last_used = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE token_hash = ?").run(
      hashToken(token),
    );
    req.user = row;
  }

  async function requireAdmin(req, reply) {
    const denied = await requireUser(req, reply);
    if (denied) return denied;
    if (req.user.role !== 'admin') return reply.code(403).send({ error: 'Nur für den Chef' });
  }

  app.post('/api/login', async (req, reply) => {
    const ip = req.ip;
    const now = Date.now();
    const recent = (failedLogins.get(ip) ?? []).filter((t) => now - t < LOGIN_WINDOW_MS);
    if (recent.length >= MAX_FAILED_LOGINS) {
      return reply.code(429).send({ error: 'Zu viele Versuche. Bitte in 15 Minuten noch einmal.' });
    }
    const hashes = candidateHashes(req.body?.code);
    const user = db
      .prepare(`SELECT * FROM users WHERE code_hash IN (${hashes.map(() => '?').join(',')}) AND active = 1`)
      .get(...hashes);
    if (!user) {
      recent.push(now);
      failedLogins.set(ip, recent);
      return reply.code(401).send({ error: 'Zugangscode stimmt nicht' });
    }
    failedLogins.delete(ip);
    const { token, tokenHash } = newToken();
    db.prepare('INSERT INTO sessions (token_hash, user_id) VALUES (?, ?)').run(tokenHash, user.id);
    return { token, user: publicUser(user) };
  });

  app.post('/api/logout', { preHandler: requireUser }, async (req) => {
    const token = req.headers.authorization.slice(7);
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
    return { ok: true };
  });

  // upload_points: ob das Handy rohe GPS-Punkte schicken soll (Variante C: nein, außer Testmodus oder Variante B).
  app.get('/api/me', { preHandler: requireUser }, async (req) => ({
    ...publicUser(req.user),
    upload_points: mayUploadPoints(db, req.user),
    points_hours: Number(getSettings(db).phone_points_hours) || 48,
  }));

  // Bestätigung des Datenschutzhinweises in der App („Ich habe die Information gelesen“). Nur Beleg, keine Einwilligung.
  app.post('/api/me/notice', { preHandler: requireUser }, async (req, reply) => {
    const v = typeof req.body?.version === 'string' ? req.body.version.trim().slice(0, 40) : '';
    const lang = ['de', 'uk', 'ru'].includes(req.body?.lang) ? req.body.lang : 'de';
    if (!v) return reply.code(400).send({ error: 'Version fehlt' });
    const at = Number.isFinite(req.body?.at) && req.body.at > 0 && req.body.at <= Date.now() + 60000 ? req.body.at : Date.now();
    db.prepare('UPDATE users SET notice_version = ?, notice_at = ?, notice_lang = ? WHERE id = ?').run(v, at, lang, req.user.id);
    return { ok: true };
  });

  // Einwilligung für die GPS-Hilfe oder ihr Widerruf (granted: false). Jede Meldung bleibt im Verlauf, der aktuelle Stand steht beim Mitarbeiter.
  app.post('/api/me/gps-consent', { preHandler: requireUser }, async (req, reply) => {
    const v = typeof req.body?.version === 'string' ? req.body.version.trim().slice(0, 40) : '';
    const lang = ['de', 'uk', 'ru'].includes(req.body?.lang) ? req.body.lang : 'de';
    if (!v || typeof req.body?.granted !== 'boolean') return reply.code(400).send({ error: 'Angaben fehlen' });
    const now = Date.now();
    const at = Number.isFinite(req.body?.at) && req.body.at > 0 && req.body.at <= now + 60000 ? req.body.at : now;
    const granted = req.body.granted;
    db.prepare('INSERT INTO gps_consents (user_id, version, lang, granted, at, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(req.user.id, v, lang, granted ? 1 : 0, at, now);
    db.prepare('UPDATE users SET gps_consent_version = ?, gps_consent_at = ? WHERE id = ?').run(granted ? v : null, granted ? at : null, req.user.id);
    return { ok: true };
  });

  // --- Mitarbeiter (nur Chef) ---
  app.get('/api/users', { preHandler: requireAdmin }, async () =>
    db.prepare('SELECT * FROM users ORDER BY role, name').all().map(publicUser),
  );

  app.post('/api/users', { preHandler: requireAdmin }, async (req, reply) => {
    const b = req.body ?? {};
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name) return reply.code(400).send({ error: 'Name fehlt' });
    const language = b.language ?? 'de';
    if (!LANGUAGES.includes(language)) {
      return reply.code(400).send({ error: 'Sprache muss de, ru oder uk sein' });
    }
    const { id, code } = createUser(db, { name, language, uses_private_car: !!b.uses_private_car });
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    return reply.code(201).send({ user: publicUser(row), code });
  });

  app.patch('/api/users/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!row) return reply.code(404).send({ error: 'Mitarbeiter nicht gefunden' });
    const b = req.body ?? {};
    const next = {
      name: typeof b.name === 'string' && b.name.trim() ? b.name.trim() : row.name,
      language: b.language ?? row.language,
      uses_private_car: b.uses_private_car === undefined ? row.uses_private_car : b.uses_private_car ? 1 : 0,
      active: b.active === undefined ? row.active : b.active ? 1 : 0,
      can_receipts: b.can_receipts === undefined ? row.can_receipts : b.can_receipts ? 1 : 0,
      home_km: b.home_km === undefined ? row.home_km : b.home_km === null || b.home_km === '' ? null : Number(b.home_km),
      gps_test: b.gps_test === undefined ? row.gps_test : b.gps_test ? 1 : 0,
      start_address: b.start_address === undefined ? row.start_address : String(b.start_address ?? '').trim().slice(0, 200) || null,
    };
    if (next.gps_test && row.role !== 'admin') {
      return reply.code(400).send({ error: 'Der Testmodus mit Karte ist nur für den Chef' });
    }
    if (next.home_km !== null && next.home_km !== undefined && !(next.home_km >= 0 && next.home_km <= 500)) {
      return reply.code(400).send({ error: 'Kilometer müssen zwischen 0 und 500 liegen' });
    }
    if (!LANGUAGES.includes(next.language)) {
      return reply.code(400).send({ error: 'Sprache muss de, ru oder uk sein' });
    }
    if (id === req.user.id && !next.active) {
      return reply.code(400).send({ error: 'Du kannst dich nicht selbst deaktivieren' });
    }
    db.prepare('UPDATE users SET name = ?, language = ?, uses_private_car = ?, active = ?, can_receipts = ?, home_km = ?, gps_test = ?, start_address = ? WHERE id = ?').run(
      next.name,
      next.language,
      next.uses_private_car,
      next.active,
      next.can_receipts,
      next.home_km ?? null,
      next.gps_test,
      next.start_address ?? null,
      id,
    );
    if (!next.active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    return publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
  });

  app.post('/api/users/:id/new-code', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number(req.params.id);
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) {
      return reply.code(404).send({ error: 'Mitarbeiter nicht gefunden' });
    }
    return { code: rotateCode(db, id) };
  });

  // Chef legt für sich oder einen Mitarbeiter einen eigenen Code fest (mindestens 12 Zeichen).
  app.put('/api/users/:id/code', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number(req.params.id);
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) {
      return reply.code(404).send({ error: 'Mitarbeiter nicht gefunden' });
    }
    const raw = req.body?.code;
    const norm = foldCode(raw);
    if (norm.length < 12) {
      return reply.code(400).send({ error: 'Der Code braucht mindestens 12 Buchstaben oder Zahlen (Leerzeichen und Striche zählen nicht).' });
    }
    if (norm.length > 64) return reply.code(400).send({ error: 'Der Code ist zu lang (höchstens 64 Zeichen).' });
    if (/^(.)\1+$/u.test(norm)) return reply.code(400).send({ error: 'Der Code ist zu einfach.' });
    try {
      db.prepare('UPDATE users SET code_hash = ? WHERE id = ?').run(hashCode(raw), id);
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) return reply.code(409).send({ error: 'Dieser Code ist schon vergeben.' });
      throw err;
    }
    // Andere Anmeldungen dieses Mitarbeiters enden. Die aktuelle Anmeldung des Chefs bleibt.
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(id, hashToken(req.headers.authorization.slice(7)));
    return { ok: true };
  });

  // --- Einstellungen ---
  app.get('/api/settings', { preHandler: requireUser }, async () => getSettings(db));

  app.put('/api/settings', { preHandler: requireAdmin }, async (req, reply) => {
    const body = req.body ?? {};
    const clean = {};
    try {
      for (const [key, value] of Object.entries(body)) {
        if (!(key in DEFAULT_SETTINGS)) throw new Error(`Unbekannte Einstellung: ${key}`);
        clean[key] = VALIDATORS[key](value);
      }
    } catch (err) {
      return reply.code(400).send({ error: err.message });
    }
    for (const [key, value] of Object.entries(clean)) setSetting(db, key, value);
    ensureSystemSites(db); // Lager und Firma folgen den Einstellungen
    return getSettings(db);
  });

  // --- Tage und GPS-Punkte (von der Handy-App) ---
  const MIN_TS = Date.UTC(2020, 0, 1);
  const MAX_TS = Date.UTC(2100, 0, 1);
  const validTs = (v) => Number.isInteger(v) && v >= MIN_TS && v <= MAX_TS;

  // Legt einen Tag an oder aktualisiert ihn (gleiche client_id = gleicher Tag).
  app.post('/api/days', { preHandler: requireUser }, async (req, reply) => {
    const b = req.body ?? {};
    if (typeof b.client_id !== 'string' || b.client_id.length < 8 || b.client_id.length > 64) {
      return reply.code(400).send({ error: 'client_id fehlt' });
    }
    if (!validTs(b.started_at)) return reply.code(400).send({ error: 'Startzeit ungültig' });
    if (b.ended_at != null && (!validTs(b.ended_at) || b.ended_at < b.started_at)) {
      return reply.code(400).send({ error: 'Endzeit ungültig' });
    }
    db.prepare(
      `INSERT INTO days (user_id, client_id, started_at, ended_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, client_id) DO UPDATE SET started_at = excluded.started_at, ended_at = excluded.ended_at WHERE days.chef_edited = 0`,
    ).run(req.user.id, b.client_id, b.started_at, b.ended_at ?? null);
    const row = db.prepare('SELECT id FROM days WHERE user_id = ? AND client_id = ?').get(req.user.id, b.client_id);
    return { id: row.id };
  });

  app.post('/api/days/:id/points', { preHandler: requireUser }, async (req, reply) => {
    const day = db.prepare('SELECT id FROM days WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
    if (!day) return reply.code(404).send({ error: 'Tag nicht gefunden' });
    const points = req.body?.points;
    if (!Array.isArray(points) || points.length === 0 || points.length > 500) {
      return reply.code(400).send({ error: 'Es werden 1 bis 500 Punkte erwartet' });
    }
    for (const p of points) {
      if (!validTs(p?.ts) || !isNum(p?.lat) || !isNum(p?.lng) || Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180) {
        return reply.code(400).send({ error: 'Ungültiger Punkt' });
      }
    }
    // Variante C: Der Server speichert keine rohen Punkte. Ältere Apps bekommen trotzdem eine Erfolgsmeldung,
    // damit sie die Punkte als erledigt markieren und der Abgleich der Abschnitte nicht hängen bleibt.
    if (!mayUploadPoints(db, req.user)) return { added: 0, dropped: points.length };
    const insert = db.prepare('INSERT OR IGNORE INTO points (day_id, ts, lat, lng, acc) VALUES (?, ?, ?, ?, ?)');
    let added = 0;
    db.exec('BEGIN');
    try {
      for (const p of points) {
        added += Number(insert.run(day.id, p.ts, p.lat, p.lng, isNum(p.acc) ? p.acc : null).changes);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return { added };
  });

  // Zeitabschnitte (auf welcher Baustelle von wann bis wann), vom Handy; gleiche client_id = gleicher Abschnitt.
  app.post('/api/days/:id/segments', { preHandler: requireUser }, async (req, reply) => {
    const day = db.prepare('SELECT id FROM days WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
    if (!day) return reply.code(404).send({ error: 'Tag nicht gefunden' });
    const list = req.body?.segments;
    if (!Array.isArray(list) || list.length === 0 || list.length > 200) {
      return reply.code(400).send({ error: 'Es werden 1 bis 200 Abschnitte erwartet' });
    }
    const KINDS = ['work', 'travel', 'private', 'break'];
    const ACTIVITIES = ['besichtigung', 'aufmass', 'besprechung', 'sonstiges'];
    for (const s of list) {
      if (typeof s?.client_id !== 'string' || s.client_id.length < 8 || s.client_id.length > 64) return reply.code(400).send({ error: 'client_id fehlt' });
      if (!validTs(s.started_at) || (s.ended_at != null && (!validTs(s.ended_at) || s.ended_at < s.started_at))) return reply.code(400).send({ error: 'Zeit ungültig' });
      if (!KINDS.includes(s.kind ?? 'work')) return reply.code(400).send({ error: 'Art ungültig' });
      if (s.site_id != null && !db.prepare('SELECT 1 FROM sites WHERE id = ?').get(Number(s.site_id))) return reply.code(400).send({ error: 'Baustelle nicht gefunden' });
    }
    const upsert = db.prepare(
      `INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at, source, activity, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(day_id, client_id) DO UPDATE SET site_id = excluded.site_id, kind = excluded.kind, started_at = excluded.started_at, ended_at = excluded.ended_at, activity = excluded.activity, updated_at = excluded.created_at
       WHERE segments.chef_edited = 0 AND segments.deleted_at IS NULL`,
    );
    const now = Date.now();
    db.exec('BEGIN');
    try {
      for (const s of list) upsert.run(day.id, s.client_id, s.site_id ?? null, s.kind ?? 'work', s.started_at, s.ended_at ?? null, s.source === 'auto' ? 'auto' : 'manual', ACTIVITIES.includes(s.activity) ? s.activity : null, now);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return { saved: list.length };
  });

  // Chef ändert einen Abschnitt: Zeiten, Baustelle, Art, Abrechnung eines Termins ('bill' | 'free' | 'hide').
  // Änderungen werden nur protokolliert, wenn der Betriebsschalter protocol_changes an ist (Standard aus). Danach überschreibt das Handy den Abschnitt nicht mehr.
  const SEG_KINDS = ['work', 'break', 'private'];
  const segById = (id) => db.prepare('SELECT * FROM segments WHERE id = ? AND deleted_at IS NULL').get(id);
  const overlaps = (dayId, start, end, exceptId) =>
    db.prepare('SELECT 1 FROM segments WHERE day_id = ? AND id != ? AND deleted_at IS NULL AND kind != ? AND started_at < ? AND COALESCE(ended_at, ?) > ?')
      .get(dayId, exceptId, 'travel', end, Number.MAX_SAFE_INTEGER, start);
  const widenDay = (dayId, start, end, by) => {
    const d = db.prepare('SELECT * FROM days WHERE id = ?').get(dayId);
    if (start < d.started_at) {
      logChange(db, { item: 'day', itemId: d.id, field: 'started_at', oldValue: d.started_at, newValue: start, by });
      db.prepare('UPDATE days SET started_at = ?, chef_edited = 1 WHERE id = ?').run(start, d.id);
    }
    if (d.ended_at != null && end > d.ended_at) {
      logChange(db, { item: 'day', itemId: d.id, field: 'ended_at', oldValue: d.ended_at, newValue: end, by });
      db.prepare('UPDATE days SET ended_at = ?, chef_edited = 1 WHERE id = ?').run(end, d.id);
    }
  };

  app.patch('/api/segments/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const seg = segById(Number(req.params.id));
    if (!seg) return reply.code(404).send({ error: 'Abschnitt nicht gefunden' });
    const b = req.body ?? {};
    const next = {
      started_at: b.started_at === undefined ? seg.started_at : b.started_at,
      ended_at: b.ended_at === undefined ? seg.ended_at : b.ended_at,
      site_id: b.site_id === undefined ? seg.site_id : b.site_id,
      kind: b.kind === undefined ? seg.kind : b.kind,
      billing: b.billing === undefined ? seg.billing : b.billing,
    };
    if (next.billing !== null && !['bill', 'free', 'hide'].includes(next.billing)) return reply.code(400).send({ error: 'Abrechnung ungültig' });
    const onlyBilling = ['started_at', 'ended_at', 'site_id', 'kind'].every((f) => b[f] === undefined);
    snapshotDay(db, seg.day_id);
    if (onlyBilling) {
      logChange(db, { item: 'segment', itemId: seg.id, field: 'billing', oldValue: seg.billing, newValue: next.billing, by: req.user.id });
      db.prepare('UPDATE segments SET billing = ? WHERE id = ?').run(next.billing, seg.id);
      return { ok: true };
    }
    if (!validTs(next.started_at) || !validTs(next.ended_at)) return reply.code(400).send({ error: 'Beginn und Ende werden gebraucht' });
    if (next.ended_at <= next.started_at) return reply.code(400).send({ error: 'Das Ende muss nach dem Beginn liegen' });
    if (next.ended_at - next.started_at > 24 * 3600000) return reply.code(400).send({ error: 'Ein Abschnitt kann höchstens 24 Stunden dauern' });
    if (seg.kind !== 'travel' && !SEG_KINDS.includes(next.kind)) return reply.code(400).send({ error: 'Art ungültig' });
    if (next.site_id != null && !db.prepare('SELECT 1 FROM sites WHERE id = ?').get(Number(next.site_id))) return reply.code(400).send({ error: 'Baustelle nicht gefunden' });
    if (next.kind === 'work' && next.site_id == null) return reply.code(400).send({ error: 'Bitte eine Baustelle wählen' });
    if (next.kind !== 'work') next.site_id = null;
    // Überschneidung mit Nachbarn: erst fragen (409 mit Liste), mit adjust_neighbors werden sie kürzer, verschoben oder ausgeblendet.
    const clash = db.prepare('SELECT * FROM segments WHERE day_id = ? AND id != ? AND deleted_at IS NULL AND kind != ? AND started_at < ? AND COALESCE(ended_at, ?) > ? ORDER BY started_at')
      .all(seg.day_id, seg.id, 'travel', next.ended_at, Number.MAX_SAFE_INTEGER, next.started_at);
    const plan = clash.map((n) => {
      const nEnd = n.ended_at ?? Number.MAX_SAFE_INTEGER;
      if (n.started_at >= next.started_at && nEnd <= next.ended_at) return { id: n.id, action: 'remove', kind: n.kind, site_id: n.site_id, started_at: n.started_at, ended_at: n.ended_at };
      if (n.started_at < next.started_at && nEnd > next.ended_at) return { id: n.id, action: 'split', kind: n.kind, site_id: n.site_id, started_at: n.started_at, ended_at: n.ended_at };
      if (n.started_at < next.started_at) return { id: n.id, action: 'shorten', kind: n.kind, site_id: n.site_id, started_at: n.started_at, ended_at: n.ended_at, new_started_at: n.started_at, new_ended_at: next.started_at };
      return { id: n.id, action: 'shorten', kind: n.kind, site_id: n.site_id, started_at: n.started_at, ended_at: n.ended_at, new_started_at: next.ended_at, new_ended_at: n.ended_at };
    });
    if (plan.some((p) => p.action === 'split')) return reply.code(409).send({ error: 'Die Zeit liegt mitten in einem anderen Abschnitt. Bitte diesen erst teilen oder kürzer machen.' });
    if (plan.length && b.adjust_neighbors !== true) return reply.code(409).send({ error: 'Die Zeit überschneidet sich mit einem anderen Abschnitt an diesem Tag', neighbors: plan });
    db.exec('BEGIN');
    try {
      const nowN = Date.now();
      for (const p of plan) {
        if (p.action === 'remove') {
          logChange(db, { item: 'segment', itemId: p.id, field: 'deleted', oldValue: null, newValue: nowN, by: req.user.id });
          db.prepare('UPDATE segments SET deleted_at = ?, chef_edited = 1, updated_at = ? WHERE id = ?').run(nowN, nowN, p.id);
        } else {
          if (p.new_started_at !== p.started_at) logChange(db, { item: 'segment', itemId: p.id, field: 'started_at', oldValue: p.started_at, newValue: p.new_started_at, by: req.user.id });
          if (p.new_ended_at !== p.ended_at) logChange(db, { item: 'segment', itemId: p.id, field: 'ended_at', oldValue: p.ended_at, newValue: p.new_ended_at, by: req.user.id });
          db.prepare('UPDATE segments SET started_at = ?, ended_at = ?, chef_edited = 1, updated_at = ? WHERE id = ?').run(p.new_started_at, p.new_ended_at, nowN, p.id);
        }
      }
      for (const f of ['started_at', 'ended_at', 'site_id', 'kind', 'billing']) {
        logChange(db, { item: 'segment', itemId: seg.id, field: f, oldValue: seg[f], newValue: next[f], by: req.user.id });
      }
      db.prepare('UPDATE segments SET started_at = ?, ended_at = ?, site_id = ?, kind = ?, billing = ?, chef_edited = 1, updated_at = ? WHERE id = ?')
        .run(next.started_at, next.ended_at, next.site_id, next.kind, next.billing, Date.now(), seg.id);
      widenDay(seg.day_id, next.started_at, next.ended_at, req.user.id);
      // Der abgegebene Zettel bleibt die Grundlage für den Lohn: er zieht mit.
      const st = (o) => ({ from: o.started_at, to: o.ended_at, site_id: o.site_id, kind: o.kind });
      syncSheet(db, seg.day_id, [
        { before: st(seg), after: st(next) },
        ...plan.map((p) => ({ before: st(p), after: p.action === 'remove' ? null : { ...st(p), from: p.new_started_at, to: p.new_ended_at } })),
      ]);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return { ok: true };
  });

  // Chef legt einen Balken für einen Mitarbeiter an (Klick auf eine leere Stelle in der Wochenansicht), zum Beispiel wenn das Handy nicht lief.
  // Gehört zur Kundenabrechnung. Der Zettel des Mitarbeiters wird davon nicht verändert.
  app.post('/api/segments', { preHandler: requireAdmin }, async (req, reply) => {
    const b = req.body ?? {};
    const userId = Number(b.user_id);
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId)) return reply.code(400).send({ error: 'Mitarbeiter ungültig' });
    if (!validTs(b.started_at) || !validTs(b.ended_at)) return reply.code(400).send({ error: 'Beginn und Ende werden gebraucht' });
    if (b.ended_at <= b.started_at) return reply.code(400).send({ error: 'Das Ende muss nach dem Beginn liegen' });
    if (b.ended_at - b.started_at > 24 * 3600000) return reply.code(400).send({ error: 'Ein Abschnitt kann höchstens 24 Stunden dauern' });
    const kind = b.kind ?? 'work';
    if (!SEG_KINDS.includes(kind)) return reply.code(400).send({ error: 'Art ungültig' });
    const siteId = kind === 'work' ? Number(b.site_id) : null;
    if (kind === 'work' && (!siteId || !db.prepare('SELECT 1 FROM sites WHERE id = ?').get(siteId))) return reply.code(400).send({ error: 'Bitte eine Baustelle wählen' });
    const date = dateKey(b.started_at);
    const base = Date.parse(`${date}T00:00:00Z`);
    let day = db.prepare('SELECT * FROM days WHERE user_id = ? AND started_at >= ? AND started_at < ? ORDER BY started_at')
      .all(userId, base - 86400000, base + 2 * 86400000).find((d) => dateKey(d.started_at) === date);
    if (day && overlaps(day.id, b.started_at, b.ended_at, -1)) return reply.code(409).send({ error: 'Die Zeit überschneidet sich mit einem anderen Abschnitt an diesem Tag' });
    const now = Date.now();
    db.exec('BEGIN');
    try {
      if (!day) {
        const info = db.prepare('INSERT INTO days (user_id, client_id, started_at, ended_at, chef_edited) VALUES (?, ?, ?, ?, 1)')
          .run(userId, `chef-${now}-${Math.random().toString(36).slice(2, 10)}`, b.started_at, b.ended_at);
        day = { id: Number(info.lastInsertRowid) };
      } else {
        snapshotDay(db, day.id);
        widenDay(day.id, b.started_at, b.ended_at, req.user.id);
      }
      const info = db.prepare("INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at, source, chef_edited, created_at) VALUES (?, ?, ?, ?, ?, ?, 'manual', 1, ?)")
        .run(day.id, `chef-${now}-${Math.random().toString(36).slice(2, 10)}`, siteId, kind, b.started_at, b.ended_at, now);
      logChange(db, { item: 'segment', itemId: Number(info.lastInsertRowid), field: 'created', oldValue: null, newValue: b.started_at, by: req.user.id });
      db.exec('COMMIT');
      return reply.code(201).send({ ok: true, id: Number(info.lastInsertRowid), day_id: day.id });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  });

  // Chef teilt einen Abschnitt in zwei: der erste endet bei "at", der zweite beginnt dort (gleiche Baustelle, danach änderbar).
  app.post('/api/segments/:id/split', { preHandler: requireAdmin }, async (req, reply) => {
    const seg = segById(Number(req.params.id));
    if (!seg) return reply.code(404).send({ error: 'Abschnitt nicht gefunden' });
    const at = req.body?.at;
    if (seg.ended_at == null) return reply.code(400).send({ error: 'Ein laufender Abschnitt kann nicht geteilt werden' });
    if (!validTs(at) || at < seg.started_at + 60000 || at > seg.ended_at - 60000) return reply.code(400).send({ error: 'Die Teilung muss mindestens 1 Minute nach dem Beginn und vor dem Ende liegen' });
    const now = Date.now();
    snapshotDay(db, seg.day_id);
    db.exec('BEGIN');
    try {
      logChange(db, { item: 'segment', itemId: seg.id, field: 'ended_at', oldValue: seg.ended_at, newValue: at, by: req.user.id });
      db.prepare('UPDATE segments SET ended_at = ?, chef_edited = 1, updated_at = ? WHERE id = ?').run(at, now, seg.id);
      const info = db.prepare(
        `INSERT INTO segments (day_id, client_id, site_id, kind, started_at, ended_at, source, activity, billing, chef_edited, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, ?, 1, ?, ?)`,
      ).run(seg.day_id, `chef-split-${seg.id}-${at}`, seg.site_id, seg.kind, at, seg.ended_at, seg.activity, seg.billing, now, now);
      logChange(db, { item: 'segment', itemId: Number(info.lastInsertRowid), field: 'split_from', oldValue: null, newValue: seg.id, by: req.user.id });
      const stS = (f, t) => ({ from: f, to: t, site_id: seg.site_id, kind: seg.kind });
      syncSheet(db, seg.day_id, [{ before: stS(seg.started_at, seg.ended_at), after: [stS(seg.started_at, at), stS(at, seg.ended_at)] }]);
      db.exec('COMMIT');
      return { ok: true, id: Number(info.lastInsertRowid) };
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  });

  // Chef löscht einen Abschnitt: Er wird nur ausgeblendet, das Original bleibt in der Datenbank.
  app.delete('/api/segments/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const seg = segById(Number(req.params.id));
    if (!seg) return reply.code(404).send({ error: 'Abschnitt nicht gefunden' });
    const now = Date.now();
    snapshotDay(db, seg.day_id);
    db.exec('BEGIN');
    try {
      logChange(db, { item: 'segment', itemId: seg.id, field: 'deleted', oldValue: null, newValue: now, by: req.user.id });
      db.prepare('UPDATE segments SET deleted_at = ?, chef_edited = 1, updated_at = ? WHERE id = ?').run(now, now, seg.id);
      syncSheet(db, seg.day_id, [{ before: { from: seg.started_at, to: seg.ended_at, site_id: seg.site_id, kind: seg.kind }, after: null }]);
      // Am Rand des Tages wird der Tag kürzer, damit die gelöschte Zeit nicht als Fahrt zählt.
      // In der Mitte bleibt die Lücke (sie zählt dann als Fahrt zwischen zwei Orten).
      const d = db.prepare('SELECT * FROM days WHERE id = ?').get(seg.day_id);
      const rest = db.prepare('SELECT started_at, ended_at FROM segments WHERE day_id = ? AND deleted_at IS NULL ORDER BY started_at').all(seg.day_id);
      const EDGE = 2 * 60000;
      if (rest.length && d.ended_at != null && seg.ended_at != null && !rest.some((r) => r.started_at >= seg.started_at) && d.ended_at - seg.ended_at < EDGE) {
        logChange(db, { item: 'day', itemId: d.id, field: 'ended_at', oldValue: d.ended_at, newValue: seg.started_at, by: req.user.id });
        db.prepare('UPDATE days SET ended_at = ?, chef_edited = 1 WHERE id = ?').run(seg.started_at, d.id);
      } else if (rest.length && !rest.some((r) => r.started_at < seg.started_at) && seg.ended_at != null && seg.started_at - d.started_at < EDGE) {
        logChange(db, { item: 'day', itemId: d.id, field: 'started_at', oldValue: d.started_at, newValue: seg.ended_at, by: req.user.id });
        db.prepare('UPDATE days SET started_at = ?, chef_edited = 1 WHERE id = ?').run(seg.ended_at, d.id);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return { ok: true };
  });

  // Änderungen an einem Abschnitt (für "Erstellt … Letzte Änderung …").
  app.get('/api/segments/:id/history', { preHandler: requireAdmin }, async (req, reply) => {
    const seg = db.prepare('SELECT id, created_at, updated_at FROM segments WHERE id = ?').get(Number(req.params.id));
    if (!seg) return reply.code(404).send({ error: 'Abschnitt nicht gefunden' });
    const changes = db.prepare('SELECT field, changed_at FROM change_log WHERE item = ? AND item_id = ? ORDER BY id').all('segment', seg.id);
    return { created_at: seg.created_at, updated_at: seg.updated_at, changes: changes.length };
  });

  // Chef: Tage eines Mitarbeiters in einem Zeitraum (from/to in Millisekunden), mit allen Punkten.
  app.get('/api/days', { preHandler: requireAdmin }, async (req, reply) => {
    const userId = Number(req.query.user_id);
    const from = Number(req.query.from);
    const to = Number(req.query.to);
    if (!Number.isInteger(userId) || !validTs(from) || !validTs(to) || to < from) {
      return reply.code(400).send({ error: 'user_id, from und to werden gebraucht' });
    }
    const days = db
      .prepare('SELECT id, client_id, started_at, ended_at FROM days WHERE user_id = ? AND started_at >= ? AND started_at < ? ORDER BY started_at')
      .all(userId, from, to);
    const pointStmt = db.prepare('SELECT ts, lat, lng, acc FROM points WHERE day_id = ? ORDER BY ts');
    const segStmt = db.prepare('SELECT id, client_id, site_id, kind, started_at, ended_at, source, activity, billing, chef_edited, created_at, updated_at FROM segments WHERE day_id = ? AND deleted_at IS NULL ORDER BY started_at');
    const markStmt = db.prepare('SELECT started_at, mode, site_id FROM trip_marks WHERE day_id = ? ORDER BY started_at');
    return days.map((d) => ({ ...d, has_original: hasOriginal(db, d.id), points: pointStmt.all(d.id), segments: segStmt.all(d.id), trip_marks: markStmt.all(d.id) }));
  });

  // Chef: Tag auf den Originalzustand zurücksetzen (Abschnitte, Tagesgrenzen, Zettel), so wie er vor der ersten Änderung war.
  app.post('/api/days/:id/restore-original', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number(req.params.id);
    db.exec('BEGIN');
    try {
      const r = restoreDay(db, id);
      if (r.error) { db.exec('ROLLBACK'); return reply.code(r.code).send({ error: r.error }); }
      db.exec('COMMIT');
      return { ok: true };
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  });

  // Eine Fahrt am Desktop ändern: Streifen (Materialfahrt) wegnehmen oder einer anderen Baustelle zuordnen.
  // mode: 'normal' = normale Fahrt, 'material' = Materialfahrt für site_id, 'private' = Privatfahrt (grau, nicht für Kunden), 'auto' = zurück auf die automatische Erkennung.
  app.put('/api/days/:id/trip-mark', { preHandler: requireAdmin }, async (req, reply) => {
    const day = db.prepare('SELECT id FROM days WHERE id = ?').get(Number(req.params.id));
    if (!day) return reply.code(404).send({ error: 'Tag nicht gefunden' });
    const b = req.body ?? {};
    if (!validTs(b.started_at)) return reply.code(400).send({ error: 'Startzeit der Fahrt ungültig' });
    if (!['normal', 'material', 'private', 'auto'].includes(b.mode)) return reply.code(400).send({ error: 'Art ungültig' });
    const before = db.prepare('SELECT mode, site_id FROM trip_marks WHERE day_id = ? AND started_at = ?').get(day.id, b.started_at);
    logChange(db, { item: 'trip', itemId: day.id, field: `mode@${b.started_at}`, oldValue: before ? `${before.mode}:${before.site_id ?? ''}` : 'auto', newValue: b.mode === 'material' ? `material:${b.site_id}` : b.mode === 'auto' ? 'auto' : `${b.mode}:`, by: req.user.id });
    if (b.mode === 'auto') {
      db.prepare('DELETE FROM trip_marks WHERE day_id = ? AND started_at = ?').run(day.id, b.started_at);
      return { ok: true };
    }
    let siteId = null;
    if (b.mode === 'material') {
      siteId = Number(b.site_id);
      if (!db.prepare("SELECT 1 FROM sites WHERE id = ? AND kind = 'baustelle'").get(siteId)) {
        return reply.code(400).send({ error: 'Baustelle nicht gefunden' });
      }
    }
    db.prepare(
      `INSERT INTO trip_marks (day_id, started_at, mode, site_id) VALUES (?, ?, ?, ?)
       ON CONFLICT(day_id, started_at) DO UPDATE SET mode = excluded.mode, site_id = excluded.site_id`,
    ).run(day.id, b.started_at, b.mode, siteId);
    return { ok: true };
  });

  // App-Update: Die Handy-App fragt hier nach der neuesten Version und lädt die Datei selbst herunter.
  app.get('/api/app-version', async (req, reply) => {
    const file = join(APK_DIR, 'version.json');
    if (!existsSync(file) || !existsSync(join(APK_DIR, 'spur.apk'))) return reply.code(404).send({ error: 'Keine App-Datei hinterlegt' });
    try {
      const v = JSON.parse(readFileSync(file, 'utf8'));
      return { versionCode: Number(v.versionCode), versionName: String(v.versionName), size: statSync(join(APK_DIR, 'spur.apk')).size };
    } catch {
      return reply.code(500).send({ error: 'Versionsdatei unlesbar' });
    }
  });
  app.get('/api/app.apk', async (req, reply) => {
    const file = join(APK_DIR, 'spur.apk');
    if (!existsSync(file)) return reply.code(404).send({ error: 'Keine App-Datei hinterlegt' });
    reply.header('Content-Type', 'application/vnd.android.package-archive');
    reply.header('Content-Length', statSync(file).size);
    reply.header('Content-Disposition', 'attachment; filename="spur.apk"');
    return reply.send(createReadStream(file));
  });

  registerSiteRoutes(app, { db, requireUser, requireAdmin, fetchImpl });
  registerReportRoutes(app, { db, requireAdmin });
  registerReleaseRoutes(app, { db, requireAdmin });
  registerNoteRoutes(app, { db, requireUser, requireAdmin, photoDir: PHOTO_DIR });
  registerSheetRoutes(app, { db, requireUser, requireAdmin });
  registerWeekSheetRoutes(app, { db, requireUser, requireAdmin });
  registerMapsRoutes(app, { db, requireAdmin });
  registerClockodoRoutes(app, { db, requireAdmin });
  registerKmSheetRoutes(app, { db, requireAdmin });
  registerExtraRoutes(app, { db, requireAdmin, photoDir: PHOTO_DIR, fetchImpl });
  registerSitePageRoutes(app, { db, requireAdmin, photoDir: PHOTO_DIR });
  registerAgentRoutes(app, { db, requireAdmin });
  registerLotseRoutes(app, { db, requireAdmin, fetchImpl, apkDir: APK_DIR });
  registerBillingRoutes(app, { db, requireAdmin });
  registerPayrollRoutes(app, { db, requireAdmin });
  registerReceiptRoutes(app, { db, requireUser, requireAdmin, photoDir: PHOTO_DIR });

  // Sicherung: eine saubere Kopie der Datenbank zum Herunterladen (nur Chef). Fotos liegen separat und sind nicht dabei.
  app.get('/api/backup', { preHandler: requireAdmin }, async (req, reply) => {
    const dir = mkdtempSync(join(tmpdir(), 'spur-backup-'));
    const file = join(dir, 'spur.sqlite');
    try {
      db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
      const data = readFileSync(file);
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, (c) => (c === 'T' ? '_' : ''));
      reply.header('Content-Type', 'application/octet-stream');
      reply.header('Content-Disposition', `attachment; filename="spur-sicherung-${stamp}.sqlite"`);
      return reply.send(data);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  app.get('/api/health', async () => ({ ok: true }));

  return app;
}
