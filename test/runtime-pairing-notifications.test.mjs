import test from 'node:test';
import assert from 'node:assert/strict';
import { notificationFixture } from './notification-fixture.mjs';
import { agentNotificationEvent } from './agent-notification-fixture.mjs';

const pair = (f, runtimeId) => f.auth.redeemPairing(f.auth.createRuntimePairing(runtimeId), 'fixture');

test('Agent fanout respects runtime scope while preserving legacy owner delivery', async t => {
  const f = notificationFixture(t); const alpha = pair(f, 'alpha'); const beta = pair(f, 'beta'); const owner = f.pair();
  for (const device of [alpha, beta, owner]) {
    f.service.setCapabilities(device.session.id, true);
    f.service.register(device.session.id, { provider: 'fcm', token: device.session.id });
  }
  assert.equal(f.service.observeAgent('alpha', agentNotificationEvent(f.now())), true);
  assert.equal(f.service.list(alpha.session.id, { includeAgents: true }).items.length, 1);
  assert.equal(f.service.list(beta.session.id, { includeAgents: true }).items.length, 0);
  assert.equal(f.service.list(owner.session.id, { includeAgents: true }).items.length, 1);
  await f.service.tick();
  assert.deepEqual(f.deliveries.map(item => item.registration.token).sort(), [alpha.session.id, owner.session.id].sort());
});

test('notification write boundary rejects mismatched scope, then accepts an explicit extension', async t => {
  const f = notificationFixture(t); const phone = pair(f, 'alpha');
  const identity = { ...f.identity(phone), runtimeId: 'beta' };
  f.service.observe(identity, { type: 'completed', output: 'private beta output' });
  assert.equal(f.service.list(phone.session.id).items.length, 0);
  f.auth.redeemPairing(f.auth.createRuntimePairing('beta'), 'fixture', phone.token);
  f.service.observe(identity, { type: 'completed', output: 'authorized beta output' });
  assert.equal(f.service.list(phone.session.id).items.length, 1);
});

test('adding scope does not backfill Agent events predating that Runtime grant', t => {
  const f = notificationFixture(t); const phone = pair(f, 'alpha');
  f.service.setCapabilities(phone.session.id, true);
  const earlier = agentNotificationEvent(f.now()); f.advance(1000);
  f.auth.redeemPairing(f.auth.createRuntimePairing('beta'), 'fixture', phone.token);
  f.service.observeAgent('beta', earlier);
  assert.equal(f.service.list(phone.session.id, { includeAgents: true }).items.length, 0);
  f.service.observeAgent('beta', agentNotificationEvent(f.now(), { messageId: 'new-reply' }));
  assert.equal(f.service.list(phone.session.id, { includeAgents: true }).items.length, 1);
});
