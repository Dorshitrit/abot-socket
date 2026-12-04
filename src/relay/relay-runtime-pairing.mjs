import { SOCKET_PAIRING_FEATURE, isSocketPairingCreate, isSocketPairingId } from '../protocol/runtime-pairing-protocol.mjs';
import { pairingQrPayload } from '../pairing/pairing-qr-payload.mjs';
import { WindowLimiter } from '../transport/transport-limits.mjs';

/** Control replies are weak invitations, never endpoint authentication or execution approval. */
export class RelayRuntimePairing {
  constructor({ now, auth, publicOrigin, transmit }) {
    Object.assign(this, { now, auth, publicOrigin, transmit });
    this.pending = new Map();
    this.seen = new Map();
    this.limiter = new WindowLimiter({ limit: 5, windowMs: 60_000, capacity: 32, now });
  }

  registration() { return this.auth ? { serverFeatures: [SOCKET_PAIRING_FEATURE] } : {}; }

  receive(runtime, body) {
    if (body.type !== 'socket.pairing.create') return false;
    if (!this.auth || !runtime.features.includes(SOCKET_PAIRING_FEATURE)) {
      this.error(runtime, body.id, 'pairing_unsupported'); return true;
    }
    if (!isSocketPairingCreate(body)) {
      this.error(runtime, body.id, 'invalid_request'); return true;
    }
    this.prune();
    const attempts = this.pending.get(runtime) ?? new Map();
    const cached = attempts.get(body.id);
    if (cached) return this.replyCached(runtime, cached);
    const seen = this.seen.get(runtime) ?? new Set();
    if (seen.has(body.id)) { this.error(runtime, body.id, 'pairing_unavailable'); return true; }
    if (seen.size >= 512) { this.error(runtime, body.id, 'pairing_capacity'); return true; }
    if (!this.limiter.allow(runtime.runtimeId)) {
      this.error(runtime, body.id, 'rate_limited'); return true;
    }
    try {
      seen.add(body.id);
      this.seen.set(runtime, seen);
      const details = this.auth.createRuntimePairing(runtime.runtimeId);
      const pairing = JSON.parse(pairingQrPayload({ serverUrl: this.publicOrigin, ...details }));
      const response = { type: 'socket.pairing.created', id: body.id, runtimeId: runtime.runtimeId, pairing };
      attempts.set(body.id, response);
      this.pending.set(runtime, attempts);
      this.transmit(runtime.peer, response);
    } catch (error) {
      this.error(runtime, body.id, error instanceof Error && /^[a-z_]{1,64}$/.test(error.code ?? '') ? error.code : 'pairing_unavailable');
    }
    return true;
  }

  replyCached(runtime, response) {
    if (!this.auth.isRuntimePairingPending(response.pairing.pairingId)) {
      this.error(runtime, response.id, 'pairing_unavailable'); return true;
    }
    this.transmit(runtime.peer, response);
    return true;
  }

  error(runtime, id, code) {
    if (isSocketPairingId(id)) this.transmit(runtime.peer, { type: 'socket.pairing.error', id, code });
  }

  disconnect(runtime) { this.pending.delete(runtime); this.seen.delete(runtime); }

  prune() {
    this.limiter.prune();
    for (const [runtime, attempts] of this.pending) {
      for (const [id, response] of attempts) if (response.pairing.expiresAt <= this.now()) attempts.delete(id);
      if (attempts.size === 0) this.pending.delete(runtime);
    }
  }
}
