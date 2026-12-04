import { MAX_MESSAGE_BYTES, fail, id, record } from './protocol-validation.mjs';

export const REMOTE_AUTHORITY_FEATURE = 'remote_authority_v1';
const CLIENT_TYPES = new Set(['authority.hello', 'authority.pair', 'authority.command', 'authority.close']);
const ENVELOPE_FIELDS = ['type', 'channelId', 'payload', 'signature'];

export function isRemoteAuthorityCommand(type) {
  return typeof type === 'string' && CLIENT_TYPES.has(type);
}

export function supportsRemoteAuthority(runtime) {
  if (runtime === undefined) return true;
  if (runtime.online !== true) return false;
  return runtime.features?.includes(REMOTE_AUTHORITY_FEATURE) === true;
}

function hasCanonicalEncodedBytes(value, minimum, maximum) {
  if (typeof value !== 'string' || value.length > Math.ceil(maximum * 4 / 3)) return false;
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) return false;
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length < minimum || bytes.length > maximum) return false;
  return bytes.toString('base64url') === value;
}

function assertBoundedEnvelope(body) {
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_MESSAGE_BYTES) fail('authority_frame_too_large');
}

function validateSignedEnvelope(body, type) {
  record(body, type === 'authority.pair' ? [...ENVELOPE_FIELDS, 'proof'] : ENVELOPE_FIELDS);
  if (body.type !== type) fail('invalid_authority_frame');
  id(body.channelId);
  if (typeof body.payload !== 'string' || !body.payload) fail('invalid_authority_frame');
  if (Buffer.byteLength(body.payload, 'utf8') > MAX_MESSAGE_BYTES) fail('authority_frame_too_large');
  // The endpoints, never this relay, authenticate DER signatures and payloads.
  if (!hasCanonicalEncodedBytes(body.signature, 8, 80)) fail('invalid_authority_frame');
  if (type === 'authority.pair' && !hasCanonicalEncodedBytes(body.proof, 32, 32)) fail('invalid_authority_frame');
  assertBoundedEnvelope(body);
  return body;
}

/** Validate transport shape only. The exact signed string is never normalized. */
export function validateRemoteAuthorityCommand(body) {
  if (body?.type === 'authority.close') {
    record(body, ['type', 'channelId']);
    id(body.channelId);
    return body;
  }
  record(body, authorityCommandFields(body?.type));
  if (!isRemoteAuthorityCommand(body.type)) fail('invalid_authority_frame');
  if (body.type !== 'authority.hello') return validateSignedEnvelope(body, body.type);
  id(body.channelId);
  id(body.computerId);
  if (typeof body.phoneKeyId !== 'string' || !/^[a-f0-9]{64}$/u.test(body.phoneKeyId)) fail('invalid_authority_frame');
  assertBoundedEnvelope(body);
  return body;
}

function authorityCommandFields(type) {
  if (type === 'authority.hello') return ['type', 'channelId', 'computerId', 'phoneKeyId'];
  if (type === 'authority.pair') return [...ENVELOPE_FIELDS, 'proof'];
  return ENVELOPE_FIELDS;
}

export function validateRemoteAuthorityFrame(body) {
  return validateSignedEnvelope(body, 'authority.frame');
}

/** Untrusted observational view; never an authorization or executable command. */
export function inspectAuthorityPayload(frame, runtimeId) {
  let payload;
  try { payload = JSON.parse(frame.payload); } catch { return null; }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (payload.v !== 1 || payload.runtimeId !== runtimeId || payload.channelId !== frame.channelId) return null;
  return payload;
}
