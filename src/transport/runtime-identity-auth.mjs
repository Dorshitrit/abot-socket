import { randomBytes } from 'node:crypto';
import { RUNTIME_AUTH_TIMEOUT, verifiesRuntimeProof } from '../protocol/runtime-identity-protocol.mjs';

/** One challenge belongs to one websocket; no relay operations occur until the proof commits. */
export function beginRuntimeAuthentication({ peer, credential, identities, publicOrigin, now, send, close, accepted }) {
  const publicKey = identities.publicKey(credential);
  if (!publicKey) { close(peer); return null; }
  let finished = false;
  const challenge = { type: 'runtime.auth.challenge', v: 1, runtimeId: credential.runtimeId,
    keyId: credential.keyId, mode: credential.mode, invitationId: credential.invitationId ?? null,
    serverOrigin: publicOrigin, challenge: randomBytes(32).toString('base64url'), expiresAt: now() + RUNTIME_AUTH_TIMEOUT };
  const timer = setTimeout(() => { finished = true; close(peer, 1008, 'Authentication expired'); }, RUNTIME_AUTH_TIMEOUT);
  timer.unref();
  peer.once('close', () => { finished = true; clearTimeout(timer); });
  const fail = () => { finished = true; clearTimeout(timer); close(peer, 1008, 'Authentication failed'); };
  if (!send(peer, challenge)) { fail(); return null; }
  return proof => {
    if (finished) { close(peer); return; }
    finished = true;
    clearTimeout(timer);
    if (now() >= challenge.expiresAt || !verifiesRuntimeProof(proof, challenge, publicKey)) { fail(); return; }
    const result = identities.activate(credential);
    if (!result) { fail(); return; }
    accepted(result.grant, credential.keyId, result.enrolled);
  };
}
