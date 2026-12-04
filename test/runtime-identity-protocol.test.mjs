import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { identityKey, identityHeader } from './runtime-identity-fixture.mjs';
import { readRuntimeAuthorization, readRuntimePublicKey } from '../src/protocol/runtime-identity-protocol.mjs';
import { createRuntimeInvitation } from '../src/setup/runtime-invitation.mjs';
import { validateRuntimeGrants } from '../src/auth/runtime-credentials.mjs';

test('authorization accepts only exact versioned canonical Ed25519 identities and bounded headers', () => {
  const key = identityKey(); const { runtimeConnection: bundle } = createRuntimeInvitation('computer', 'https://socket.example.test');
  const valid = identityHeader(key, bundle);
  assert.equal(readRuntimeAuthorization(valid).keyId, key.keyId);
  assert.equal(readRuntimeAuthorization(identityHeader(key, null)).mode, 'key');
  for (const header of [valid + '=', valid + ' ', 'RuntimeKey {}', 'RuntimeKey ' + 'a'.repeat(4096), valid.replace('RuntimeEnrollment', 'Bearer')]) {
    assert.equal(readRuntimeAuthorization(header), null);
  }
  const value = JSON.parse(Buffer.from(valid.split(' ')[1], 'base64url'));
  for (const change of [{ v: 2 }, { runtimeId: 'bad runtime' }, { invitationCode: 'short' }, { keyId: 'a'.repeat(64) }, { extra: true }]) {
    const header = 'RuntimeEnrollment ' + Buffer.from(JSON.stringify({ ...value, ...change })).toString('base64url');
    assert.equal(readRuntimeAuthorization(header), null);
  }
  const nonEd25519 = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ format: 'der', type: 'spki' });
  assert.equal(readRuntimePublicKey(nonEd25519.toString('base64url'), createHash('sha256').update(nonEd25519).digest('hex')), null);
});

test('configuration accepts expired invitations for reissue but rejects incomplete identity contracts', () => {
  const { grant } = createRuntimeInvitation('computer', 'https://socket.example.test', {}, 1);
  assert.doesNotThrow(() => validateRuntimeGrants([grant]));
  for (const alteration of [{ identityGeneration: undefined }, { identityGeneration: 'invalid' },
    { enrollment: { ...grant.enrollment, extra: true } }, { enrollment: { ...grant.enrollment, expiresAt: NaN } },
    { enrollment: { ...grant.enrollment, codeSha256: 'short' } }, { tokenSha256: 'short' }]) {
    assert.throws(() => validateRuntimeGrants([{ ...grant, ...alteration }]));
  }
});
