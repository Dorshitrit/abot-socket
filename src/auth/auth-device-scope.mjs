import { AuthError } from './auth-limits.mjs';

/** Absence means an existing/operator-issued owner session, never a scoped empty set. */
export function deviceRuntimeScope(database, deviceId) {
  const scoped = database.prepare('SELECT device_id FROM device_runtime_scopes WHERE device_id = ?').get(deviceId);
  if (!scoped) return null;
  return database.prepare('SELECT runtime_id FROM device_runtime_grants WHERE device_id = ? ORDER BY runtime_id')
    .all(deviceId).map(row => row.runtime_id);
}

/** Called inside issuance/redemption's transaction. Existing owner sessions stay owner sessions. */
export function grantDeviceRuntime(database, deviceId, runtimeId, time, fresh = false) {
  if (fresh) database.prepare('INSERT INTO device_runtime_scopes(device_id) VALUES (?)').run(deviceId);
  if (deviceRuntimeScope(database, deviceId) === null) return;
  database.prepare('INSERT OR IGNORE INTO device_runtime_grants(device_id, runtime_id, granted_at) VALUES (?, ?, ?)')
    .run(deviceId, runtimeId, time);
}

export function allowedRuntimeGrants(principal, grants) {
  if (principal.allowedRuntimeIds === null) return grants;
  if (!Array.isArray(principal.allowedRuntimeIds)) return [];
  return grants.filter(grant => principal.allowedRuntimeIds.includes(grant.runtimeId));
}

export function canManageDevice(database, principal, deviceId) {
  if (principal.sessionId === deviceId) return true;
  return deviceRuntimeScope(database, principal.sessionId) === null;
}

export function assertCanManageDevice(database, principal, deviceId) {
  if (!canManageDevice(database, principal, deviceId)) throw new AuthError('forbidden', 403);
}

export function hasDeviceRuntimeAccess(database, deviceId, runtimeId, now, eventTime = now) {
  if (!database.prepare('SELECT id FROM devices WHERE id = ? AND expires_at > ?').get(deviceId, now)) return false;
  const scope = deviceRuntimeScope(database, deviceId);
  if (scope === null) return true;
  return Boolean(database.prepare(`SELECT device_id FROM device_runtime_grants
    WHERE device_id = ? AND runtime_id = ? AND granted_at <= ?`).get(deviceId, runtimeId, eventTime));
}
