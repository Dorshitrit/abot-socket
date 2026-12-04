import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { identityFixture, identityKey, identityHeader, identityProof, authenticateRuntime, oldToken } from './runtime-identity-fixture.mjs';
import { createRuntimeInvitation } from '../src/setup/runtime-invitation.mjs';

test('one-use invitation binds a computer key, persists through restart, and reconnects without the invitation', async t => {
  const f = await identityFixture(t); const key = identityKey();
  const { connection, result } = await authenticateRuntime(f, key);
  assert.deepEqual(result, { type: 'runtime.auth.ok', v: 1, runtimeId: 'computer', keyId: key.keyId });
  connection.send({ type: 'register', agentId: 'computer' });
  assert.equal((await connection.next()).type, 'registered');
  connection.peer.close(); await connection.closed;
  await f.restart();
  const reconnect = await authenticateRuntime(f, key, null);
  assert.equal(reconnect.result.type, 'runtime.auth.ok');
  const record = f.database.prepare('SELECT * FROM runtime_identities').get();
  assert.equal(record.key_id, key.keyId);
  assert.equal(JSON.stringify(record).includes(f.bundle.invitationCode), false);
});

test('lost reply and expired invitation recover only the already-bound key; unused expired invitation fails', async t => {
  const f = await identityFixture(t); const key = identityKey();
  const first = await authenticateRuntime(f, key);
  first.connection.peer.terminate(); await first.connection.closed;
  f.advance(300_001);
  assert.equal((await authenticateRuntime(f, key)).result.type, 'runtime.auth.ok');
  const other = f.connect(identityHeader(identityKey(), f.bundle));
  await assert.rejects(other.opened);
  const unused = await identityFixture(t); unused.advance(300_001);
  await assert.rejects(unused.connect(identityHeader(identityKey(), unused.bundle)).opened);
});

test('racing valid keys produce exactly one persistent identity', async t => {
  const f = await identityFixture(t); const keys = [identityKey(), identityKey()];
  const peers = keys.map(key => f.connect(identityHeader(key, f.bundle)));
  await Promise.all(peers.map(peer => peer.opened));
  const challenges = await Promise.all(peers.map(peer => peer.next()));
  peers[0].send(identityProof(keys[0], challenges[0]));
  assert.equal((await peers[0].next()).type, 'runtime.auth.ok');
  peers[1].send(identityProof(keys[1], challenges[1]));
  await peers[1].closed;
  assert.equal(f.database.prepare('SELECT count(*) AS n FROM runtime_identities').get().n, 1);
  assert.equal(f.database.prepare('SELECT key_id FROM runtime_identities').get().key_id, keys[0].keyId);
});

test('challenge replay across sockets, wrong bindings, expiry, and pre-auth registration cannot enroll', async t => {
  for (const alteration of ['replay', 'origin', 'runtime', 'key', 'mode', 'invitation', 'expired', 'register']) {
    const f = await identityFixture(t); const key = identityKey();
    const connection = f.connect(identityHeader(key, f.bundle)); await connection.opened;
    const challenge = await connection.next();
    let proof;
    if (alteration === 'replay') {
      const source = f.connect(identityHeader(key, f.bundle)); await source.opened;
      proof = identityProof(key, await source.next()); source.peer.close(); await source.closed;
    } else if (alteration === 'register') proof = { type: 'register', agentId: 'computer' };
    else {
      const changed = { ...challenge };
      if (alteration === 'origin') changed.serverOrigin = 'https://attacker.invalid';
      if (alteration === 'runtime') changed.runtimeId = 'other';
      if (alteration === 'key') changed.keyId = 'a'.repeat(64);
      if (alteration === 'mode') changed.mode = 'key';
      if (alteration === 'invitation') changed.invitationId = randomUUID();
      if (alteration === 'expired') f.advance(10_000);
      proof = identityProof(key, changed);
    }
    connection.send(proof); await connection.closed;
    assert.equal(f.database.prepare('SELECT count(*) AS n FROM runtime_identities').get().n, 0, alteration);
  }
});

test('migration closes an open legacy peer and permanently rejects bearer while preserving another computer', async t => {
  const f = await identityFixture(t, { legacy: true });
  const old = f.connect(`Bearer ${oldToken}`); await old.opened;
  old.send({ type: 'register', agentId: 'computer' }); await old.next();
  const other = f.connect(`Bearer ${'u'.repeat(64)}`); await other.opened;
  other.send({ type: 'register', agentId: 'untouched' }); await other.next();
  assert.equal((await authenticateRuntime(f, identityKey())).result.type, 'runtime.auth.ok');
  await old.closed;
  assert.equal(other.peer.readyState, 1);
  await assert.rejects(f.connect(`Bearer ${oldToken}`).opened);
  delete f.grants[0].identityGeneration; delete f.grants[0].enrollment;
  await f.restart();
  await assert.rejects(f.connect(`Bearer ${oldToken}`).opened);
});

test('invitation reissue retains enrolled identity; removing/readding a runtime generation cannot resurrect it', async t => {
  const f = await identityFixture(t, { legacy: true }); const key = identityKey();
  const first = await authenticateRuntime(f, key); first.connection.peer.close(); await first.connection.closed;
  const replacement = createRuntimeInvitation('computer', 'https://socket.example.test', f.grants[0], f.now());
  f.grants[0] = replacement.grant; await f.restart();
  const existing = await authenticateRuntime(f, key, null); assert.equal(existing.result.type, 'runtime.auth.ok');
  await assert.rejects(f.connect(identityHeader(identityKey(), replacement.runtimeConnection)).opened);
  existing.connection.peer.close(); await existing.connection.closed;
  f.grants[0].identityGeneration = randomUUID(); await f.restart();
  await assert.rejects(f.connect(identityHeader(key, null)).opened);
  await assert.rejects(f.connect(`Bearer ${oldToken}`).opened);
  await assert.rejects(f.connect(identityHeader(identityKey(), replacement.runtimeConnection)).opened);
});
