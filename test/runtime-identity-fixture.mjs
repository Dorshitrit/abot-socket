import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { createSocketServer } from '../src/transport/server.mjs';
import { AuthDatabase } from '../src/auth/auth-database.mjs';
import { createRuntimeInvitation } from '../src/setup/runtime-invitation.mjs';
import { digestToken } from '../src/auth/runtime-credentials.mjs';
import { runtimeChallengeBytes } from '../src/protocol/runtime-identity-protocol.mjs';

export const runtimeOrigin = 'https://socket.example.test';
export const proxyHeaders = { host: 'socket.example.test', 'x-forwarded-proto': 'https', 'x-socket-client-ip': '192.0.2.1' };
export const oldToken = 'test_runtime_credential_'.padEnd(64, 'x');

export function identityKey() {
  const pair = generateKeyPairSync('ed25519');
  const publicBytes = pair.publicKey.export({ format: 'der', type: 'spki' });
  return { privateKey: pair.privateKey, publicKey: publicBytes.toString('base64url'),
    keyId: createHash('sha256').update(publicBytes).digest('hex') };
}

export function identityHeader(key, bundle) {
  const body = { v: 1, runtimeId: bundle?.runtimeId ?? 'computer',
    ...(bundle ? { invitationId: bundle.invitationId, invitationCode: bundle.invitationCode, publicKey: key.publicKey } : {}), keyId: key.keyId };
  return `${bundle ? 'RuntimeEnrollment' : 'RuntimeKey'} ${Buffer.from(JSON.stringify(body)).toString('base64url')}`;
}

export function identityProof(key, challenge) {
  return { type: 'runtime.auth.proof', v: 1, signature: sign(null, runtimeChallengeBytes(challenge), key.privateKey).toString('base64url') };
}

export function connectRuntime(address, authorization) {
  const peer = new WebSocket(`ws://127.0.0.1:${address.port}/agent-bridge`, { headers: { ...proxyHeaders, authorization } });
  const frames = [], waiting = [];
  peer.on('error', () => {});
  peer.on('message', data => {
    const frame = JSON.parse(data.toString());
    const waiter = waiting.shift();
    if (waiter) { clearTimeout(waiter.timer); waiter.resolve(frame); } else frames.push(frame);
  });
  return { peer,
    opened: new Promise((resolve, reject) => { peer.once('open', resolve); peer.once('error', reject); }),
    closed: new Promise(resolve => peer.once('close', resolve)),
    send: frame => peer.send(JSON.stringify(frame)),
    next() {
      if (frames.length) return Promise.resolve(frames.shift());
      return new Promise((resolve, reject) => {
        const waiter = { resolve, timer: setTimeout(() => { waiting.splice(waiting.indexOf(waiter), 1); reject(new Error('Missing identity frame')); }, 2000) };
        waiting.push(waiter);
      });
    },
  };
}

export async function identityFixture(t, { legacy = false } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'abot-runtime-identity-')));
  const stateDirectory = join(root, 'state');
  let time = Date.now();
  const invitation = createRuntimeInvitation('computer', runtimeOrigin,
    legacy ? { tokenSha256: digestToken(oldToken), allowedModes: ['ask', 'full_access'] } : {}, time);
  const database = new AuthDatabase(stateDirectory);
  const grants = [invitation.grant, { runtimeId: 'untouched', tokenSha256: digestToken('u'.repeat(64)), allowedModes: ['ask'] }];
  let app, address;
  const start = async () => {
    app = createSocketServer({ stateDirectory, runtimeGrants: grants, publicOrigin: runtimeOrigin, now: () => time });
    address = await app.listen(0);
  };
  t.after(async () => { await app?.close(); database.close(); rmSync(root, { recursive: true, force: true }); });
  await start();
  return { database, grants, bundle: invitation.runtimeConnection, stateDirectory, now: () => time,
    advance: milliseconds => { time += milliseconds; },
    connect: authorization => connectRuntime(address, authorization),
    restart: async () => { await app.close(); await start(); },
  };
}

export async function authenticateRuntime(fixture, key, bundle = fixture.bundle) {
  const connection = fixture.connect(identityHeader(key, bundle));
  await connection.opened;
  const challenge = await connection.next();
  connection.send(identityProof(key, challenge));
  return { connection, challenge, result: await connection.next() };
}
