import { randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';

export const PAIRING_MS = 5 * 60 * 1000;
export const MAX_PAIRING_ATTEMPTS = 5;
export const PAIRING_RATE_WINDOW_MS = 15 * 60 * 1000;
const codeDigest = (code, salt) => scryptSync(code, salt, 32);

export function hasPairingInput(input) {
  if (!input || typeof input !== 'object') return false;
  return !Array.isArray(input);
}

export function hasValidDeviceName(name) {
  if (typeof name !== 'string' || !name.trim()) return false;
  if (name.length > 80) return false;
  return !/[\x00-\x1f\x7f]/.test(name);
}

export function createPairingChallenge(now) {
  const pairingId = randomBytes(24).toString('base64url');
  const code = randomInt(1_000_000).toString().padStart(6, '0');
  const salt = randomBytes(32);
  return { pairingId, code, salt, digest: codeDigest(code, salt), expiresAt: now + PAIRING_MS };
}

export function matchesPairingCode(code, pairing) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return false;
  return timingSafeEqual(pairing.digest, codeDigest(code, pairing.salt));
}

/** Shared durable quota: splitting operator/runtime challenges must not multiply attempts. */
export function consumePairingAttempt(database, source, time) {
  database.prepare('DELETE FROM pairing_attempts WHERE attempted_at <= ?').run(time - PAIRING_RATE_WINDOW_MS);
  const total = database.prepare('SELECT count(*) AS count FROM pairing_attempts').get().count;
  if (total >= 100) return false;
  const attempts = database.prepare('SELECT count(*) AS count FROM pairing_attempts WHERE source = ?').get(source).count;
  if (attempts >= 20) return false;
  database.prepare('INSERT INTO pairing_attempts(source, attempted_at) VALUES (?, ?)').run(source, time);
  return true;
}
