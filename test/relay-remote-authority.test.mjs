import test from 'node:test';
import assert from 'node:assert/strict';
import { authorityFixture, command, envelope, hello, accepted, runtimeMessage } from './remote-authority-fixture.mjs';

test('pair, hello and command forward unchanged; only runtime signed frames acknowledge', () => {
  const f = authorityFixture(); const r = f.runtime(); const c = f.client();
  const pair = envelope('authority.pair', 'pair-1', { kind: 'pair' });
  f.send(c, pair); assert.deepEqual(f.last(r), pair);
  f.send(c, hello()); assert.deepEqual(f.last(r), hello());
  const frame = command(); f.send(c, frame); assert.deepEqual(f.last(r), frame);
  assert.deepEqual(f.messages(c), []);
  const response = accepted(); f.relay.runtimeMessage(r, response);
  assert.deepEqual(f.last(c), { type: 'relay.authority', runtimeId: 'alpha', body: response });
  assert.equal(f.messages(c).some(body => body.type === 'relay.ack'), false);
});

test('bound channels cannot be stolen and never route replies from another runtime or generation', () => {
  const f = authorityFixture(); const r = f.runtime(); const beta = f.runtime('beta');
  const a = f.client(); const b = f.client('second');
  f.send(a, hello());
  f.send(b, hello()); assert.equal(f.last(b).code, 'authority_channel_in_use');
  f.send(b, envelope('authority.pair', 'channel-1')); assert.equal(f.last(b).code, 'authority_channel_in_use');
  f.relay.runtimeMessage(beta, accepted()); assert.equal(f.messages(a).length, 0);
  f.relay.disconnect(r);
  const replacement = f.runtime();
  f.relay.runtimeMessage(r, accepted()); assert.equal(f.messages(a).length, 0);
  f.relay.runtimeMessage(replacement, accepted()); assert.equal(f.messages(a).length, 0);
  f.send(a, command()); assert.equal(f.last(a).code, 'authority_channel_unavailable');
  f.send(a, hello()); f.relay.runtimeMessage(replacement, accepted());
  assert.equal(f.last(a).type, 'relay.authority');
});

test('idle disconnect closes runtime challenge before a fresh hello can reuse the channel', () => {
  const f = authorityFixture(); const r = f.runtime(); const a = f.client(); const b = f.client('second');
  f.send(a, hello()); f.relay.disconnect(a);
  assert.equal(f.relay.authority.channels.size, 0);
  assert.deepEqual(f.last(r), { type: 'authority.close', channelId: 'channel-1' });
  f.relay.runtimeMessage(r, accepted()); assert.equal(f.messages(a).length, 0);
  f.send(b, command()); assert.equal(f.last(b).code, 'authority_channel_unavailable');
  f.send(b, hello()); assert.deepEqual(f.last(r), hello());
});

test('32 channels per runtime and existing client rate limit remain enforced', () => {
  const f = authorityFixture(); f.runtime(); f.runtime('beta'); const c = f.client();
  for (let index = 0; index < 32; index += 1) f.send(c, hello(`channel-${index}`));
  f.send(c, hello('overflow')); assert.equal(f.last(c).code, 'authority_channel_capacity');
  f.send(c, hello('beta-channel'), 'beta');
  assert.equal(f.last(c).code, 'authority_channel_capacity'); // no new success ack
  assert.equal(f.relay.authority.channels.size, 2);
  f.advance(60_000);
  for (let index = 0; index < 61; index += 1) f.send(c, hello());
  assert.equal(f.last(c).code, 'rate_limited');
});

test('runtime ACL, revoked clients and unsupported runtimes are rejected before forwarding', () => {
  const f = authorityFixture(); const r = f.runtime(); const c = f.client('phone', ['beta']);
  f.send(c, hello()); assert.equal(f.last(c).code, 'runtime_forbidden');
  f.runtime('beta', []); f.send(c, hello(), 'beta'); assert.equal(f.last(c).code, 'authority_unsupported');
  const revoked = f.client('revoked'); f.revoked.add('device-revoked');
  f.send(revoked, hello()); assert.equal(f.last(revoked).code, 'unauthorized');
  assert.equal(f.messages(r).length, 1);
});

test('new runtimes require authority for every legacy command; old runtime behavior remains', () => {
  const f = authorityFixture(); const r = f.runtime(); const c = f.client();
  for (const body of [{ type: 'run_request', requestId: 'request-1', sessionId: 'session-1', text: 'hello' },
    { type: 'tool_approval_response', approvalId: 'approval-1', approved: true },
    { type: 'session.list.request' }, { type: 'agents.subscribe.request' }]) {
    f.send(c, body); assert.equal(f.last(c).code, 'authority_required');
  }
  assert.equal(f.messages(r).length, 1);
  const old = f.runtime('beta', []);
  f.send(c, { type: 'session.list.request' }, 'beta');
  assert.equal(f.last(old).type, 'session.list.request');
});

