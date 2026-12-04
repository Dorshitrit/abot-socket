import { resolve } from 'node:path';
import { loadConfiguration } from '../config/config.mjs';
import { validateConfiguration } from '../config/config-validation.mjs';
import { writeRuntimeEnrollment } from './runtime-enrollment-files.mjs';
import { createRuntimeInvitation } from './runtime-invitation.mjs';

export function addRuntime(options, env = process.env, io) {
  return issueRuntimeInvitation(options, env, io, false);
}

export function inviteRuntime(options, env = process.env, io) {
  return issueRuntimeInvitation(options, env, io, true);
}

function issueRuntimeInvitation(options, env, io, existing) {
  // Preserve config selection/legacy-conflict validation without opening the Auth DB.
  loadConfiguration(env);
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(options.runtimeId ?? '')) throw new Error('Invalid Runtime identifier');
  if (typeof options.output !== 'string' || !options.output.trim()) throw new Error('Choose a new private output directory');
  const configPath = resolve(env.ABOT_SOCKET_CONFIG || env.SOCKET_V2_CONFIG);
  return writeRuntimeEnrollment({ configPath, directory: resolve(options.output), prepare(source) {
    const validated = validateConfiguration(source);
    const index = validated.runtimeGrants.findIndex(grant => grant.runtimeId === options.runtimeId);
    if (!existing && index !== -1) {
      throw Object.assign(new Error('Runtime identifier already exists'), { code: 'runtime_id_exists' });
    }
    if (existing && index === -1) throw Object.assign(new Error('Runtime identifier does not exist'), { code: 'runtime_id_missing' });
    const invitation = createRuntimeInvitation(options.runtimeId, validated.publicOrigin, index === -1 ? {} : source.runtimeGrants[index]);
    const runtimeGrants = [...source.runtimeGrants];
    if (index === -1) runtimeGrants.push(invitation.grant);
    else runtimeGrants[index] = invitation.grant;
    const config = { ...source, runtimeGrants };
    validateConfiguration(config);
    return { config, runtimeConnection: invitation.runtimeConnection };
  } }, io);
}
