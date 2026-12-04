import test from 'node:test';
import assert from 'node:assert/strict';
import { authorityFixture, command, envelope, hello, accepted, runtimeMessage } from './remote-authority-fixture.mjs';

function recovery(channelId = 'channel-1', commandId = 'recover-1') {
  return envelope('authority.command', channelId, { commandId,
    command: { type: 'request.approvals.request', requestId: 'request-1', sessionId: 'session-1' } });
}

function rejectedRecovery(channelId = 'channel-1', id = 'recover-1', changes = {}) {
  return runtimeMessage(channelId, { type: 'relay.response', id, body: {
    type: 'request.approvals.response', requestId: 'request-1', sessionId: 'session-1',
    ok: false, error: 'approval_request_not_found', ...changes,
  } });
}

function signedError(channelId = 'channel-1', id = 'recover-1', code = 'request_not_found') {
  return runtimeMessage(channelId, { type: 'relay.error', id, code });
}

test('40 definitive recovery failures release channels and reach the app unchanged without success ack', () => {
  const f = authorityFixture(); const r = f.runtime();
  for (let index = 0; index < 40; index += 1) {
    const c = f.client(`phone-${index}`); const channelId = `channel-${index}`;
    f.send(c, hello(channelId)); f.send(c, recovery(channelId));
    const frame = rejectedRecovery(channelId);
    f.relay.runtimeMessage(r, frame);
    assert.deepEqual(f.last(c), { type: 'relay.authority', runtimeId: 'alpha', body: frame });
    assert.equal(f.messages(c).some(message => message.type === 'relay.ack'), false);
    assert.equal(f.relay.authority.notifications.pending.size, 0);
    f.relay.disconnect(c);
    assert.deepEqual(f.last(r), { type: 'authority.close', channelId });
    assert.equal(f.relay.authority.detached.size, 0);
  }
  assert.equal(f.messages(r).filter(frame => frame.type === 'authority.close').length, 40);
});

test('definitive recovery failure arriving after disconnect releases its notification-only channel', () => {
  const f = authorityFixture(); const r = f.runtime(); const c = f.client();
  f.send(c, hello()); f.send(c, recovery()); f.relay.disconnect(c);
  assert.equal(f.relay.authority.notifications.pending.size, 1);
  assert.equal(f.relay.authority.detached.size, 1);
  f.relay.runtimeMessage(r, rejectedRecovery());
  assert.equal(f.relay.authority.notifications.pending.size, 0);
  assert.equal(f.relay.authority.detached.size, 0);
  assert.deepEqual(f.last(r), { type: 'authority.close', channelId: 'channel-1' });
});

test('bodyless signed errors release exactly the pending run, subscription or recovery command', () => {
  const inputs = [command('channel-1', 'rejected-1'), recovery('channel-1', 'rejected-1'),
    envelope('authority.command', 'channel-1', { commandId: 'rejected-1',
      command: { type: 'subscribe_request', requestId: 'request-1' } })];
  for (const input of inputs) {
    const f = authorityFixture(); const r = f.runtime(); const c = f.client();
    f.send(c, hello()); f.send(c, input);
    const frame = signedError('channel-1', 'rejected-1');
    assert.equal(Object.hasOwn(JSON.parse(frame.payload).message, 'body'), false);
    f.relay.runtimeMessage(r, frame);
    assert.deepEqual(f.last(c).body, frame);
    assert.equal(f.relay.authority.notifications.pending.size, 0);
    f.relay.disconnect(c);
    assert.deepEqual(f.last(r), { type: 'authority.close', channelId: 'channel-1' });
  }
});

test('unsigned, unknown, malformed and mismatched errors cannot clear pending observation', () => {
  const f = authorityFixture(); const r = f.runtime(); const beta = f.runtime('beta'); const c = f.client();
  f.send(c, hello()); f.send(c, recovery());
  const invalid = [
    signedError('channel-1', 'recover-1', 'outcome_unknown'),
    signedError('channel-1', 'recover-1', ''),
    signedError('channel-1', 'recover-1', 'not a code'),
    signedError('channel-1', 'recover-1', 'x'.repeat(102)),
    signedError('channel-1', 'recover-1', 404),
    signedError('channel-1', 'wrong-id'), signedError('wrong-channel'),
    runtimeMessage('channel-1', { type: 'relay.error', id: 'recover-1' }),
    runtimeMessage('channel-1', { type: 'relay.error', runtimeId: 'beta', id: 'recover-1', code: 'request_not_found' }),
    rejectedRecovery('channel-1', 'wrong-id'),
    rejectedRecovery('wrong-channel'),
    rejectedRecovery('channel-1', 'recover-1', { requestId: 'wrong-request' }),
    rejectedRecovery('channel-1', 'recover-1', { sessionId: 'wrong-session' }),
    rejectedRecovery('channel-1', 'recover-1', { type: 'request.approval.decide.response' }),
    rejectedRecovery('channel-1', 'recover-1', { ok: 'false' }),
    { type: 'relay.error', id: 'recover-1', runtimeId: 'alpha', code: 'request_not_found' },
  ];
  for (const frame of invalid) {
    f.relay.runtimeMessage(r, frame);
    assert.equal(f.relay.authority.notifications.pending.size, 1);
  }
  f.relay.runtimeMessage(beta, signedError());
  assert.equal(f.relay.authority.notifications.pending.size, 1);
  f.relay.disconnect(c);
  assert.equal(f.relay.authority.detached.size, 1);
  assert.equal(f.last(r).type, 'authority.command');
});

test('rejecting one exact pending command does not erase another pending command or accepted work', () => {
  const f = authorityFixture(); const r = f.runtime(); const c = f.client();
  f.send(c, hello()); f.send(c, command()); f.relay.runtimeMessage(r, accepted());
  f.send(c, recovery('channel-1', 'recover-1'));
  f.send(c, recovery('channel-1', 'recover-2'));
  f.relay.runtimeMessage(r, signedError('channel-1', 'recover-1'));
  assert.equal(f.relay.authority.notifications.pending.size, 1);
  assert.equal(f.relay.authority.notifications.requests.size, 1);
  assert.equal(f.relay.authority.notifications.views.size, 1);
  f.relay.runtimeMessage(r, rejectedRecovery('channel-1', 'recover-2'));
  assert.equal(f.relay.authority.notifications.pending.size, 0);
  f.relay.runtimeMessage(r, signedError('channel-1', 'command-1'));
  assert.equal(f.relay.authority.notifications.requests.size, 1);
  assert.equal(f.relay.authority.notifications.views.size, 1);
  f.relay.disconnect(c);
  assert.equal(f.relay.authority.detached.size, 1);
  f.relay.runtimeMessage(r, runtimeMessage('channel-1', { type: 'relay.event',
    body: { type: 'completed', requestId: 'request-1', sessionId: 'session-1', output: 'finished' } }));
  assert.equal(f.observed.at(-1).body.output, 'finished');
  assert.equal(f.relay.authority.detached.size, 0);
  assert.deepEqual(f.last(r), { type: 'authority.close', channelId: 'channel-1' });
});
