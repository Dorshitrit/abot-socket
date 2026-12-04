import test from 'node:test';
import assert from 'node:assert/strict';
import { notificationTransportFixture } from './notification-transport-fixture.mjs';
import { envelope, hello, runtimeMessage } from './remote-authority-fixture.mjs';

const runtimeId = 'test-runtime';

test('authenticated transport forwards signed bytes and preserves offline push bookkeeping before closing', async t => {
  const f = await notificationTransportFixture(t);
  const first = await f.pair(); const second = await f.pair();
  const runtime = await f.runtime();
  runtime.send({ type: 'register', agentId: runtimeId, features: ['remote_authority_v1'] });
  await runtime.next(frame => frame.type === 'registered');
  const catalog = await f.request('/v2/runtimes', { token: first.token });
  assert.equal(catalog.body.runtimes[0].capabilities.remoteAuthority, true);
  const client = await f.client(first.token);
  assert.equal((await client.next()).capabilities.remoteAuthority, true);
  client.send({ id: 'hello-1', runtimeId, body: hello() });
  assert.deepEqual(await runtime.next(frame => frame.type === 'authority.hello'), hello());
  const input = envelope('authority.command', 'channel-1', { commandId: 'command-1',
    command: { type: 'run_request', requestId: 'request-1', sessionId: 'session-1', text: 'שלום' } }, runtimeId);
  client.send({ id: 'outer-1', runtimeId, body: input });
  assert.deepEqual(await runtime.next(frame => frame.type === 'authority.command'), input);
  const ack = runtimeMessage('channel-1', { type: 'relay.ack', id: 'command-1',
    body: { requestId: 'request-1', sessionId: 'session-1', status: 'accepted' } }, runtimeId);
  runtime.send(ack);
  const delivered = await client.next();
  assert.equal(delivered.type, 'relay.authority');
  assert.deepEqual(delivered.body, ack);
  client.socket.close(); await client.closed;
  runtime.send(runtimeMessage('channel-1', { type: 'relay.event', body: {
    type: 'completed', requestId: 'request-1', sessionId: 'session-1', output: 'PRIVATE OUTPUT' } }, runtimeId));
  assert.deepEqual(await runtime.next(frame => frame.type === 'authority.close'),
    { type: 'authority.close', channelId: 'channel-1' });
  const inbox = await f.request('/v2/notifications', { token: first.token });
  assert.equal(inbox.body.items.length, 1);
  assert.equal(inbox.body.items[0].kind, 'completed');
  assert.ok(!JSON.stringify(inbox.body).includes('PRIVATE OUTPUT'));
  assert.equal((await f.request('/v2/notifications', { token: second.token })).body.items.length, 0);
});

test('device revocation closes channel and clears offline ownership; unsigned application commands are denied', async t => {
  const f = await notificationTransportFixture(t);
  const device = await f.pair();
  const runtime = await f.runtime();
  runtime.send({ type: 'register', agentId: runtimeId, features: ['remote_authority_v1'] });
  await runtime.next();
  const client = await f.client(device.token); await client.next();
  client.send({ id: 'legacy-1', runtimeId, body: { type: 'session.list.request' } });
  assert.equal((await client.next()).code, 'authority_required');
  client.send({ id: 'hello-1', runtimeId, body: hello() });
  await runtime.next(frame => frame.type === 'authority.hello');
  client.send({ id: 'run-1', runtimeId, body: envelope('authority.command', 'channel-1', {
    commandId: 'run-1', command: { type: 'run_request', requestId: 'request-1', sessionId: 'session-1', text: 'test' },
  }, runtimeId) });
  await runtime.next(frame => frame.type === 'authority.command');
  runtime.send(runtimeMessage('channel-1', { type: 'relay.ack', id: 'run-1',
    body: { requestId: 'request-1', sessionId: 'session-1', status: 'accepted' } }, runtimeId));
  await client.next(frame => frame.type === 'relay.authority');
  const logout = await f.request('/v2/auth/logout', { token: device.token, method: 'POST' });
  assert.equal(logout.status, 200);
  await client.closed;
  assert.equal((await runtime.next(frame => frame.type === 'authority.close')).channelId, 'channel-1');
});
