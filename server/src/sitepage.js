// Baustellen-Seite für den Kunden: ein fester Link pro Baustelle, ohne Ablauf. Der Kunde sieht nur Fotos, die Wladi freigegeben hat.
// Hier liegt auch die gemeinsame Foto-Ansicht (Kacheln und großes Foto zum Blättern) für /b/... und die 14-Tage-Links /f/...
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dateKey } from './report.js';
import { getSettings } from './db.js';

export const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const deDate = (d) => d.split('-').reverse().join('.');

/** Fotos einer Baustelle: direkt zugeordnet, oder ohne Zuordnung in der Zeit eines Balkens dieser Baustelle aufgenommen. */
export const sitePhotos = (db, siteId, from = 0, to = Number.MAX_SAFE_INTEGER) => db.prepare(
  `SELECT p.id, p.taken_at FROM photos p WHERE p.taken_at >= ? AND p.taken_at < ? AND (p.site_id = ? OR (p.site_id IS NULL AND EXISTS (
     SELECT 1 FROM segments s JOIN days d ON d.id = s.day_id WHERE d.user_id = p.user_id AND s.deleted_at IS NULL AND s.site_id = ? AND p.taken_at >= s.started_at AND p.taken_at < COALESCE(s.ended_at, d.ended_at, p.taken_at + 1))))
   ORDER BY p.taken_at`,
).all(from, to, siteId, siteId);

const STYLE = `body{font-family:system-ui,sans-serif;margin:0;background:#f4f4f5;color:#1b1c1e}header{background:#F5C400;padding:16px}h1{margin:0;font-size:1.2rem}h2{margin:18px 12px 0;font-size:1.05rem}main{padding:12px;display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(260px,1fr))}figure{margin:0;background:#fff;border-radius:10px;overflow:hidden}img{width:100%;display:block}figcaption{padding:8px 10px;font-size:.9rem}p{padding:0 16px}
#gross{position:fixed;inset:0;z-index:9;background:rgba(15,16,18,.97);color:#fff;display:flex;flex-direction:column}#gross[hidden]{display:none}#gross button{font:inherit;color:#fff;background:rgba(40,42,46,.75);border:1px solid rgba(255,255,255,.35);cursor:pointer}#gross button:disabled{opacity:.25;cursor:default}#g-zu{align-self:flex-end;margin:10px;padding:10px 16px;border-radius:10px}#g-bild{flex:1;min-height:0;display:flex;align-items:center;justify-content:center}#g-bild img{width:auto;max-width:100%;max-height:100%;object-fit:contain}#g-vor,#g-weiter{position:absolute;top:50%;transform:translateY(-50%);width:52px;height:76px;border-radius:12px;line-height:1}#gross #g-vor,#gross #g-weiter{font-size:2.4rem}#g-vor{left:8px}#g-weiter{right:8px}#g-text{text-align:center;padding:10px 16px 16px}`;

/** Einfache öffentliche Seite. Nicht für Suchmaschinen. */
export const publicPage = (title, body) => `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>`;
export const publicHeaders = (reply) => reply.header('Referrer-Policy', 'no-referrer').header('X-Robots-Tag', 'noindex, nofollow');

export const photoTile = (url, caption) => `<figure><a class="foto" href="${esc(url)}" data-text="${esc(caption)}"><img loading="lazy" alt="Foto" src="${esc(url)}"></a><figcaption>${esc(caption)}</figcaption></figure>`;

