import test from 'node:test';
import assert from 'node:assert/strict';
import { notificationFixture } from './notification-fixture.mjs';
import { AuthService } from '../src/auth/auth.mjs';

const scope = (f, device) => f.auth.authenticate(device.token).allowedRuntimeIds;
const redeem = (f, invite, token) => f.auth.redeemPairing({ ...invite, deviceName: 'Phone' }, 'fixture', token);

test('runtime invitations coexist with operator pairing and cannot grant another Runtime', t => {
  const f = notificationFixture(t); const operator = f.auth.createPairing();
  const alpha = f.auth.createRuntimePairing('alpha'); const beta = f.auth.createRuntimePairing('beta');
  assert.deepEqual(scope(f, redeem(f, alpha)), ['alpha']);
  assert.deepEqual(scope(f, redeem(f, beta)), ['beta']);
  assert.equal(scope(f, redeem(f, operator)), null);
});

test('second scan extends the same credential atomically; replay is bound to exact consuming device', t => {
  const f = notificationFixture(t); const phone = redeem(f, f.auth.createRuntimePairing('alpha'));
  const beta = f.auth.createRuntimePairing('beta');
  assert.deepEqual(redeem(f, beta, phone.token), phone);
  assert.deepEqual(scope(f, phone), ['alpha', 'beta']);
  assert.deepEqual(redeem(f, beta, phone.token), phone);
  assert.equal(f.auth.listDevices().length, 1);
  assert.throws(() => redeem(f, beta), { code: 'invalid_code' });
  const other = redeem(f, f.auth.createRuntimePairing('alpha'));
  assert.throws(() => redeem(f, beta, other.token), { code: 'invalid_code' });
  assert.deepEqual(scope(f, other), ['alpha']);
});

test('expired/invalid bearer does not consume invite or create a replacement device', t => {
  const f = notificationFixture(t); const invite = f.auth.createRuntimePairing('alpha');
  assert.throws(() => redeem(f, invite, 'x'.repeat(43)), { code: 'unauthorized' });
  assert.equal(f.auth.listDevices().length, 0);
  assert.deepEqual(scope(f, redeem(f, invite)), ['alpha']);
});

test('scoped devices manage only themselves and cannot become global through operator redeem', t => {
  const f = notificationFixture(t); const owner = f.pair();
  const phone = redeem(f, f.auth.createRuntimePairing('alpha'));
  const principal = f.auth.authenticate(phone.token);
  assert.deepEqual(f.auth.listSessions(principal).map(row => row.id), [phone.session.id]);
  assert.throws(() => f.auth.revoke(principal, owner.session.id), { code: 'forbidden' });
  const operator = f.auth.createPairing();
  assert.throws(() => redeem(f, operator, phone.token), { code: 'pairing_scope_mismatch' });
  assert.deepEqual(scope(f, phone), ['alpha']);
  assert.equal(scope(f, redeem(f, operator)), null);
  assert.equal(f.auth.revoke(f.auth.authenticate(owner.token), phone.session.id), true);
  assert.equal(f.auth.authenticate(phone.token), null);
});

test('replacing one Runtime invite preserves other invites; expiration and wrong-code attempts are durable', t => {
  const f = notificationFixture(t); const old = f.auth.createRuntimePairing('alpha');
  const beta = f.auth.createRuntimePairing('beta'); const alpha = f.auth.createRuntimePairing('alpha');
  assert.throws(() => redeem(f, old), { code: 'invalid_code' });
  const wrong = alpha.code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.throws(() => redeem(f, { ...alpha, code: wrong }), { code: 'invalid_code' });
  const reopened = new AuthService({ stateDirectory: f.stateDirectory, now: f.now });
  try { assert.throws(() => reopened.redeemPairing(alpha, 'fixture'), { code: 'invalid_code' }); }
  finally { reopened.close(); }
  const phone = redeem(f, beta); f.advance(300_000);
  assert.throws(() => redeem(f, beta, phone.token), { code: 'invalid_code' });
  assert.deepEqual(scope(f, phone), ['beta']);
});

test('failed scope write rolls back new credential and invite consumption', t => {
  const f = notificationFixture(t); const invite = f.auth.createRuntimePairing('alpha');
  f.database.prepare("CREATE TRIGGER deny_scope BEFORE INSERT ON device_runtime_grants BEGIN SELECT RAISE(ABORT, 'fixture'); END").run();
  assert.throws(() => redeem(f, invite), /fixture/);
  assert.equal(f.auth.listDevices().length, 0);
  assert.equal(f.auth.isRuntimePairingPending(invite.pairingId), true);
  f.database.prepare('DROP TRIGGER deny_scope').run();
  assert.deepEqual(scope(f, redeem(f, invite)), ['alpha']);
});

test('operator and Runtime challenges share one source quota', t => {
  const f = notificationFixture(t);
  for (let i = 0; i < 4; i++) {
    const invite = i % 2 ? f.auth.createPairing() : f.auth.createRuntimePairing('alpha');
    const wrong = invite.code === '000000' ? '111111' : '000000';
    for (let j = 0; j < 5; j++) assert.throws(() => redeem(f, { ...invite, code: wrong }), { code: 'invalid_code' });
  }
  const invite = f.auth.createRuntimePairing('alpha');
  assert.throws(() => redeem(f, invite), { code: 'rate_limited' });
  assert.ok(f.auth.redeemPairing(invite, 'another-source').token);
});

test('revocation removes scope and consumed receipt; removed configured Runtime cannot redeem', t => {
  const f = notificationFixture(t); const invite = f.auth.createRuntimePairing('alpha');
  const phone = redeem(f, invite); f.auth.revokeDevice(phone.session.id);
  assert.equal(f.database.prepare('SELECT count(*) AS n FROM device_runtime_grants').get().n, 0);
  assert.equal(f.database.prepare('SELECT count(*) AS n FROM runtime_pairings').get().n, 0);
  const pending = f.auth.createRuntimePairing('alpha');
  const restricted = new AuthService({ database: f.database, now: f.now, runtimeIds: ['beta'] });
  try { assert.throws(() => restricted.redeemPairing(pending, 'fixture'), { code: 'invalid_code' }); }
  finally { restricted.close(); }
});
