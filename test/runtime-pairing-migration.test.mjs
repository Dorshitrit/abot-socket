import test from 'node:test';
import assert from 'node:assert/strict';
import { notificationFixture } from './notification-fixture.mjs';
import { removeRuntimePairingSchema } from './runtime-pairing-schema-fixture.mjs';
import { AuthDatabase } from '../src/auth/auth-database.mjs';
import { AuthService } from '../src/auth/auth.mjs';

const tables = ['metadata', 'devices', 'pairing', 'notifications', 'notification_outbox'];
const rows = (db, table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();

test('v5 upgrades without changing legacy credentials, pending invite, notifications or owner scope', async t => {
  const f = notificationFixture(t); const phone = f.pair(); const pending = f.auth.createPairing();
  f.service.observe(f.identity(phone), { type: 'completed', output: 'existing output' });
  const before = new Map(tables.map(table => [table, rows(f.database, table)]));
  await f.service.close(); removeRuntimePairingSchema(f.database); f.database.prepare('PRAGMA user_version = 5').run();
  const database = new AuthDatabase(f.stateDirectory); const auth = new AuthService({ database, now: f.now });
  try {
    assert.equal(database.prepare('PRAGMA user_version').get().user_version, 7);
    for (const [table, expected] of before) assert.deepEqual(rows(database, table), expected);
    assert.equal(auth.authenticate(phone.token).allowedRuntimeIds, null);
    assert.ok(auth.redeemPairing(pending, 'fixture').token);
  } finally { auth.close(); database.close(); }
});

test('scoped ACL and consumed-device receipt survive reopen without storing plaintext credentials', t => {
  const f = notificationFixture(t); const alpha = f.auth.createRuntimePairing('alpha');
  const phone = f.auth.redeemPairing(alpha, 'fixture'); const beta = f.auth.createRuntimePairing('beta');
  f.auth.redeemPairing(beta, 'fixture', phone.token);
  const auth = new AuthService({ stateDirectory: f.stateDirectory, now: f.now });
  try {
    assert.deepEqual(auth.authenticate(phone.token).allowedRuntimeIds, ['alpha', 'beta']);
    assert.deepEqual(auth.redeemPairing(beta, 'fixture', phone.token), phone);
    assert.throws(() => auth.redeemPairing(beta, 'fixture'), { code: 'invalid_code' });
    const stored = JSON.stringify([...rows(f.database, 'runtime_pairings'), ...rows(f.database, 'devices')]);
    assert.equal(stored.includes(phone.token), false); assert.equal(stored.includes('"code"'), false);
  } finally { auth.close(); }
});

test('failed v5 migration is atomic and does not upgrade the version or change legacy rows', t => {
  const f = notificationFixture(t); f.pair(); const before = rows(f.database, 'devices');
  removeRuntimePairingSchema(f.database); f.database.prepare('PRAGMA user_version = 5').run();
  f.database.prepare('CREATE TABLE runtime_pairings(sentinel TEXT NOT NULL) STRICT').run();
  assert.throws(() => new AuthDatabase(f.stateDirectory), /runtime_pairings.*already exists/);
  assert.equal(f.database.prepare('PRAGMA user_version').get().user_version, 5);
  assert.deepEqual(rows(f.database, 'devices'), before);
  assert.equal(f.database.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'device_runtime_scopes'").get().n, 0);
});
