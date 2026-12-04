/** Additive v6: legacy devices retain owner scope; new runtime devices are explicit. */
export const RUNTIME_PAIRING_SCHEMA = `
  CREATE TABLE device_runtime_scopes (
    device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE device_runtime_grants (
    device_id TEXT NOT NULL REFERENCES device_runtime_scopes(device_id) ON DELETE CASCADE,
    runtime_id TEXT NOT NULL, granted_at INTEGER NOT NULL,
    PRIMARY KEY (device_id, runtime_id)
  ) STRICT;
  CREATE TABLE runtime_pairings (
    id TEXT PRIMARY KEY, runtime_id TEXT NOT NULL,
    digest BLOB NOT NULL, salt BLOB NOT NULL,
    expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL CHECK (attempts BETWEEN 0 AND 5),
    consumed_by TEXT REFERENCES devices(id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX runtime_pairings_expiry ON runtime_pairings(expires_at);
  CREATE UNIQUE INDEX runtime_pairings_pending ON runtime_pairings(runtime_id) WHERE consumed_by IS NULL;
`;
