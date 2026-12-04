import { request as httpRequest } from 'node:http';
import { WebSocket } from 'ws';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuthService } from '../src/auth/auth.mjs';
import { createSocketServer } from '../src/transport/server.mjs';
import { digestToken } from '../src/auth/runtime-credentials.mjs';

const headers = { host: 'socket.example.test', 'x-forwarded-proto': 'https', 'x-socket-client-ip': '192.0.2.10' };
export const origin = 'https://socket.example.test';

export async function runtimePairingFixture(t) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'abot-scoped-pairing-')));
  let time = 1_000_000;
  const now = () => time;
  const auth = new AuthService({ stateDirectory: directory, now });
  const tokens = { alpha: 'a'.repeat(43), beta: 'b'.repeat(43) };
  const server = createSocketServer({ stateDirectory: directory, publicOrigin: origin, now,
    runtimeGrants: Object.entries(tokens).map(([runtimeId, token]) => ({ runtimeId, tokenSha256: digestToken(token) })) });
  const address = await server.listen(0);
  t.after(async () => { await server.close(); auth.close(); rmSync(directory, { recursive: true, force: true }); });
  const connect = (path, token) => {
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}${path}`, { headers: { ...headers, authorization: `Bearer ${token}` } });
    const frames = []; const waiters = [];
    socket.on('message', bytes => {
      const value = JSON.parse(bytes.toString()); const waiter = waiters.shift();
      if (waiter) { clearTimeout(waiter.timer); waiter.resolve(value); } else frames.push(value);
    });
    socket.on('error', () => {});
    return { socket,
      opened: new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); }),
      closed: new Promise(resolve => socket.once('close', resolve)),
      send: value => socket.send(JSON.stringify(value)),
      next: () => {
        if (frames.length) return Promise.resolve(frames.shift());
        return new Promise((resolve, reject) => {
          const waiter = { resolve, timer: setTimeout(() => {
            waiters.splice(waiters.indexOf(waiter), 1); reject(new Error('Protocol timeout'));
          }, 2500) }; waiters.push(waiter);
        });
      },
    };
  };
  const runtime = async (id, features = ['socket_pairing_v1', 'remote_authority_v1']) => {
    const peer = connect('/agent-bridge', tokens[id]); await peer.opened;
    peer.send({ type: 'register', agentId: id, features });
    peer.registration = await peer.next(); return peer;
  };
  const request = (path, body, token, method = 'POST', overrides = {}) => new Promise((resolve, reject) => {
    const encoded = body === undefined ? undefined : JSON.stringify(body);
    const req = httpRequest({ hostname: '127.0.0.1', port: address.port, path, method,
      headers: { ...headers, ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        ...(encoded === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(encoded) }), ...overrides } }, res => {
      const chunks = []; res.on('data', bytes => chunks.push(bytes)); res.on('error', reject);
      res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks)) }); } catch (e) { reject(e); } });
    });
    req.setTimeout(2500, () => req.destroy(new Error('HTTP timeout'))); req.on('error', reject); req.end(encoded);
  });
  return { auth, runtime, connect, request, now, advance: ms => { time += ms; } };
}
