import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { WebSocketServer, WebSocket } from 'ws';
import { AuthService } from '../auth/auth.mjs';
import { allowedRuntimeGrants } from '../auth/auth-device-scope.mjs';
import { Relay } from '../relay/relay.mjs';
import { RequestOwnershipStore } from '../relay/request-ownership-store.mjs';
import { handleHttpApi } from './http-api.mjs';
import { WindowLimiter, sameAuthority, jsonResponse, bearerToken, trustedClientAddress } from './transport-limits.mjs';
import { resolveRuntimeCredential, validateRuntimeGrants } from '../auth/runtime-credentials.mjs';
import { clientCapabilities } from '../cli/client-capabilities.mjs';
import { AuthDatabase } from '../auth/auth-database.mjs';
import { NotificationService } from '../notifications/notification-service.mjs';
import { createNotificationDelivery } from '../notifications/notification-delivery.mjs';
import { RuntimeIdentityStore } from '../auth/runtime-identity-store.mjs';
import { readRuntimeAuthorization } from '../protocol/runtime-identity-protocol.mjs';
import { beginRuntimeAuthentication } from './runtime-identity-auth.mjs';

const MAX_FRAME = 16 * 1024 * 1024;
const MAX_BUFFER = 32 * 1024 * 1024;
const MAX_CONNECTIONS = 32;

