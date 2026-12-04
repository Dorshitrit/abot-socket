import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { runtimePairingFixture, origin } from './runtime-pairing-transport-fixture.mjs';

async function mint(runtime, id = randomUUID()) {
  runtime.send({ type: 'socket.pairing.create', id }); return runtime.next();
}
const redeem = (f, reply, token) => f.request('/v2/pairing/redeem', {
  pairingId: reply.pairing.pairingId, code: reply.pairing.code, deviceName: 'Phone',
}, token);
const hello = (id, runtimeId) => ({ id, runtimeId, body: {
  type: 'authority.hello', channelId: id, computerId: runtimeId, phoneKeyId: 'a'.repeat(64),
} });

test('real authenticated transport mints only its Runtime scope and preserves opaque authority frames', async t => {
  const f = await runtimePairingFixture(t); const alpha = await f.runtime('alpha');
  assert.deepEqual(alpha.registration.serverFeatures, ['socket_pairing_v1']);
  const invitation = await mint(alpha);
  assert.equal(invitation.type, 'socket.pairing.created'); assert.equal(invitation.runtimeId, 'alpha');
  assert.deepEqual(Object.keys(invitation.pairing).sort(), ['type', 'version', 'serverUrl', 'pairingId', 'code', 'expiresAt'].sort());
  assert.equal(invitation.pairing.type, 'abot-pairing'); assert.equal(invitation.pairing.version, 1);
  assert.equal(invitation.pairing.serverUrl, origin); assert.equal(invitation.pairing.expiresAt, f.now() + 300_000);
  const login = await redeem(f, invitation); assert.equal(login.status, 200);
  const catalog = await f.request('/v2/runtimes', undefined, login.body.token, 'GET');
  assert.deepEqual(catalog.body.runtimes.map(row => row.runtimeId), ['alpha']);
  const phone = f.connect('/v2/realtime', login.body.token); await phone.opened; await phone.next();
  phone.send(hello('denied', 'beta')); assert.equal((await phone.next()).code, 'runtime_forbidden');
  const command = hello('allowed', 'alpha'); phone.send(command);
  assert.deepEqual(await alpha.next(), command.body);
});

test('adding a second Runtime retains exact token/session and extends an already connected phone', async t => {
  const f = await runtimePairingFixture(t); const alpha = await f.runtime('alpha'); const beta = await f.runtime('beta');
  const login = await redeem(f, await mint(alpha));
  const phone = f.connect('/v2/realtime', login.body.token); await phone.opened; await phone.next();
  const presence = { foreground: true, runtimeId: 'beta' };
  assert.equal((await f.request('/v2/notifications/presence', presence, login.body.token)).status, 403);
  const invitation = await mint(beta); const extended = await redeem(f, invitation, login.body.token);
  assert.equal(extended.status, 200); assert.deepEqual(extended.body, login.body);
  assert.deepEqual((await redeem(f, invitation, login.body.token)).body, login.body);
  const catalog = await f.request('/v2/runtimes', undefined, login.body.token, 'GET');
  assert.deepEqual(catalog.body.runtimes.map(row => row.runtimeId), ['alpha', 'beta']);
  assert.equal((await f.request('/v2/notifications/presence', presence, login.body.token)).status, 200);
  phone.send(hello('added-runtime', 'beta')); assert.deepEqual(await beta.next(), hello('added-runtime', 'beta').body);
  assert.equal(f.auth.listDevices().length, 1);
});

test('mint refuses role/feature/target overrides and never creates a public HTTP issuance surface', async t => {
  const f = await runtimePairingFixture(t); const alpha = await f.runtime('alpha');
  const id = randomUUID(); alpha.send({ type: 'socket.pairing.create', id, runtimeId: 'beta', serverUrl: 'https://attacker.invalid' });
  assert.deepEqual(await alpha.next(), { type: 'socket.pairing.error', id, code: 'invalid_request' });
  const beta = await f.runtime('beta', []); assert.equal((await mint(beta)).code, 'pairing_unsupported');
  const login = await redeem(f, await mint(alpha));
  assert.equal((await f.request('/v2/pairing/create', {}, login.body.token)).status, 404);
  const phone = f.connect('/v2/realtime', login.body.token); await phone.opened; await phone.next();
  phone.send({ id: 'client-mint', runtimeId: 'alpha', body: { type: 'socket.pairing.create', id: randomUUID() } });
  assert.equal((await phone.next()).type, 'relay.error');
  const wrongRole = f.connect('/agent-bridge', login.body.token); await assert.rejects(wrongRole.opened);
});

test('same-ID mint does not extend expiry; superseded, expired and excess requests fail explicitly', async t => {
  const f = await runtimePairingFixture(t); const alpha = await f.runtime('alpha'); const id = randomUUID();
  const first = await mint(alpha, id); f.advance(1000);
  assert.deepEqual(await mint(alpha, id), first);
  await mint(alpha); assert.equal((await mint(alpha, id)).code, 'pairing_unavailable');
  for (let i = 0; i < 3; i++) assert.equal((await mint(alpha)).type, 'socket.pairing.created');
  assert.equal((await mint(alpha)).code, 'rate_limited');
  f.advance(300_000); assert.equal((await mint(alpha, id)).code, 'pairing_unavailable');
  assert.equal((await redeem(f, first)).status, 401);
  alpha.socket.close(); await alpha.closed;
  const reconnected = await f.runtime('alpha');
  assert.equal((await mint(reconnected, id)).type, 'socket.pairing.created');
});

test('lost fresh redemption result cannot replay into extra devices; invalid bearer preserves pending invite', async t => {
  const f = await runtimePairingFixture(t); const alpha = await f.runtime('alpha'); const invitation = await mint(alpha);
  assert.equal((await redeem(f, invitation, 'x'.repeat(43))).status, 401);
  assert.equal(f.auth.listDevices().length, 0);
  assert.equal((await redeem(f, invitation)).status, 200); // Simulate dropping the response before saving its token.
  assert.equal((await redeem(f, invitation)).status, 401);
  assert.equal(f.auth.listDevices().length, 1);
  assert.equal((await mint(alpha, invitation.id)).code, 'pairing_unavailable');
});

test('unregistered runtime cannot mint and a replacement connection cannot receive an old reply', async t => {
  const f = await runtimePairingFixture(t);
  const unregistered = f.connect('/agent-bridge', 'a'.repeat(43)); await unregistered.opened;
  unregistered.send({ type: 'socket.pairing.create', id: randomUUID() }); await unregistered.closed;
  const alpha = await f.runtime('alpha'); const reply = await mint(alpha);
  alpha.socket.close(); await alpha.closed;
  const next = await f.runtime('alpha');
  assert.equal(next.registration.type, 'registered');
  const fresh = await mint(next); assert.notEqual(fresh.pairing.pairingId, reply.pairing.pairingId);
  assert.equal((await redeem(f, reply)).status, 401);
});
