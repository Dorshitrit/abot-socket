import { resolve, join } from 'node:path';
import { validateConfiguration } from '../config/config-validation.mjs';
import { writePrivateInstallation } from './setup-files.mjs';
import { AuthService } from '../auth/auth.mjs';
import { createRuntimeInvitation } from './runtime-invitation.mjs';

export function prepareInstallation(options) {
  const invitation = createRuntimeInvitation(options.runtimeId, options.origin);
  const config = validateConfiguration({
    publicOrigin: options.origin,
    port: options.port ?? 8788,
    stateDirectory: './state',
    runtimeGrants: [invitation.grant],
  });
  return { config, runtimeConnection: invitation.runtimeConnection };
}

// Local operator only. No files, accounts, servers, or mail are modified elsewhere.
export function createInstallation(options) {
  if (typeof options.output !== 'string' || !options.output.trim()) {
    throw new Error('Choose a new private output directory');
  }
  const bundle = prepareInstallation(options);
  const directory = resolve(options.output);
  writePrivateInstallation(directory, bundle);
  // A failed state initialization leaves the private installation intact for
  // operator diagnosis; a later `pair` command can issue its first pairing.
  const auth = new AuthService({ stateDirectory: join(directory, 'state') });
  let pairing;
  try { pairing = auth.createPairing(); } finally { auth.close(); }
  return { directory, configPath: join(directory, 'config.json'),
    runtimeConnectionPath: join(directory, 'runtime-connection.json'),
    pairing: { serverUrl: bundle.config.publicOrigin, ...pairing } };
}
