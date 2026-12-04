/** Recreate pre-v6 fixture state without touching existing authentication/notification rows. */
export function removeRuntimePairingSchema(database) {
  database.prepare('DROP TABLE runtime_identities').run();
  for (const table of ['runtime_pairings', 'device_runtime_grants', 'device_runtime_scopes']) {
    database.prepare(`DROP TABLE ${table}`).run();
  }
}
