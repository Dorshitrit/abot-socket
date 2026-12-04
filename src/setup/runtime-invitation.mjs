import { randomBytes, randomUUID } from 'node:crypto';
import { digestToken } from '../auth/runtime-credentials.mjs';

export const RUNTIME_INVITATION_LIFETIME = 5 * 60_000;

/** Operator-generated bootstrap only; no durable bearer is written into the handoff. */
export function createRuntimeInvitation(runtimeId, publicOrigin, existing = {}, time = Date.now()) {
  const invitationCode = randomBytes(32).toString('base64url');
  const invitationId = randomUUID();
  const expiresAt = time + RUNTIME_INVITATION_LIFETIME;
  const bridge = new URL('/agent-bridge', publicOrigin);
  bridge.protocol = 'wss:';
  return {
    grant: { ...existing, runtimeId, identityGeneration: existing.identityGeneration ?? randomUUID(),
      allowedModes: existing.allowedModes ?? ['ask'],
      enrollment: { id: invitationId, codeSha256: digestToken(invitationCode), expiresAt } },
    runtimeConnection: { type: 'abot-runtime-enrollment', version: 1, runtimeId,
      agentBridgeUrl: bridge.href, invitationId, invitationCode, expiresAt },
  };
}
