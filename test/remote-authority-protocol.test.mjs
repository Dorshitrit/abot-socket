import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_ATTACHMENT_BYTES, MAX_MESSAGE_BYTES } from '../src/protocol/protocol.mjs';
import { validateRemoteAuthorityCommand, validateRemoteAuthorityFrame,
  inspectAuthorityPayload, supportsRemoteAuthority } from '../src/protocol/remote-authority-protocol.mjs';
import { envelope, hello, signature } from './remote-authority-fixture.mjs';

test('transport preserves exact signed bytes and does not claim to verify the signature', () => {
  const frame = envelope('authority.command', 'channel-1');
  frame.payload = ' { "v":1, "text":"שלום\\nworld", "unknown": [1, 2] } ';
  assert.equal(validateRemoteAuthorityCommand(frame), frame);
  assert.equal(frame.payload, ' { "v":1, "text":"שלום\\nworld", "unknown": [1, 2] } ');
  assert.equal(validateRemoteAuthorityCommand(hello()).type, 'authority.hello');
  assert.equal(validateRemoteAuthorityCommand({ type: 'authority.close', channelId: 'channel-1' }).type, 'authority.close');
  assert.equal(validateRemoteAuthorityCommand(envelope('authority.pair', 'pair-1')).type, 'authority.pair');
});

test('invalid envelope fields, signatures, proof, identities and accessors fail closed', () => {
  const frame = envelope('authority.command', 'channel-1');
  for (const candidate of [null, [], { ...frame, signature: '' }, { ...frame, signature: `${signature}=` },
    { ...frame, signature: 'a'.repeat(1000) }, { ...frame, channelId: '../channel' },
    { ...frame, proof: 'unexpected' }, { ...frame, payload: {} }, { ...frame, trusted: true },
    { ...hello(), phoneKeyId: 'not-a-key' }, { ...hello(), computerId: '' },
    { type: 'authority.close', channelId: 'channel-1', trusted: true },
    { ...envelope('authority.pair', 'pair-1'), proof: 'short' },
    { ...frame, type: 'authority.frame' }]) {
    assert.throws(() => validateRemoteAuthorityCommand(candidate));
  }
  const accessor = { ...frame };
  Object.defineProperty(accessor, 'payload', { enumerable: true, get() { throw new Error('must not read'); } });
  assert.throws(() => validateRemoteAuthorityCommand(accessor), error => error.message !== 'must not read');
  assert.throws(() => validateRemoteAuthorityFrame(frame));
});

test('10 MiB attachments fit without whole-payload base64; full encoded frame remains bounded', () => {
  const frame = envelope('authority.command', 'channel-1', { command: { type: 'attachment.upload.request',
    sessionId: 'session-1', mimeType: 'application/pdf', data: Buffer.alloc(MAX_ATTACHMENT_BYTES).toString('base64') } });
  assert.ok(Buffer.byteLength(JSON.stringify(frame)) < MAX_MESSAGE_BYTES);
  assert.equal(validateRemoteAuthorityCommand(frame).payload, frame.payload);
  assert.throws(() => validateRemoteAuthorityCommand({ ...frame, payload: 'a'.repeat(MAX_MESSAGE_BYTES) }),
    { code: 'authority_frame_too_large' });
  assert.throws(() => validateRemoteAuthorityCommand({ ...frame, payload: 'א'.repeat(MAX_MESSAGE_BYTES / 2 + 1) }),
    { code: 'authority_frame_too_large' });
});

test('observational parsing rejects mixed target/channel and supports explicit feature detection', () => {
  const frame = envelope('authority.frame', 'channel-1');
  assert.equal(inspectAuthorityPayload(frame, 'beta'), null);
  assert.equal(inspectAuthorityPayload({ ...frame, channelId: 'changed' }, 'alpha'), null);
  assert.equal(inspectAuthorityPayload({ ...frame, payload: 'not json' }, 'alpha'), null);
  assert.equal(inspectAuthorityPayload(frame, 'alpha').runtimeId, 'alpha');
  assert.equal(supportsRemoteAuthority(), true);
  assert.equal(supportsRemoteAuthority({ online: false, features: ['remote_authority_v1'] }), false);
  assert.equal(supportsRemoteAuthority({ online: true, features: [] }), false);
  assert.equal(supportsRemoteAuthority({ online: true, features: ['remote_authority_v1'] }), true);
});
