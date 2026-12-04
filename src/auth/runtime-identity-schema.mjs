/** v7 is additive; an enrolled row is a permanent fence against legacy bearer authentication. */
export const RUNTIME_IDENTITY_SCHEMA = `
  CREATE TABLE runtime_identities (
    runtime_id TEXT PRIMARY KEY, identity_generation TEXT NOT NULL,
    key_id TEXT NOT NULL, public_key TEXT NOT NULL, enrollment_id TEXT NOT NULL,
    created_at INTEGER NOT NULL, authenticated_at INTEGER NOT NULL
  ) STRICT;
`;
