import { setDefaultResultOrder } from 'node:dns';
import { writeFileSync, chmodSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDb, purgeRoutePoints } from './db.js';
import { createUser } from './auth.js';
import { buildApp } from './app.js';

// Ausgehende Verbindungen zuerst über IPv4 (Google-Schlüssel ist auf die IPv4-Adresse des Servers eingeschränkt).
setDefaultResultOrder('ipv4first');

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.SPUR_DATA_DIR ?? join(here, '..', 'data');
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';

const db = openDb(join(dataDir, 'spur.db'));

// Erster Start: Chef-Zugang anlegen. Der Code steht nur in dieser Datei, nie im Protokoll.
const hasUsers = db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0;
if (!hasUsers) {
  const { code } = createUser(db, { name: 'Wladi', language: 'de', role: 'admin', uses_private_car: 0 });
  const file = join(dataDir, 'erster-zugang.txt');
  if (!existsSync(file)) {
    writeFileSync(file, `Zugangscode für Wladi (Chef): ${code}\nDiese Datei nach dem ersten Anmelden löschen.\n`);
    chmodSync(file, 0o600);
  }
  console.log(`Chef-Zugang angelegt. Der Code steht in ${file}`);
}

const app = await buildApp({
  db,
  staticDir: join(here, '..', '..', 'desktop'),
  photoDir: join(dataDir, 'photos'),
  logger: { level: 'info', redact: ['req.headers.authorization'] },
});
await app.listen({ port, host });

// Variante B (nur wenn eingeschaltet): alte Wege stündlich löschen.
const purge = () => {
  try {
    const n = purgeRoutePoints(db);
    if (n > 0) app.log.info(`Variante B: ${n} alte GPS-Punkte gelöscht`);
  } catch (err) {
    app.log.error(err);
  }
};
purge();
setInterval(purge, 60 * 60 * 1000).unref();
