export const SOCKET_PAIRING_FEATURE = 'socket_pairing_v1';

export function isSocketPairingId(value) {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
}

export function isSocketPairingCreate(frame) {
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return false;
  if (frame.type !== 'socket.pairing.create' || !isSocketPairingId(frame.id)) return false;
  return Object.keys(frame).every(key => ['type', 'id'].includes(key));
}
