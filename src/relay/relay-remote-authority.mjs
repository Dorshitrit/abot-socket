import { REMOTE_AUTHORITY_FEATURE, validateRemoteAuthorityCommand,
  validateRemoteAuthorityFrame } from '../protocol/remote-authority-protocol.mjs';
import { relayError } from './relay-runtime-registration.mjs';
import { RelayAuthorityNotifications } from './relay-authority-notifications.mjs';

const MAX_CHANNELS_PER_RUNTIME = 32;

/** Connection-bound transport only; endpoint signatures are the execution authority. */
export class RelayRemoteAuthority {
  constructor({ now, transmit, deliver, error, connected, observe }) {
    Object.assign(this, { transmit, deliver, error, connected });
    this.channels = new Map();
    this.detached = new Map();
    this.notifications = new RelayAuthorityNotifications({ now, observe });
  }

  dispatch(client, runtime, id, input) {
    if (!runtime.features.includes(REMOTE_AUTHORITY_FEATURE)) throw relayError('authority_unsupported');
    if (!this.connected(client)) throw relayError('unauthorized');
    const frame = validateRemoteAuthorityCommand(input);
    const channels = this.channels.get(runtime) ?? new Map();
    const bound = channels.get(frame.channelId);
    const detached = this.detached.get(runtime) ?? new Map();
    if (detached.has(frame.channelId)) throw relayError('authority_channel_unavailable');
    if (bound && bound !== client) throw relayError('authority_channel_in_use');
    if (frame.type === 'authority.close') {
      if (!bound) throw relayError('authority_channel_unavailable');
      this.detach(runtime, channels, frame.channelId, client.sessionId);
      return;
    }
    if (!bound && frame.type === 'authority.command') throw relayError('authority_channel_unavailable');
    if (!bound && channels.size + detached.size >= MAX_CHANNELS_PER_RUNTIME) throw relayError('authority_channel_capacity');
    this.notifications.reserve(client, runtime, frame);
    channels.set(frame.channelId, client);
    this.channels.set(runtime, channels);
    if (!this.transmit(runtime.peer, frame)) this.error(client, runtime, id, 'outcome_unknown');
    // Only a signed Runtime acceptance can acknowledge execution.
  }

  receive(runtime, input) {
    const frame = validateRemoteAuthorityFrame(input);
    if (!runtime.features.includes(REMOTE_AUTHORITY_FEATURE)) return;
    this.notifications.receive(runtime, frame);
    this.closeDetached(runtime, frame.channelId);
    const client = this.channels.get(runtime)?.get(frame.channelId);
    if (!client || !this.connected(client)) return;
    this.deliver(client, { type: 'relay.authority', runtimeId: runtime.runtimeId, body: frame });
  }

  disconnectClient(client) {
    for (const [runtime, channels] of this.channels) {
      for (const [channelId, owner] of channels) {
        if (owner !== client) continue;
        this.detach(runtime, channels, channelId, client.sessionId);
      }
      if (channels.size === 0) this.channels.delete(runtime);
    }
    // Accepted notifications survive normal app disconnect, like legacy requests.
  }

  revokeDevice(deviceId) {
    this.notifications.revokeDevice(deviceId);
    for (const [runtime, channels] of this.channels) {
      for (const [channelId, owner] of channels) {
        if (owner.sessionId !== deviceId) continue;
        this.detach(runtime, channels, channelId, deviceId);
      }
      if (channels.size === 0) this.channels.delete(runtime);
    }
    for (const [runtime, channels] of this.detached) {
      for (const [channelId, owner] of channels) {
        if (owner.deviceId === deviceId) this.closeDetached(runtime, channelId);
      }
    }
  }

  disconnectRuntime(runtime) {
    this.channels.delete(runtime);
    this.detached.delete(runtime);
    this.notifications.disconnectRuntime(runtime);
  }

  prune() {
    this.notifications.prune();
    for (const [runtime, channels] of this.detached) {
      for (const channelId of channels.keys()) this.closeDetached(runtime, channelId);
    }
  }

  detach(runtime, channels, channelId, deviceId) {
    channels.delete(channelId);
    if (channels.size === 0) this.channels.delete(runtime);
    const detached = this.detached.get(runtime) ?? new Map();
    detached.set(channelId, { deviceId, closeAttempted: false });
    this.detached.set(runtime, detached);
    this.closeDetached(runtime, channelId);
  }

  closeDetached(runtime, channelId) {
    const detached = this.detached.get(runtime);
    const owner = detached?.get(channelId);
    if (!owner || owner.closeAttempted || this.notifications.hasWork(runtime, channelId)) return;
    // A failed close has an unknown outcome; retain the reservation until disconnect.
    owner.closeAttempted = true;
    if (!this.transmit(runtime.peer, { type: 'authority.close', channelId })) return;
    detached.delete(channelId);
    if (detached.size === 0) this.detached.delete(runtime);
  }
}
