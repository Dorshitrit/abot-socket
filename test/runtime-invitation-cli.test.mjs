import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInstallation } from '../src/setup/setup.mjs';
import { inviteRuntime } from '../src/setup/runtime-enrollment.mjs';
import { runCli } from '../src/cli/cli.mjs';
import { digestToken } from '../src/auth/runtime-credentials.mjs';

const read = path => JSON.parse(readFileSync(path, 'utf8'));
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'abot-runtime-invite-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const installation = createInstallation({ output: join(root, 'installation'), origin: 'https://socket.example.test', runtimeId: 'computer' });
  return { root, ...installation, env: { ABOT_SOCKET_CONFIG: installation.configPath } };
}

test('reissuing an expired invitation preserves generation, modes, phone DB and never prints the invitation secret', t => {
  const f = fixture(t); const config = read(f.configPath);
  config.runtimeGrants[0].enrollment.expiresAt = 1;
  config.runtimeGrants[0].allowedModes = ['ask', 'full_access', 'full_plus'];
  writeFileSync(f.configPath, JSON.stringify(config));
  const state = readFileSync(join(f.directory, 'state/auth.sqlite3'));
  const output = join(f.root, 'fresh'); const logs = [];
  assert.equal(runCli(['invite-runtime', '--runtime-id', 'computer', '--output', output],
    { env: f.env, out: line => logs.push(line), error: line => logs.push(line) }), 0);
  const updated = read(f.configPath); const bundle = read(join(output, 'runtime-connection.json'));
  assert.equal(updated.runtimeGrants[0].identityGeneration, config.runtimeGrants[0].identityGeneration);
  assert.deepEqual(updated.runtimeGrants[0].allowedModes, config.runtimeGrants[0].allowedModes);
  assert.notEqual(bundle.invitationId, config.runtimeGrants[0].enrollment.id);
  assert.ok(bundle.expiresAt > Date.now());
  assert.equal(updated.runtimeGrants[0].enrollment.codeSha256, digestToken(bundle.invitationCode));
  assert.equal(logs.join('\n').includes(bundle.invitationCode), false);
  assert.deepEqual(readFileSync(join(f.directory, 'state/auth.sqlite3')), state);
});

test('legacy migration invitation preserves the old bearer until successful enrollment and unknown runtime cannot be created', t => {
  const f = fixture(t); const config = read(f.configPath);
  config.runtimeGrants[0] = { runtimeId: 'computer', tokenSha256: digestToken('l'.repeat(64)), allowedModes: ['ask', 'full_plus'] };
  writeFileSync(f.configPath, JSON.stringify(config));
  inviteRuntime({ runtimeId: 'computer', output: join(f.root, 'migration') }, f.env);
  const updated = read(f.configPath);
  assert.equal(updated.runtimeGrants[0].tokenSha256, config.runtimeGrants[0].tokenSha256);
  assert.deepEqual(updated.runtimeGrants[0].allowedModes, config.runtimeGrants[0].allowedModes);
  assert.ok(updated.runtimeGrants[0].identityGeneration);
  assert.throws(() => inviteRuntime({ runtimeId: 'missing', output: join(f.root, 'missing') }, f.env), { code: 'runtime_id_missing' });
  assert.deepEqual(read(f.configPath), updated);
});
