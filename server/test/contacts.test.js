import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { buildApp } from '../src/app.js';

test('Lexware-Kontakte übernehmen: neu, verknüpfen, nichts überschreiben, Lieferanten überspringen', async () => {
  const db = openDb(':memory:');
  const boss = createUser(db, { name: 'Wladi', language: 'de', role: 'admin' });
  const app = await buildApp({ db });
  const token = (await app.inject({ method: 'POST', url: '/api/login', payload: { code: boss.code } })).json().token;
  const call = (payload) => app.inject({ method: 'POST', url: '/api/customers/import-contacts', payload, headers: { authorization: `Bearer ${token}` } });
  db.prepare("INSERT INTO customers (name, address, hourly_rate, phone) VALUES ('Stefan Schmortte', 'Alte Straße 1, 82340 Feldafing', 55, '0170 1')").run();

  const ralf = { customer_no: '10106', company: '', salutation: 'Herr', first_name: 'Ralf', last_name: 'Schwenninger', street: 'Waldschmidtstr. 8 c', zip: '82327', city: 'Tutzing', country: 'DE', phone: '', email: '', lexware_id: '5a88eaa0-b0f9-4120-afa5-ed1fdc7d1abf' };
  const stefan = { customer_no: '10104', first_name: 'Stefan', last_name: 'Schmortte', street: 'Rauhenbergweg 8', zip: '82340', city: 'Feldafing', phone: '0171 2' };
  const lieferant = { customer_no: '', company: 'Baumarkt GmbH', street: 'x', zip: '80000', city: 'München' };
  const r = (await call({ contacts: [ralf, stefan, lieferant], activate: true })).json();
  assert.deepEqual(r.created, ['Ralf Schwenninger']);
  assert.deepEqual(r.linked, ['Stefan Schmortte']);
  assert.equal(r.skipped.length, 1);
  const a = db.prepare("SELECT * FROM customers WHERE customer_no = '10106'").get();
  assert.equal(a.kind, 'privat'); assert.equal(a.archived, 0); assert.equal(a.country, 'Deutschland');
  assert.equal(a.address, 'Waldschmidtstr. 8 c, 82327 Tutzing'); assert.equal(a.lexware_id, ralf.lexware_id); assert.equal(a.salutation, 'Herr');
  // vorhandener Kunde: nur verknüpft und leere Felder ergänzt, Adresse und Telefon bleiben
  const b = db.prepare("SELECT * FROM customers WHERE customer_no = '10104'").get();
  assert.equal(b.address, 'Alte Straße 1, 82340 Feldafing'); assert.equal(b.phone, '0170 1'); assert.equal(b.hourly_rate, 55); assert.equal(b.street, 'Rauhenbergweg 8');
  // zweiter Lauf: nichts doppelt
  const r2 = (await call({ contacts: [ralf, stefan] })).json();
  assert.equal(r2.created.length, 0); assert.equal(r2.known, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 2);
  // ruhend, wenn nicht aktiviert
  const r3 = (await call({ contacts: [{ customer_no: '10200', company: 'Firma Neu GmbH', city: 'Berg' }] })).json();
  assert.deepEqual(r3.created, ['Firma Neu GmbH']);
  const c = db.prepare("SELECT kind, archived FROM customers WHERE customer_no = '10200'").get();
  assert.equal(c.kind, 'firma'); assert.equal(c.archived, 1);
});