test('uncertain transport sends do not generate execution ack or automatic retry', () => {
  const f = authorityFixture(); const r = f.runtime(); const c = f.client();
  f.send(c, hello()); f.failing.add(r); f.send(c, command());
  assert.equal(f.last(c).code, 'outcome_unknown');
  const count = f.messages(r).length;
  f.advance(1000); f.relay.prune(); assert.equal(f.messages(r).length, count);
  assert.equal(f.messages(c).some(body => body.type === 'relay.ack'), false);
});

test('notification ownership starts only at exact runtime acceptance and preserves body content', () => {
  const f = authorityFixture(); const r = f.runtime(); const c = f.client();
  f.send(c, hello()); f.send(c, command());
  const event = runtimeMessage('channel-1', { type: 'relay.event', body: {
    type: 'completed', requestId: 'request-1', sessionId: 'session-1', output: 'שלום exact output' } });
  f.relay.runtimeMessage(r, event); assert.equal(f.observed.length, 0);
  f.relay.runtimeMessage(r, accepted('channel-1', 'command-1', 'wrong-request'));
  f.relay.runtimeMessage(r, event); assert.equal(f.observed.length, 0);
  f.relay.runtimeMessage(r, accepted()); f.relay.runtimeMessage(r, event);
  assert.deepEqual(f.observed, [{ identity: { deviceId: 'device-phone', runtimeId: 'alpha',
    requestId: 'request-1', sessionId: 'session-1' }, body: JSON.parse(event.payload).message.body }]);
  assert.equal(f.relay.authority.notifications.requests.size, 0);
  assert.equal(f.last(c).body.payload, event.payload);
});

test('accepted offline notifications survive disconnect, but device revocation clears pending and accepted owners', () => {
  const f = authorityFixture(); const r = f.runtime(); const c = f.client();
  f.send(c, hello()); f.send(c, command()); f.relay.runtimeMessage(r, accepted());
  f.send(c, command('channel-1', 'command-2', 'request-2'));
  f.relay.disconnect(c);
  const required = runtimeMessage('channel-1', { type: 'relay.event', body: { type: 'event',
    name: 'tool.approval.required', requestId: 'request-1', approvalId: 'approval-1' } });
  f.relay.runtimeMessage(r, required); assert.equal(f.observed.length, 1);
  f.relay.revokeDevice('device-phone');
  assert.equal(f.relay.authority.notifications.requests.size, 0);
  assert.equal(f.relay.authority.notifications.pending.size, 0);
  f.relay.runtimeMessage(r, required); assert.equal(f.observed.length, 1);
});

test('notification pending and accepted metadata have bounded retention and clear with runtime generation', () => {
  const f = authorityFixture(); const r = f.runtime(); const c = f.client();
  f.send(c, hello()); f.send(c, command());
  f.advance(12 * 60 * 60 * 1000); f.relay.prune();
  f.relay.runtimeMessage(r, accepted()); assert.equal(f.relay.authority.notifications.requests.size, 0);
  f.send(c, command('channel-1', 'command-2')); f.relay.runtimeMessage(r, accepted('channel-1', 'command-2'));
  assert.equal(f.relay.authority.notifications.requests.size, 1);
  f.advance(12 * 60 * 60 * 1000); f.relay.prune();
  assert.equal(f.relay.authority.notifications.requests.size, 0);
  f.relay.disconnect(r);
  assert.equal(f.relay.authority.channels.size, 0);
  assert.equal(f.relay.authority.detached.size, 0);
});

test('ordinary lock and unlock cycles release idle channel capacity without runtime reconnect', () => {
  const f = authorityFixture(); const r = f.runtime();
  for (let index = 0; index < 40; index += 1) {
    const c = f.client(`phone-${index}`);
    f.send(c, hello(`channel-${index}`));
    assert.equal(f.last(r).type, 'authority.hello');
    f.relay.disconnect(c);
    assert.deepEqual(f.last(r), { type: 'authority.close', channelId: `channel-${index}` });
  }
  assert.equal(f.relay.authority.channels.size, 0);
  assert.equal(f.relay.authority.detached.size, 0);
});

test('disconnect defers close for uncertain work, accepts late ack, preserves offline terminal then closes', () => {
  const f = authorityFixture(); const r = f.runtime(); const c = f.client(); const other = f.client('other');
  f.send(c, hello()); f.send(c, command()); f.relay.disconnect(c);
  assert.equal(f.last(r).type, 'authority.command');
  f.send(other, hello()); assert.equal(f.last(other).code, 'authority_channel_unavailable');
  f.advance(60_000); f.relay.runtimeMessage(r, accepted());
  assert.equal(f.relay.authority.notifications.requests.size, 1);
  const terminal = runtimeMessage('channel-1', { type: 'relay.event', body: {
    type: 'completed', requestId: 'request-1', output: 'offline answer' } });
  f.relay.runtimeMessage(r, terminal);
  assert.equal(f.observed.at(-1).body.output, 'offline answer');
  assert.deepEqual(f.last(r), { type: 'authority.close', channelId: 'channel-1' });
  assert.equal(f.relay.authority.detached.size, 0);
  assert.equal(f.messages(c).length, 0);
});

