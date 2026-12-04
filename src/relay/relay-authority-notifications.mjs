import { inspectAuthorityPayload } from '../protocol/remote-authority-protocol.mjs';
import { isRecord, isRelayId, relayError } from './relay-runtime-registration.mjs';

const MAX_PENDING = 512;
const MAX_REQUESTS = 512;
const RETENTION_MS = 12 * 60 * 60 * 1000;
const pendingKey = (runtime, channelId, commandId) => JSON.stringify([runtime.generation, channelId, commandId]);
const requestKey = (runtime, requestId) => JSON.stringify([runtime.generation, requestId]);
const viewKey = (runtime, channelId, requestId) => JSON.stringify([runtime.generation, channelId, requestId]);
const TRACKED_COMMANDS = new Set(['run_request', 'subscribe_request', 'request.approvals.request']);

/** Notification ownership is observational and cannot route, execute or approve. */
export class RelayAuthorityNotifications {
  constructor({ now, observe = () => {} }) {
    this.now = now;
    this.observe = observe;
    this.pending = new Map();
    this.requests = new Map();
    this.views = new Map();
  }

  reserve(client, runtime, frame) {
    if (frame.type !== 'authority.command') return;
    const payload = inspectAuthorityPayload(frame, runtime.runtimeId);
    if (payload?.kind !== 'command' || !isRelayId(payload.commandId)) return;
    const command = payload.command;
    if (!isRecord(command) || !TRACKED_COMMANDS.has(command.type)) return;
    if (!isRelayId(command.requestId)) return;
    if (command.type !== 'subscribe_request' && !isRelayId(command.sessionId)) return;
    const key = pendingKey(runtime, frame.channelId, payload.commandId);
    const previous = this.pending.get(key);
    if (previous) return;
    if (this.pending.size >= MAX_PENDING || this.views.size + this.pending.size >= MAX_REQUESTS) {
      throw relayError('notification_tracking_capacity');
    }
    this.pending.set(key, { runtime, channelId: frame.channelId, deviceId: client.sessionId,
      commandType: command.type, requestId: command.requestId, sessionId: command.sessionId,
      expiresAt: this.now() + RETENTION_MS });
  }

  receive(runtime, frame) {
    const payload = inspectAuthorityPayload(frame, runtime.runtimeId);
    if (payload?.kind !== 'message' || !isRecord(payload.message)) return;
    const message = payload.message;
    if (message.runtimeId !== runtime.runtimeId) return;
    if (message.type === 'relay.error') return this.rejectPending(runtime, frame.channelId, message);
    if (!isRecord(message.body)) return;
    if (message.type === 'relay.ack') return this.accept(runtime, frame.channelId, message);
    if (message.type === 'relay.response') return this.accept(runtime, frame.channelId, message);
    if (message.type !== 'relay.event') return;
    const body = message.body;
    if (!isRelayId(body.requestId)) return;
    const key = requestKey(runtime, body.requestId);
    const owner = this.requests.get(key);
    const view = this.views.get(viewKey(runtime, frame.channelId, body.requestId));
    if (!view) return;
    if (body.sessionId !== undefined && body.sessionId !== view.sessionId) return;
    if (owner && owner.expiresAt > this.now()) this.observeOwner(owner, runtime, body);
    if (body.type === 'completed' || body.type === 'failed') {
      this.requests.delete(key);
      for (const [id, item] of this.views) {
        if (item.runtime === runtime && item.requestId === body.requestId) this.views.delete(id);
      }
    }
  }

  observeOwner(owner, runtime, body) {
    const identity = { deviceId: owner.deviceId, runtimeId: runtime.runtimeId,
      requestId: owner.requestId, sessionId: owner.sessionId };
    try { this.observe(identity, body); } catch { /* Push must not interrupt signed transport. */ }
  }

  rejectPending(runtime, channelId, message) {
    if (!isRelayId(message.id) || !isDefinitiveCommandError(message.code)) return;
    this.pending.delete(pendingKey(runtime, channelId, message.id));
  }

  accept(runtime, channelId, message) {
    if (!isRelayId(message.id)) return;
    const key = pendingKey(runtime, channelId, message.id);
    const pending = this.pending.get(key);
    if (!pending || pending.expiresAt <= this.now()) return;
    const body = message.body;
    if (body.requestId !== pending.requestId || !isRelayId(body.sessionId)) return;
    if (pending.sessionId !== undefined && body.sessionId !== pending.sessionId) return;
    const active = acceptedViewStatus(pending.commandType, message);
    if (active === null) return;
    this.pending.delete(key);
    if (!active) return;
    const record = { ...pending, sessionId: body.sessionId, expiresAt: this.now() + RETENTION_MS };
    this.views.set(viewKey(runtime, channelId, pending.requestId), record);
    const acceptedKey = requestKey(runtime, pending.requestId);
    if (this.requests.has(acceptedKey)) return;
    this.requests.set(acceptedKey, record);
  }

  revokeDevice(deviceId) {
    for (const [key, item] of this.pending) if (item.deviceId === deviceId) this.pending.delete(key);
    for (const [key, item] of this.requests) if (item.deviceId === deviceId) this.requests.delete(key);
    for (const [key, item] of this.views) if (item.deviceId === deviceId) this.views.delete(key);
  }

  hasWork(runtime, channelId) {
    for (const item of this.pending.values()) {
      if (item.runtime === runtime && item.channelId === channelId) return true;
    }
    for (const item of this.views.values()) {
      if (item.runtime === runtime && item.channelId === channelId) return true;
    }
    return false;
  }

  disconnectRuntime(runtime) {
    for (const [key, item] of this.pending) if (item.runtime === runtime) this.pending.delete(key);
    for (const [key, item] of this.requests) if (item.runtime === runtime) this.requests.delete(key);
    for (const [key, item] of this.views) if (item.runtime === runtime) this.views.delete(key);
  }

  prune() {
    for (const [key, item] of this.pending) if (item.expiresAt <= this.now()) this.pending.delete(key);
    for (const [key, item] of this.requests) if (item.expiresAt <= this.now()) this.requests.delete(key);
    for (const [key, item] of this.views) if (item.expiresAt <= this.now()) this.views.delete(key);
  }
}

function acceptedViewStatus(commandType, message) {
  const body = message.body;
  if (commandType === 'run_request') {
    if (message.type !== 'relay.ack' || body.status !== 'accepted') return null;
    return true;
  }
  if (commandType === 'subscribe_request') {
    if (message.type !== 'relay.ack' || body.status !== 'subscribed' || typeof body.terminal !== 'boolean') return null;
    return !body.terminal;
  }
  if (message.type !== 'relay.response' || body.type !== 'request.approvals.response') return null;
  if (body.ok === false) return false;
  if (body.ok !== true) return null;
  if (body.finalState === null) return true;
  if (isRecord(body.finalState) && ['completed', 'failed'].includes(body.finalState.status)) return false;
  return null;
}

function isDefinitiveCommandError(code) {
  if (typeof code !== 'string' || !/^[a-z][a-z0-9_]{1,100}$/u.test(code)) return false;
  return code !== 'outcome_unknown';
}