export function createSocketServer({ stateDirectory, runtimeGrants: grants,
  publicOrigin, tls, now = Date.now, notifications: notificationConfig, notificationDelivery }) {
  const origin = new URL(publicOrigin);
  if (origin.protocol !== 'https:' || origin.origin !== publicOrigin) throw new Error('HTTPS origin required');
  const runtimeGrants = validateRuntimeGrants(grants);
  const database = new AuthDatabase(stateDirectory);
  const identities = new RuntimeIdentityStore({ database, grants: runtimeGrants, now });
  let auth;
  let ownership;
  let notifications;
  try {
    auth = new AuthService({ database, now, runtimeIds: runtimeGrants.map(grant => grant.runtimeId) });
    ownership = new RequestOwnershipStore({ database, now });
    notifications = new NotificationService({ database, now,
      delivery: notificationDelivery ?? createNotificationDelivery(notificationConfig?.delivery ?? { type: 'disabled' }) });
  } catch (error) {
    auth?.close(); database.close(); throw error;
  }
  const peers = new Map();
  let stopped = false;
  const upgrades = new WindowLimiter({ limit: 30, windowMs: 60_000, now });
  const requests = new WindowLimiter({ limit: 120, windowMs: 60_000, now });
  const close = (peer, code = 1008, reason = 'Access denied') => {
    if (peer.readyState === WebSocket.OPEN) peer.close(code, reason);
    else peer.terminate();
  };
  const send = (peer, payload) => {
    if (stopped || peer.readyState !== WebSocket.OPEN) return false;
    const context = peers.get(peer);
    if (context?.role === 'client' && !auth.authenticate(context.token)) {
      close(peer); return false;
    }
    if (context?.role === 'runtime' && !identities.isAuthorized(context.runtimeId, context.keyId)) {
      close(peer); return false;
    }
    let encoded;
    try { encoded = JSON.stringify(payload); } catch { return false; }
    if (Buffer.byteLength(encoded) > MAX_FRAME || peer.bufferedAmount + Buffer.byteLength(encoded) > MAX_BUFFER) {
      close(peer, 1013, 'Receiver capacity exceeded'); return false;
    }
    peer.send(encoded, (error) => { if (error) peer.terminate(); });
    return true;
  };
  const relay = new Relay({ now, send, close, ownership, auth, publicOrigin,
    isClientAuthorized: client => {
      const context = peers.get(client.peer);
      if (stopped || context?.role !== 'client' || client.peer.readyState !== WebSocket.OPEN) return false;
      const principal = auth.authenticate(context.token);
      return principal?.subject === client.subject && principal.sessionId === client.sessionId;
    },
    observeAgentNotification: (runtimeId, event) => notifications.observeAgent(runtimeId, event),
    observeRequest: (identity, body) => notifications.observe(identity, body) });
  const authorityAccepted = (req) => sameAuthority(req, origin) &&
    (Boolean(req.socket.encrypted) || req.headers['x-forwarded-proto'] === 'https');
  const handler = async (req, res) => {
    try {
      if (!authorityAccepted(req)) return jsonResponse(res, 403, { error: 'forbidden' });
      const sourceId = trustedClientAddress(req);
      if (!sourceId) return jsonResponse(res, 403, { error: 'untrusted_proxy' });
      if (!requests.allow(sourceId)) return jsonResponse(res, 429, { error: 'rate_limited' });
      await handleHttpApi(req, res, { auth, runtimeGrants, relay, sourceId, notifications, ownership });
    } catch (error) {
      const status = [400, 401, 403, 404, 409, 413, 415, 429, 503].includes(error.status) ? error.status : 500;
      const code = status === 500 ? 'internal_error' :
        (/^[a-z_]{1,64}$/.test(error.code ?? '') ? error.code : 'request_failed');
      if (!res.headersSent && !res.destroyed) jsonResponse(res, status, { error: code });
    }
  };
  const server = tls ? createHttpsServer(tls, handler) : createHttpServer(handler);
  server.requestTimeout = 15_000;
  server.headersTimeout = 5_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 32;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME,
    perMessageDeflate: false, clientTracking: true });
  wss.on('headers', headers => headers.push('ABot-Runtime-Auth: key-v1'));
  const reject = (socket, status = 401) => socket.end(
    `HTTP/1.1 ${status} Rejected\r\nABot-Runtime-Auth: key-v1\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);

  const fenceLegacyRuntime = runtimeId => {
    for (const [peer, context] of peers) {
      if (context.role !== 'runtime' || context.runtimeId !== runtimeId || context.keyId !== undefined) continue;
      relay.disconnect(peer);
      close(peer);
    }
  };

  const acceptClient = (peer, context, token) => {
    const principal = auth.authenticate(token);
    if (!principal) { close(peer); return; }
    context.role = 'client'; context.token = token; context.sessionId = principal.sessionId;
    const admitted = relay.attachClient(peer, { ...principal,
      allowedRuntimeIds: allowedRuntimeGrants(principal, runtimeGrants).map(grant => grant.runtimeId) });
    if (admitted === false) { close(peer, 1013, 'Capacity exceeded'); return; }
    send(peer, { type: 'authenticated', sessionId: principal.sessionId, expiresAt: principal.expiresAt,
      capabilities: clientCapabilities({ ownership }) });
  };

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (!authorityAccepted(req)) return reject(socket, 403);
    const sourceId = trustedClientAddress(req);
    if (!sourceId) return reject(socket, 403);
    if (peers.size >= MAX_CONNECTIONS || !upgrades.allow(sourceId)) {
      return reject(socket, 429);
    }
    const isRuntime = req.url === '/agent-bridge';
    if (!isRuntime && req.url !== '/v2/realtime') return reject(socket, 404);
    const grant = isRuntime ? resolveRuntimeCredential(req.headers.authorization, runtimeGrants) : null;
    const credential = isRuntime ? readRuntimeAuthorization(req.headers.authorization) : null;
    if (isRuntime && !grant && !credential) return reject(socket);
    if (grant && !identities.allowsLegacy(grant.runtimeId)) return reject(socket);
    if (credential && !identities.publicKey(credential)) return reject(socket);
    const clientToken = isRuntime ? '' : bearerToken(req);
    if (!isRuntime && !auth.authenticate(clientToken)) return reject(socket);
    wss.handleUpgrade(req, socket, head, (peer) => {
      const context = { role: credential ? 'runtime-auth' : isRuntime ? 'runtime' : 'client', alive: true,
        ...(grant ? { runtimeId: grant.runtimeId } : {}) };
      peers.set(peer, context);
      peer.on('error', () => peer.terminate());
      peer.on('close', () => { relay.disconnect(peer); peers.delete(peer); });
      peer.on('pong', () => { context.alive = true; });
      if (grant && relay.attachRuntime(peer, grant) === false) close(peer, 1008, 'Runtime unavailable');
      if (!isRuntime) acceptClient(peer, context, clientToken);
      if (credential) context.authenticate = beginRuntimeAuthentication({ peer, credential, identities, publicOrigin, now, send, close,
        accepted: (identityGrant, keyId, enrolled) => {
          if (enrolled) fenceLegacyRuntime(identityGrant.runtimeId);
          context.role = 'runtime'; context.runtimeId = identityGrant.runtimeId; context.keyId = keyId;
          delete context.authenticate;
          if (relay.attachRuntime(peer, identityGrant) === false) { close(peer, 1008, 'Runtime unavailable'); return; }
          send(peer, { type: 'runtime.auth.ok', v: 1, runtimeId: identityGrant.runtimeId, keyId });
        } });
      peer.on('message', (data, binary) => {
        if (binary) { close(peer, 1008, 'Text messages required'); return; }
        if (context.role === 'runtime-auth' && data.length > 4096) { close(peer); return; }
        let message;
        try { message = JSON.parse(data.toString('utf8')); } catch { close(peer); return; }
        if (!message || Array.isArray(message) || typeof message !== 'object') { close(peer); return; }
        try {
          if (context.role === 'runtime-auth') { context.authenticate?.(message); return; }
          if (context.role === 'runtime') {
            if (!identities.isAuthorized(context.runtimeId, context.keyId)) { close(peer); return; }
            relay.runtimeMessage(peer, message); return;
          }
          const principal = auth.authenticate(context.token);
          if (!principal) { close(peer); return; }
          relay.updateClientRuntimeIds(peer, allowedRuntimeGrants(principal, runtimeGrants).map(grant => grant.runtimeId));
          relay.clientMessage(peer, message);
        } catch { close(peer, 1008, 'Invalid message'); }
      });
    });
  });

  const unsubscribe = auth.subscribeRevocations((sessionId) => {
    relay.revokeDevice(sessionId);
    notifications.revoke(sessionId);
    for (const [peer, context] of peers) if (context.sessionId === sessionId) close(peer);
  });
  const sweep = setInterval(() => {
    auth.prune(); relay.prune(); upgrades.prune(); requests.prune();
    for (const [peer, context] of peers) {
      if (context.role === 'client' && !auth.authenticate(context.token)) close(peer);
      if (context.role === 'runtime' && !identities.isAuthorized(context.runtimeId, context.keyId)) {
        relay.disconnect(peer); close(peer);
      }
    }
  }, 1_000);
  sweep.unref();
  const heartbeat = setInterval(() => {
    for (const [peer, context] of peers) {
      if (!context.alive) { peer.terminate(); continue; }
      context.alive = false;
      if (peer.readyState === WebSocket.OPEN) peer.ping();
    }
  }, 30_000);
  heartbeat.unref();
  notifications.start();
  return {
    listen: (port = 8788) => new Promise((resolve, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(port, '127.0.0.1', () => { server.off('error', rejectListen); resolve(server.address()); });
    }),
    close: () => new Promise((resolve) => {
      if (stopped) { resolve(); return; }
      stopped = true;
      clearInterval(sweep); clearInterval(heartbeat); unsubscribe();
      for (const peer of peers.keys()) peer.terminate();
      wss.close(); server.closeAllConnections();
      server.close(() => {
        void notifications.close().finally(() => { auth.close(); database.close(); resolve(); });
      });
    }),
  };
}