// Großes Foto über den Kacheln: Pfeile, Wischen, Pfeiltasten. „Alle Fotos“, Esc und die Zurück-Taste führen zu den Kacheln zurück.
export const PHOTO_VIEWER = `<div id="gross" role="dialog" aria-modal="true" aria-label="Foto" hidden><button id="g-zu" type="button">✕ Alle Fotos</button><div id="g-bild"><img alt="Foto"></div><button id="g-vor" type="button" aria-label="Voriges Foto">‹</button><button id="g-weiter" type="button" aria-label="Nächstes Foto">›</button><div id="g-text"></div></div><script>(function () {
  var links = Array.prototype.slice.call(document.querySelectorAll('a.foto'));
  var el = function (id) { return document.getElementById(id); };
  var box = el('gross'), img = box.querySelector('img'), vor = el('g-vor'), weiter = el('g-weiter'), i = 0, x0 = null;
  function show(n) {
    if (n < 0 || n >= links.length) return;
    i = n;
    img.removeAttribute('src');
    img.src = links[i].href;
    el('g-text').textContent = (i + 1) + ' von ' + links.length + ' · ' + links[i].dataset.text;
    vor.disabled = i === 0;
    weiter.disabled = i === links.length - 1;
    if (links[i + 1]) new Image().src = links[i + 1].href;
  }
  function hide() {
    if (box.hidden) return;
    box.hidden = true;
    document.body.style.overflow = '';
    links[i].focus({ preventScroll: true });
    links[i].scrollIntoView({ block: 'nearest' });
  }
  function close() { if (!box.hidden) history.back(); }
  links.forEach(function (a, n) {
    a.addEventListener('click', function (e) {
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      if (!box.hidden) return;
      history.pushState({ foto: 1 }, '');
      box.hidden = false;
      document.body.style.overflow = 'hidden';
      show(n);
      el('g-zu').focus();
    });
  });
  window.addEventListener('popstate', hide);
  el('g-zu').onclick = close;
  vor.onclick = function () { show(i - 1); };
  weiter.onclick = function () { show(i + 1); };
  el('g-bild').onclick = function (e) { if (e.target !== img) close(); };
  document.addEventListener('keydown', function (e) {
    if (box.hidden) return;
    if (e.key === 'ArrowLeft') show(i - 1);
    else if (e.key === 'ArrowRight') show(i + 1);
    else if (e.key === 'Escape') close();
    else return;
    e.preventDefault();
  });
  // Wischen mit einem Finger. Mit zwei Fingern vergrößern bleibt möglich.
  box.addEventListener('touchstart', function (e) { x0 = e.touches.length === 1 && !(window.visualViewport && visualViewport.scale > 1.05) ? e.touches[0].clientX : null; }, { passive: true });
  box.addEventListener('touchend', function (e) {
    if (x0 == null) return;
    var dx = e.changedTouches[0].clientX - x0;
    x0 = null;
    if (Math.abs(dx) > 50) show(i + (dx < 0 ? 1 : -1));
  });
})();</script>`;

