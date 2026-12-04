import { createHash, timingSafeEqual } from 'node:crypto';
import { hasExactFields, isIdentityId, isKeyId, isRuntimeId } from '../protocol/runtime-identity-protocol.mjs';

export const digestToken = (token) => createHash('sha256').update(token).digest('hex');

function validateEnrollment(grant) {
  if (grant.identityGeneration !== undefined && !isIdentityId(grant.identityGeneration)) throw new Error('Invalid Runtime generation');
  if (grant.enrollment === undefined) return;
  const enrollment = grant.enrollment;
  if (!grant.identityGeneration || !hasExactFields(enrollment, ['id', 'codeSha256', 'expiresAt'])) throw new Error('Invalid Runtime invitation');
  if (!isIdentityId(enrollment.id) || !isKeyId(enrollment.codeSha256)) throw new Error('Invalid Runtime invitation');
  if (!Number.isSafeInteger(enrollment.expiresAt) || enrollment.expiresAt <= 0) throw new Error('Invalid Runtime invitation expiry');
}

export function validateRuntimeGrants(grants) {
  if (!Array.isArray(grants) || grants.length < 1 || grants.length > 16) {
    throw new Error('Configure 1 to 16 runtime grants');
  }
  const ids = new Set();
  const digests = new Set();
  return grants.map((grant) => {
    if (!grant || !isRuntimeId(grant.runtimeId) || ids.has(grant.runtimeId)) {
      throw new Error('Invalid or duplicate runtime grant');
    }
    if (grant.tokenSha256 !== undefined && (!isKeyId(grant.tokenSha256) || digests.has(grant.tokenSha256))) {
      throw new Error('Invalid or duplicate runtime grant');
    }
    validateEnrollment(grant);
    if (!grant.tokenSha256 && !grant.identityGeneration) throw new Error('Runtime authentication is required');
    const allowedModes = grant.allowedModes ?? ['ask'];
    if (!Array.isArray(allowedModes) || !allowedModes.includes('ask') ||
        allowedModes.some((mode) => !['ask', 'full_access', 'full_plus'].includes(mode))) {
      throw new Error('Invalid runtime permission ceiling');
    }
    ids.add(grant.runtimeId);
    if (grant.tokenSha256) digests.add(grant.tokenSha256);
    return Object.freeze({ runtimeId: grant.runtimeId,
      ...(grant.tokenSha256 ? { tokenSha256: grant.tokenSha256 } : {}),
      ...(grant.identityGeneration ? { identityGeneration: grant.identityGeneration } : {}),
      ...(grant.enrollment ? { enrollment: Object.freeze({ ...grant.enrollment }) } : {}),
      allowedModes: Object.freeze([...new Set(allowedModes)]) });
  });
}

export function resolveRuntimeCredential(authorization, grants) {
  if (typeof authorization !== 'string' || !/^Bearer [A-Za-z0-9_-]{43,128}$/.test(authorization)) {
    return null;
  }
  const digest = Buffer.from(digestToken(authorization.slice(7)), 'hex');
  let match = null;
  for (const grant of grants) {
    if (!grant.tokenSha256) continue;
    if (timingSafeEqual(digest, Buffer.from(grant.tokenSha256, 'hex'))) match = grant;
  }
  return match;
}
