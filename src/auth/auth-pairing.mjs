import { AuthError, sourceKey } from './auth-limits.mjs';
import { issueDeviceSession } from './auth-sessions.mjs';

import { PAIRING_RATE_WINDOW_MS, MAX_PAIRING_ATTEMPTS, createPairingChallenge,
  consumePairingAttempt, hasPairingInput, hasValidDeviceName, matchesPairingCode } from './pairing-challenge.mjs';

const invalidCode = () => ({ error: new AuthError('invalid_code', 401) });

export class AuthPairingStore {
  constructor({ database, now }) {
    this.database = database;
    this.now = now;
  }

  create() {
    const { pairingId, code, salt, digest, expiresAt } = createPairingChallenge(this.now());
    this.database.transaction(() => {
      this.database.prepare('DELETE FROM pairing').run();
      this.database.prepare(`INSERT INTO pairing(singleton, id, digest, salt, expires_at, attempts)
        VALUES (1, ?, ?, ?, ?, 0)`).run(pairingId, digest, salt, expiresAt);
    });
    return { pairingId, code, expiresAt };
  }

  redeem(input, sourceId) {
    const source = sourceKey(sourceId);
    const result = this.database.transaction(() => this.#redeemTransaction(input, source));
    if (result.error) throw result.error;
    return result;
  }

  prune() {
    const time = this.now();
    this.database.transaction(() => {
      this.database.prepare('DELETE FROM pairing WHERE expires_at <= ?').run(time);
      this.database.prepare('DELETE FROM pairing_attempts WHERE attempted_at <= ?').run(time - PAIRING_RATE_WINDOW_MS);
    });
  }

  #redeemTransaction(input, source) {
    const time = this.now();
    if (!hasPairingInput(input)) return invalidCode();
    const { deviceName = 'Device' } = input;
    if (!hasValidDeviceName(deviceName)) return { error: new AuthError('invalid_request', 400) };
    if (typeof input.pairingId !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(input.pairingId)) return invalidCode();
    const pairing = this.database.prepare('SELECT * FROM pairing WHERE id = ? AND expires_at > ?')
      .get(input.pairingId, time);
    if (!pairing || pairing.attempts >= MAX_PAIRING_ATTEMPTS) return invalidCode();
    // Unrelated or unusable challenges must not spend the verification quota.
    if (!consumePairingAttempt(this.database, source, time)) return { error: new AuthError('rate_limited', 429) };
    if (!matchesPairingCode(input.code, pairing)) {
      this.database.prepare('UPDATE pairing SET attempts = attempts + 1 WHERE id = ?').run(pairing.id);
      return invalidCode();
    }
    let session;
    try { session = issueDeviceSession(this.database, time, deviceName.trim()); } catch (error) {
      if (error instanceof AuthError) return { error };
      throw error;
    }
    this.database.prepare('DELETE FROM pairing WHERE id = ?').run(pairing.id);
    return session;
  }

}