export function registerSitePageRoutes(app, { db, requireAdmin, photoDir }) {
  // state: 'an' = auf der Seite, 'aus' = von Wladi ausgeblendet. Kein Eintrag = neu, noch nicht entschieden.
  db.exec(`CREATE TABLE IF NOT EXISTS site_pages (site_id INTEGER PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE, token TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS site_page_photos (site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE, photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE, state TEXT NOT NULL CHECK (state IN ('an','aus')), changed_at INTEGER NOT NULL, PRIMARY KEY (site_id, photo_id))`);

  const siteOf = (id) => db.prepare("SELECT id, name FROM sites WHERE id = ? AND system IS NULL AND kind != 'haendler'").get(Number(id));
  const onPage = (siteId) => db.prepare("SELECT p.id, p.taken_at, p.file FROM site_page_photos x JOIN photos p ON p.id = x.photo_id WHERE x.site_id = ? AND x.state = 'an' ORDER BY p.taken_at").all(siteId);

  app.get('/api/site-pages/:siteId', { preHandler: requireAdmin }, async (req, reply) => {
    const site = siteOf(req.params.siteId);
    if (!site) return reply.code(404).send({ error: 'Baustelle nicht gefunden' });
    const states = new Map(db.prepare('SELECT photo_id, state FROM site_page_photos WHERE site_id = ?').all(site.id).map((r) => [r.photo_id, r.state]));
    // Freigegebene Fotos immer mit zeigen, auch wenn der Balken inzwischen geändert wurde: Wladi muss sie wegnehmen können.
    const all = new Map([...sitePhotos(db, site.id), ...onPage(site.id)].map((p) => [p.id, { id: p.id, taken_at: p.taken_at, state: states.get(p.id) ?? 'neu' }]));
    return {
      site,
      link: db.prepare('SELECT token, created_at FROM site_pages WHERE site_id = ?').get(site.id) ?? null,
      photos: [...all.values()].sort((a, b) => b.taken_at - a.taken_at),
    };
  });

  // Fotos auf die Seite stellen (state 'an') oder herunternehmen bzw. ausblenden (state 'aus').
  app.put('/api/site-pages/:siteId/photos', { preHandler: requireAdmin }, async (req, reply) => {
    const site = siteOf(req.params.siteId);
    if (!site) return reply.code(404).send({ error: 'Baustelle nicht gefunden' });
    const { photo_ids: ids, state } = req.body ?? {};
    if (!['an', 'aus'].includes(state)) return reply.code(400).send({ error: 'state ungültig' });
    if (!Array.isArray(ids) || !ids.length) return reply.code(400).send({ error: 'Bitte Fotos auswählen' });
    const allowed = new Set([...sitePhotos(db, site.id), ...onPage(site.id)].map((p) => p.id));
    if (!ids.every((id) => allowed.has(id))) return reply.code(400).send({ error: 'Ein Foto gehört nicht zu dieser Baustelle' });
    const put = db.prepare('INSERT INTO site_page_photos (site_id, photo_id, state, changed_at) VALUES (?, ?, ?, ?) ON CONFLICT(site_id, photo_id) DO UPDATE SET state = excluded.state, changed_at = excluded.changed_at');
    db.exec('BEGIN');
    try {
      for (const id of ids) put.run(site.id, id, state, Date.now());
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return { ok: true };
  });

  // Link anlegen. Gibt es schon einen, bleibt er gleich.
  app.post('/api/site-pages/:siteId/link', { preHandler: requireAdmin }, async (req, reply) => {
    const site = siteOf(req.params.siteId);
    if (!site) return reply.code(404).send({ error: 'Baustelle nicht gefunden' });
    db.prepare('INSERT OR IGNORE INTO site_pages (site_id, token, created_at) VALUES (?, ?, ?)').run(site.id, randomBytes(24).toString('base64url'), Date.now());
    return db.prepare('SELECT token, created_at FROM site_pages WHERE site_id = ?').get(site.id);
  });
  // Sperren: Der Link ist sofort ungültig. Die Auswahl der Fotos bleibt für einen neuen Link erhalten.
  app.delete('/api/site-pages/:siteId/link', { preHandler: requireAdmin }, async (req) => {
    db.prepare('DELETE FROM site_pages WHERE site_id = ?').run(Number(req.params.siteId));
    return { ok: true };
  });

  // Ohne Anmeldung erreichbar: nur wer den langen, zufälligen Link hat. Nichts zwischenspeichern, damit „Sperren“ sofort wirkt.
  const pageOf = (token) => db.prepare('SELECT x.token, s.id, s.name FROM site_pages x JOIN sites s ON s.id = x.site_id WHERE x.token = ?').get(String(token));
  const open = (reply) => publicHeaders(reply).header('Cache-Control', 'no-store');
  app.get('/b/:token', async (req, reply) => {
    const site = pageOf(req.params.token);
    open(reply).type('text/html; charset=utf-8');
    if (!site) return reply.code(404).send(publicPage('Link nicht gültig', '<header><h1>Dieser Link ist nicht mehr gültig.</h1></header>'));
    const days = new Map();
    for (const p of onPage(site.id)) days.set(dateKey(p.taken_at), [...(days.get(dateKey(p.taken_at)) ?? []), p]);
    // Neuester Tag oben, innerhalb des Tages in der Reihenfolge der Aufnahme.
    const body = [...days].reverse().map(([day, list]) => `<h2>${deDate(day)}</h2><main>${list.map((p) => photoTile(`/b/${site.token}/${p.id}`, deDate(day))).join('')}</main>`).join('');
    const company = getSettings(db).company?.name ?? '';
    return reply.send(publicPage(site.name, `<header><h1>${esc(site.name)}</h1><div>${esc(company)}</div></header>${body ? body + PHOTO_VIEWER : '<p>Noch keine Fotos.</p>'}`));
  });
  app.get('/b/:token/:id', async (req, reply) => {
    const site = pageOf(req.params.token);
    const p = site && onPage(site.id).find((x) => x.id === Number(req.params.id));
    const path = p?.file ? join(photoDir, p.file) : null;
    if (!path || !existsSync(path)) return open(reply).code(404).send({ error: 'Foto nicht gefunden' });
    return open(reply).type('image/jpeg').send(readFileSync(path));
  });
}