test('explicit close cannot close another client channel and waits for all accepted requests', () => {
  const f = authorityFixture(); const r = f.runtime(); const c = f.client(); const other = f.client('other');
  f.send(c, hello()); f.send(c, command()); f.relay.runtimeMessage(r, accepted());
  f.send(c, command('channel-1', 'command-2', 'request-2'));
  f.relay.runtimeMessage(r, accepted('channel-1', 'command-2', 'request-2'));
  f.send(other, { type: 'authority.close', channelId: 'channel-1' });
  assert.equal(f.last(other).code, 'authority_channel_in_use');
  f.send(c, { type: 'authority.close', channelId: 'channel-1' });
  assert.equal(f.relay.authority.channels.size, 0);
  for (const requestId of ['request-1', 'request-2']) {
    f.relay.runtimeMessage(r, runtimeMessage('channel-1', { type: 'relay.event', body: { type: 'completed', requestId } }));
    if (requestId === 'request-1') assert.equal(f.last(r).type, 'authority.command');
  }
  assert.deepEqual(f.last(r), { type: 'authority.close', channelId: 'channel-1' });
});

test('expired uncertainty closes detached channel; uncertain close keeps reservation until runtime disconnect', () => {
  const f = authorityFixture(); const r = f.runtime(); const c = f.client();
  f.send(c, hello()); f.send(c, command()); f.relay.disconnect(c);
  f.advance(12 * 60 * 60 * 1000); f.relay.prune();
  assert.deepEqual(f.last(r), { type: 'authority.close', channelId: 'channel-1' });
  const next = f.client('next'); f.send(next, hello());
  f.failing.add(r); f.relay.disconnect(next);
  const count = f.messages(r).length; f.relay.prune(); assert.equal(f.messages(r).length, count);
  const third = f.client('third'); f.send(third, hello());
  assert.equal(f.last(third).code, 'authority_channel_unavailable');
  f.relay.disconnect(r); assert.equal(f.relay.authority.detached.size, 0);
});

test('live subscribe recovery retains its channel while preserving the first notification owner', () => {
  const f = authorityFixture(); const r = f.runtime(); const first = f.client(); const second = f.client('second');
  f.send(first, hello()); f.send(first, command()); f.relay.runtimeMessage(r, accepted());
  f.relay.disconnect(first);
  f.send(second, hello('recovered'));
  f.send(second, envelope('authority.command', 'recovered', { commandId: 'subscribe-1',
    command: { type: 'subscribe_request', requestId: 'request-1' } }));
  f.relay.runtimeMessage(r, runtimeMessage('recovered', { type: 'relay.ack', id: 'subscribe-1',
    body: { requestId: 'request-1', sessionId: 'session-1', status: 'subscribed', terminal: false } }));
  f.relay.disconnect(second);
  assert.equal(f.relay.authority.detached.get(f.relay.runtimePeers.get(r)).size, 2);
  f.relay.runtimeMessage(r, runtimeMessage('recovered', { type: 'relay.event',
    body: { type: 'completed', requestId: 'request-1', sessionId: 'session-1' } }));
  assert.equal(f.observed.at(-1).identity.deviceId, 'device-phone');
  f.relay.prune();
  assert.equal(f.relay.authority.detached.size, 0);
  assert.equal(f.messages(r).filter(frame => frame.type === 'authority.close').length, 2);
});

test('terminal subscribe acknowledgement releases uncertainty without creating a live owner', () => {
  const f = authorityFixture(); const r = f.runtime(); const c = f.client();
  f.send(c, hello());
  f.send(c, envelope('authority.command', 'channel-1', { commandId: 'subscribe-1',
    command: { type: 'subscribe_request', requestId: 'request-1' } }));
  f.relay.disconnect(c);
  f.relay.runtimeMessage(r, runtimeMessage('channel-1', { type: 'relay.ack', id: 'subscribe-1',
    body: { requestId: 'request-1', sessionId: 'session-1', status: 'subscribed', terminal: true } }));
  assert.equal(f.relay.authority.notifications.requests.size, 0);
  assert.equal(f.relay.authority.notifications.pending.size, 0);
  assert.deepEqual(f.last(r), { type: 'authority.close', channelId: 'channel-1' });
});

test('current approval recovery can establish observational owner for a locally-created request', () => {
  const f = authorityFixture(); const r = f.runtime(); const c = f.client();
  f.send(c, hello());
  f.send(c, envelope('authority.command', 'channel-1', { commandId: 'recover-1',
    command: { type: 'request.approvals.request', requestId: 'request-1', sessionId: 'session-1' } }));
  f.relay.runtimeMessage(r, runtimeMessage('channel-1', { type: 'relay.response', id: 'recover-1',
    body: { type: 'request.approvals.response', requestId: 'request-1', sessionId: 'session-1',
      ok: true, approvals: [], finalState: null } }));
  f.relay.disconnect(c);
  f.relay.runtimeMessage(r, runtimeMessage('channel-1', { type: 'relay.event',
    body: { type: 'completed', requestId: 'request-1', sessionId: 'session-1' } }));
  assert.equal(f.observed.at(-1).identity.deviceId, 'device-phone');
  assert.deepEqual(f.last(r), { type: 'authority.close', channelId: 'channel-1' });
});
