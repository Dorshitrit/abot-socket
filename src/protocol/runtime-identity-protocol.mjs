import { createHash, createPublicKey, verify } from 'node:crypto';

export const RUNTIME_AUTH_TIMEOUT = 10_000;
export const isRuntimeId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
export const isIdentityId = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
export const isKeyId = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function hasExactFields(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
}

export function decodeCanonicalBase64(value, bytes) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > 4096) return null;
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.toString('base64url') !== value || (bytes !== undefined && decoded.length !== bytes)) return null;
  return decoded;
}

export function readRuntimePublicKey(publicKey, keyId) {
  const encoded = decodeCanonicalBase64(publicKey, 44);
  if (!encoded || !isKeyId(keyId)) return null;
  if (createHash('sha256').update(encoded).digest('hex') !== keyId) return null;
  try {
    const key = createPublicKey({ key: encoded, type: 'spki', format: 'der' });
    if (key.asymmetricKeyType !== 'ed25519') return null;
    if (!key.export({ type: 'spki', format: 'der' }).equals(encoded)) return null;
    return key;
  } catch { return null; }
}

export function readRuntimeAuthorization(header) {
  if (typeof header !== 'string' || header.length > 4096) return null;
  const match = /^(RuntimeEnrollment|RuntimeKey) ([A-Za-z0-9_-]+)$/.exec(header);
  if (!match) return null;
  const bytes = decodeCanonicalBase64(match[2]);
  if (!bytes) return null;
  let input;
  try { input = JSON.parse(bytes.toString('utf8')); } catch { return null; }
  const mode = match[1] === 'RuntimeEnrollment' ? 'enroll' : 'key';
  const fields = mode === 'enroll'
    ? ['v', 'runtimeId', 'invitationId', 'invitationCode', 'publicKey', 'keyId'] : ['v', 'runtimeId', 'keyId'];
  if (!hasExactFields(input, fields) || input.v !== 1 || !isRuntimeId(input.runtimeId) || !isKeyId(input.keyId)) return null;
  if (mode === 'key') return { ...input, mode };
  if (!isIdentityId(input.invitationId) || !decodeCanonicalBase64(input.invitationCode, 32)) return null;
  if (!readRuntimePublicKey(input.publicKey, input.keyId)) return null;
  return { ...input, mode };
}

export function runtimeChallengeBytes(challenge) {
  return Buffer.from(JSON.stringify(['abot.runtime.auth.v1', challenge.serverOrigin, '/agent-bridge',
    challenge.runtimeId, challenge.keyId, challenge.mode, challenge.invitationId, challenge.challenge, challenge.expiresAt]));
}

export function verifiesRuntimeProof(proof, challenge, publicKey) {
  if (!hasExactFields(proof, ['type', 'v', 'signature']) || proof.type !== 'runtime.auth.proof' || proof.v !== 1) return false;
  const signature = decodeCanonicalBase64(proof.signature, 64);
  const key = readRuntimePublicKey(publicKey, challenge.keyId);
  if (!signature || !key) return false;
  return verify(null, runtimeChallengeBytes(challenge), key, signature);
}
