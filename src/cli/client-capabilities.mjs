import { supportsAgents } from '../protocol/agents-protocol.mjs';
import { supportsSparkChat } from '../protocol/spark-chat-protocol.mjs';
import { supportsRemoteAuthority } from '../protocol/remote-authority-protocol.mjs';

/** Socket-owned API support; runtime identity/features remain separately scoped. */
export function clientCapabilities({ ownership, runtime } = {}) {
  return { cancel: false, remoteAuthority: supportsRemoteAuthority(runtime), durableApprovals: supportsDurableApprovals(ownership, runtime),
    sessionMutation: true, notifications: true, sparkChat: supportsSparkChat(runtime), agents: supportsAgents(runtime) };
}

function supportsDurableApprovals(ownership, runtime) {
  if (!ownership) return false;
  if (runtime === undefined) return true;
  if (runtime.online !== true) return false;
  return Array.isArray(runtime.features) && runtime.features.includes('request_approvals_v1');
}
