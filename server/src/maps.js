// Google-Karten: der Schlüssel liegt nur auf dem Server (Tabelle secrets) und geht nie an einen Browser oder ein Handy.
// Genutzt wird die Routes API (Strecke und Fahrzeit zwischen zwei Adressen, kürzester Weg mit dem Auto).

export function getMapsKey(db) {
  return db.prepare("SELECT value FROM secrets WHERE name = 'google_maps_key'").get()?.value ?? null;
}

const place = (t) => { const m = String(t).match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/); return m ? { location: { latLng: { latitude: Number(m[1]), longitude: Number(m[2]) } } } : { address: t }; };

/** Strecke zwischen zwei Adressen: { km, minutes } oder wirft einen Fehler mit deutschem Text. */
export async function routeBetween(db, from, to, fetchFn = fetch) {
  const key = getMapsKey(db);
  if (!key) throw new Error('Es ist noch kein Google-Schlüssel eingetragen.');
  const res = await fetchFn('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration' },
    body: JSON.stringify({ origin: place(from), destination: place(to), travelMode: 'DRIVE', languageCode: 'de-DE', units: 'METRIC' }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message ?? `Google antwortet mit Fehler ${res.status}`;
    throw new Error(/API key|API_KEY|not valid/i.test(msg) ? 'Google lehnt den Schlüssel ab. Bitte prüfen, ob er richtig kopiert ist.' : /not enabled|has not been used|disabled/i.test(msg) ? 'Die Routes API ist in deinem Google-Projekt noch nicht eingeschaltet.' : /referer|IP address|restriction/i.test(msg) || res.status === 403 || /permission denied/i.test(msg) ? 'Google verweigert den Zugriff. Wahrscheinlich passt die Einschränkung des Schlüssels nicht zu diesem Server (IP-Adresse oder erlaubte API).' : msg);
  }
  const r = data.routes?.[0];
  if (!r) throw new Error('Google findet keine Strecke zwischen diesen Adressen.');
  return { km: Math.round(r.distanceMeters / 100) / 10, minutes: Math.round(parseInt(String(r.duration).replace('s', ''), 10) / 60) };
}

export function registerMapsRoutes(app, { db, requireAdmin }) {
  db.exec('CREATE TABLE IF NOT EXISTS secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
  app.get('/api/maps/key', { preHandler: requireAdmin }, async () => {
    const k = getMapsKey(db);
    return { set: !!k, hint: k ? `…${k.slice(-4)}` : null };
  });
  app.put('/api/maps/key', { preHandler: requireAdmin }, async (req, reply) => {
    const k = String(req.body?.key ?? '').trim();
    if (!/^[A-Za-z0-9_-]{20,80}$/.test(k)) return reply.code(400).send({ error: 'Das sieht nicht wie ein Google-Schlüssel aus (ungefähr 39 Zeichen, Buchstaben, Zahlen, - und _).' });
    db.prepare('INSERT INTO secrets (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value').run('google_maps_key', k);
    return { set: true, hint: `…${k.slice(-4)}` };
  });
  app.delete('/api/maps/key', { preHandler: requireAdmin }, async () => {
    db.prepare("DELETE FROM secrets WHERE name = 'google_maps_key'").run();
    return { set: false };
  });
  // Testet den Schlüssel mit einer echten Strecke (Firma bis Lager).
  app.post('/api/maps/test', { preHandler: requireAdmin }, async (req, reply) => {
    const from = String(req.body?.from ?? 'Keltenstraße 31, 82343 Pöcking').slice(0, 200);
    const to = String(req.body?.to ?? 'Schafflergraben 3, 82343 Pöcking').slice(0, 200);
    try { return { ok: true, from, to, ...(await routeBetween(db, from, to)) }; }
    catch (e) {
      let extra = '';
      if (/verweigert/.test(e.message)) {
        try { const ip = await (await fetch('https://api64.ipify.org', { signal: AbortSignal.timeout(4000) })).text(); if (/^[0-9a-fA-F:.]{3,45}$/.test(ip.trim())) extra = ` Der Server meldet sich bei Google mit der Adresse ${ip.trim()}.`; } catch { /* egal */ }
      }
      return reply.code(400).send({ error: e.message + extra });
    }
  });
}
