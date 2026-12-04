import { timingSafeEqual } from 'node:crypto';
import { digestToken } from './runtime-credentials.mjs';

function matchesEnrolledIdentity(row, grant, credential) {
  if (!row || !grant?.identityGeneration) return false;
  if (row.identity_generation !== grant.identityGeneration || row.key_id !== credential.keyId) return false;
  return credential.mode !== 'enroll' || row.public_key === credential.publicKey;
}

function matchesPendingInvitation(grant, credential, time) {
  if (!grant?.identityGeneration || !grant.enrollment || credential.mode !== 'enroll') return false;
  if (grant.enrollment.id !== credential.invitationId || grant.enrollment.expiresAt <= time) return false;
  return timingSafeEqual(Buffer.from(grant.enrollment.codeSha256, 'hex'), Buffer.from(digestToken(credential.invitationCode), 'hex'));
}

/** The config owns eligible Runtime IDs; the database owns one irreversible key binding per ID. */
export class RuntimeIdentityStore {
  constructor({ database, grants, now = Date.now }) {
    Object.assign(this, { database, grants, now });
  }

  record(runtimeId) { return this.database.prepare('SELECT * FROM runtime_identities WHERE runtime_id = ?').get(runtimeId); }
  grant(runtimeId) { return this.grants.find(grant => grant.runtimeId === runtimeId); }
  allowsLegacy(runtimeId) { return Boolean(this.grant(runtimeId)) && !this.record(runtimeId); }

  publicKey(credential) {
    const grant = this.grant(credential.runtimeId);
    const row = this.record(credential.runtimeId);
    if (row) return matchesEnrolledIdentity(row, grant, credential) ? row.public_key : null;
    return matchesPendingInvitation(grant, credential, this.now()) ? credential.publicKey : null;
  }

  activate(credential) {
    return this.database.transaction(() => {
      const grant = this.grant(credential.runtimeId);
      const row = this.record(credential.runtimeId);
      const time = this.now();
      if (row) {
        if (!matchesEnrolledIdentity(row, grant, credential)) return null;
        this.database.prepare('UPDATE runtime_identities SET authenticated_at = ? WHERE runtime_id = ?').run(time, credential.runtimeId);
        return { grant, enrolled: false };
      }
      if (!matchesPendingInvitation(grant, credential, time)) return null;
      this.database.prepare(`INSERT INTO runtime_identities
        (runtime_id, identity_generation, key_id, public_key, enrollment_id, created_at, authenticated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(credential.runtimeId, grant.identityGeneration, credential.keyId, credential.publicKey, credential.invitationId, time, time);
      return { grant, enrolled: true };
    });
  }

  isAuthorized(runtimeId, keyId) {
    if (keyId === undefined) return this.allowsLegacy(runtimeId);
    return matchesEnrolledIdentity(this.record(runtimeId), this.grant(runtimeId), { mode: 'key', keyId });
  }
}
