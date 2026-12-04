import { AuthError, sourceKey } from './auth-limits.mjs';
import { issueDeviceSession, readDeviceSession } from './auth-sessions.mjs';
import { grantDeviceRuntime } from './auth-device-scope.mjs';
import { createPairingChallenge, consumePairingAttempt, hasPairingInput, hasValidDeviceName,
  matchesPairingCode, MAX_PAIRING_ATTEMPTS } from './pairing-challenge.mjs';

const failure = (code = 'invalid_code', status = 401) => ({ error: new AuthError(code, status) });

/** Scoped transport credentials only. No Runtime identity keys or strong pairing secret. */
export class AuthRuntimePairingStore {
  constructor({ database, now, runtimeIds }) {
    Object.assign(this, { database, now, runtimeIds });
  }

  owns(input) {
    if (typeof input?.pairingId !== 'string') return false;
    return Boolean(this.database.prepare('SELECT id FROM runtime_pairings WHERE id = ?').get(input.pairingId));
  }

  create(runtimeId) {
    if (!this.isConfiguredRuntime(runtimeId)) throw new AuthError('runtime_forbidden', 403);
    const { pairingId, code, salt, digest, expiresAt } = createPairingChallenge(this.now());
    this.database.transaction(() => {
      this.prune();
      const count = this.database.prepare('SELECT count(*) AS count FROM runtime_pairings WHERE runtime_id = ?').get(runtimeId).count;
      if (count >= 32) throw new AuthError('pairing_capacity', 429);
      this.database.prepare('DELETE FROM runtime_pairings WHERE runtime_id = ? AND consumed_by IS NULL').run(runtimeId);
      this.database.prepare(`INSERT INTO runtime_pairings(id, runtime_id, digest, salt, expires_at, attempts)
        VALUES (?, ?, ?, ?, ?, 0)`).run(pairingId, runtimeId, digest, salt, expiresAt);
    });
    return { pairingId, code, expiresAt };
  }

  isPending(pairingId) {
    return Boolean(this.database.prepare(`SELECT id FROM runtime_pairings
      WHERE id = ? AND expires_at > ? AND consumed_by IS NULL AND attempts < ?`)
      .get(pairingId, this.now(), MAX_PAIRING_ATTEMPTS));
  }

  redeem(input, sourceId, token) {
    const source = sourceKey(sourceId);
    const result = this.database.transaction(() => this.redeemTransaction(input, source, token));
    if (result.error) throw result.error;
    return result;
  }

  redeemTransaction(input, source, token) {
    const time = this.now();
    if (!hasPairingInput(input)) return failure();
    const deviceName = input.deviceName ?? 'Device';
    if (!hasValidDeviceName(deviceName)) return failure('invalid_request', 400);
    const pairing = this.database.prepare('SELECT * FROM runtime_pairings WHERE id = ? AND expires_at > ?')
      .get(input.pairingId, time);
    if (!pairing || pairing.attempts >= MAX_PAIRING_ATTEMPTS) return failure();
    if (!this.isConfiguredRuntime(pairing.runtime_id)) return failure();
    const existing = token === undefined ? null : readDeviceSession(this.database, token, time);
    if (token !== undefined && !existing) return failure('unauthorized');
    if (pairing.consumed_by && pairing.consumed_by !== existing?.session.id) return failure();
    if (!consumePairingAttempt(this.database, source, time)) return failure('rate_limited', 429);
    if (!matchesPairingCode(input.code, pairing)) {
      this.database.prepare('UPDATE runtime_pairings SET attempts = attempts + 1 WHERE id = ?').run(pairing.id);
      return failure();
    }
    if (pairing.consumed_by) return existing;
    let session = existing;
    try { session ??= issueDeviceSession(this.database, time, deviceName.trim()); } catch (error) {
      if (error instanceof AuthError) return { error };
      throw error;
    }
    grantDeviceRuntime(this.database, session.session.id, pairing.runtime_id, time, !existing);
    this.database.prepare('UPDATE runtime_pairings SET consumed_by = ? WHERE id = ?').run(session.session.id, pairing.id);
    return session;
  }

  isConfiguredRuntime(runtimeId) {
    if (typeof runtimeId !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(runtimeId)) return false;
    return this.runtimeIds === undefined || this.runtimeIds.includes(runtimeId);
  }

  prune() { this.database.prepare('DELETE FROM runtime_pairings WHERE expires_at <= ?').run(this.now()); }
}
