import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthDatabase } from '../src/auth/auth-database.mjs';
import { AuthService } from '../src/auth/auth.mjs';
import { identityFixture } from './runtime-identity-fixture.mjs';

const rows = (database, table) => database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();

test('schema6 migration retains phone identity, scopes, invitations and metadata byte-for-value', async t => {
  const f = await identityFixture(t);
  const auth = new AuthService({ database: f.database, now: f.now, runtimeIds: ['computer'] });
  const phone = auth.redeemPairing(auth.createRuntimePairing('computer'), 'fixture');
  auth.createPairing(); auth.createRuntimePairing('computer');
  const tables = ['metadata', 'devices', 'pairing', 'runtime_pairings', 'device_runtime_scopes', 'device_runtime_grants'];
  const original = new Map(tables.map(table => [table, rows(f.database, table)]));
  f.database.prepare('DROP TABLE runtime_identities').run();
  f.database.prepare('PRAGMA user_version = 6').run();
  const migrated = new AuthDatabase(f.stateDirectory);
  try {
    assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 7);
    for (const [table, before] of original) assert.deepEqual(rows(migrated, table), before);
    assert.deepEqual(auth.authenticate(phone.token).allowedRuntimeIds, ['computer']);
    assert.equal(rows(migrated, 'runtime_identities').length, 0);
  } finally { migrated.close(); auth.close(); }
});

test('failed schema6 migration retains its prior version and data', async t => {
  const f = await identityFixture(t);
  const metadata = rows(f.database, 'metadata');
  f.database.prepare('PRAGMA user_version = 6').run();
  assert.throws(() => new AuthDatabase(f.stateDirectory), /runtime_identities.*already exists/);
  assert.equal(f.database.prepare('PRAGMA user_version').get().user_version, 6);
  assert.deepEqual(rows(f.database, 'metadata'), metadata);
});
