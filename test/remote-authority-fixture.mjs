import assert from 'node:assert/strict';
import { Relay } from '../src/relay/relay.mjs';

export const signature = Buffer.alloc(70, 1).toString('base64url');
export const proof = Buffer.alloc(32, 2).toString('base64url');
export const phoneKeyId = 'a'.repeat(64);
export const hello = (channelId = 'channel-1') => ({
  type: 'authority.hello', channelId, computerId: 'computer-1', phoneKeyId,
});
export function envelope(type, channelId, extra = {}, runtimeId = 'alpha') {
  return { type, channelId, payload: JSON.stringify({ v: 1, kind: 'command', runtimeId,
    computerId: 'computer-1', channelId, ...extra }), signature,
  ...(type === 'authority.pair' ? { proof } : {}) };
}
export function command(channelId = 'channel-1', commandId = 'command-1', requestId = 'request-1') {
  return envelope('authority.command', channelId, { commandId, authorityRevision: 1,
    challenge: 'test-challenge', sequence: 1,
    command: { type: 'run_request', requestId, sessionId: 'session-1', text: 'hello' } });
}
export function runtimeMessage(channelId, message, runtimeId = 'alpha') {
  return envelope('authority.frame', channelId, { kind: 'message', authorityRevision: 1,
    challenge: 'test-challenge', sequence: 1, message: { runtimeId, ...message } }, runtimeId);
}
export function accepted(channelId = 'channel-1', commandId = 'command-1', requestId = 'request-1') {
  return runtimeMessage(channelId, { type: 'relay.ack', id: commandId,
    body: { requestId, sessionId: 'session-1', status: 'accepted' } });
}

export function authorityFixture() {
  let time = 1_000;
  let nextId = 0;
  const sent = []; const closed = []; const observed = [];
  const revoked = new Set(); const failing = new Set();
  const relay = new Relay({ now: () => time,
    send: (peer, body) => { sent.push({ peer, body: structuredClone(body) }); return !failing.has(peer); },
    close: (peer, code, reason) => closed.push({ peer, code, reason }),
    isClientAuthorized: client => !revoked.has(client.sessionId),
    observeRequest: (identity, body) => observed.push({ identity, body: structuredClone(body) }) });
  const client = (name = 'phone', allowedRuntimeIds = ['alpha', 'beta']) => {
    const peer = { name };
    assert.equal(relay.attachClient(peer, { subject: 'owner', sessionId: `device-${name}`, allowedRuntimeIds }), true);
    return peer;
  };
  const runtime = (runtimeId = 'alpha', features = ['remote_authority_v1']) => {
    const peer = { runtimeId };
    assert.equal(relay.attachRuntime(peer, { runtimeId, allowedModes: ['ask'] }), true);
    relay.runtimeMessage(peer, { type: 'register', agentId: runtimeId, features });
    return peer;
  };
  const send = (peer, body, runtimeId = 'alpha') => {
    relay.clientMessage(peer, { id: `transport-${++nextId}`, runtimeId, body });
  };
  const messages = peer => sent.filter(item => item.peer === peer).map(item => item.body);
  return { relay, sent, closed, observed, revoked, failing, client, runtime, send, messages,
    advance: ms => { time += ms; }, last: peer => messages(peer).at(-1) };
}
