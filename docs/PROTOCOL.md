# Protocol and compatibility

This candidate retains the Socket v2 chat transport contract and replaces email
authentication with operator-issued pairing. It does not change
runtime source or expose the complete runtime Web UI API. The `/health` value
`version: 2` identifies the protocol family, not a package release number.

## HTTP

Use the configured HTTPS origin. JSON body limits depend on the route:

| Route | Maximum JSON request body |
| --- | --- |
| `POST /v2/pairing/redeem`, `POST /v2/notifications/read`, `POST /v2/notifications/presence` | 4 KiB (4096 bytes). |
| `PUT /v2/notifications/push` | 8 KiB (8192 bytes). |
| `PUT /v2/notifications/push/preview` | 512 bytes. |

These are application limits; a reverse proxy can impose a smaller limit. The
generated direct-proxy plans currently cap request bodies at 4 KiB. The separate
notification gateway accepts JSON bodies up to 8 KiB and needs its own proxy
configuration. Field validation still applies within each body limit.

Responses are `no-store`. Host must match the configured origin, and a supplied
browser Origin must match it exactly. The local proxy requirements apply to all
routes, including `/health`.

| Method and path | Request / response |
| --- | --- |
| `GET /health` | `{ok:true, version:2}`; no account or runtime details. |
| `POST /v2/pairing/redeem` | `{pairingId, code, deviceName}` → `{token, expiresAt, session:{id,subject,deviceName}}`. |
| `GET /v2/auth/sessions` | Bearer session token → `{sessions:[{id,deviceName,createdAt,expiresAt,current}]}`. |
| `DELETE /v2/auth/sessions/:id` | Bearer session token → `{revoked}`. |
| `POST /v2/auth/logout` | Bearer session token → `{ok:true}`. |
| `GET /v2/runtimes` | Bearer session token → `{runtimes:[...]}` with IDs, online state, model catalog, allowed modes, and capabilities. |

`pairingId` is a random 32-character base64url temporary key; `code` is exactly
six decimal digits, including leading zeros. Both are required. A bundle is
valid for five minutes and five failed attempts; consume and device issuance
share a database transaction. A retry after a lost success response cannot reuse
it: the operator must create a fresh bundle. Neither secret belongs in a URL.
The ordinary Socket API has no HTTP endpoint for generating pairing bundles.
The optional, separately enabled [app-review portal](APP-REVIEW.md) exposes an
authenticated `POST /review/pair` on its own listener/origin, bound to a dedicated
review installation. It is not part of the ordinary Socket API. Legacy email
endpoints are no longer supported.

### Pairing QR, version 1

The operator CLI can encode the existing bundle as raw UTF-8 JSON in a QR:

```json
{"type":"abot-pairing","version":1,"serverUrl":"https://socket.example.test","pairingId":"0123456789abcdefghijklmnopqrstuv","code":"000123","expiresAt":1800000300000}
```

This example is illustrative, not a usable pairing. `expiresAt` is Unix time in
milliseconds; the server remains authoritative for validity. The code is a string
to preserve leading zeros. The QR contains only these six fields, never a runtime
token, permanent device token, configuration file, or secret-bearing URL/deep link.

Clients validate the type/version and field shapes, accept only a canonical HTTPS
origin, display the destination for confirmation, and then use the existing
`POST /v2/pairing/redeem`. Scanning alone must not contact the destination. Suppress
duplicate camera detections while confirmation or redemption is in progress.
The existing expiry, attempt limits and one-use transaction apply unchanged;
creating a new bundle replaces only the pending pairing, not existing devices.
The QR is a bearer enrollment secret, so it must not be retained in logs or sent
to external QR-generation services.

An expired, unknown, consumed or wrong pairing returns `invalid_code` / 401.
General HTTP limits and source/global code-verification limits return `rate_limited` / 429.
Verification quotas apply only after matching an unexpired, unlocked pending pairing
key; malformed, unknown, expired or already-locked pairing requests do not spend them.
A full device list
returns `device_limit` / 429; free a slot locally. Malformed device names return
`invalid_request` / 400 without consuming an otherwise valid pairing.

## Native client WebSocket

Connect to `/v2/realtime` using `Authorization: Bearer <device-session-token>` in
the HTTP upgrade. Credentials are not accepted in URL query parameters. Native
clients should store the token in the platform's secure credential store.
Browser WebSocket APIs cannot set this header; browser support needs its own
designed authentication path.

On connection, the relay sends `authenticated` with the session expiry and
capability flags. Client commands use `{id, runtimeId, body}`. IDs must be unique
per connection. Supported body types are:

- `run_request`, `steer_request`, `tool_approval_response`;
- `request.approvals.request`, `request.approval.decide.request` for an owned request on a capable runtime;
- `session.list.request`, `session.snapshot.request`, `request.events.request`;
- `spark.chat.open.request` on a SPARK-capable runtime;
- `session.delete.request`, `session.messages.clear.request`, `session.message.delete.request`;
- `attachment.upload.request`, `attachment.fetch.request`;
- relay-local `subscribe_request` for a known request belonging to this owner.

The relay returns `relay.ack`, `relay.error`, `relay.response`, or `relay.event`
with the appropriate command ID, runtime ID, and body. An acknowledgement means
dispatched or queued, not completed. Runtime correlations belong to the relay;
the client cannot choose them. Unknown command fields and unsupported operations
are rejected rather than forwarded as a generic admin API.

Tool permission values are `ask`, `full_access`, and `full_plus`, constrained by
the runtime grant. Setup grants only `ask`. The model catalog and supported
reasoning controls come from the connected runtime, not a hardcoded model list.

### SPARK companion chat

The Socket advertises `authenticated.capabilities.sparkChat`. Each runtime in
`/v2/runtimes` reports this capability only when online and advertising
`spark_chat_v1`. Clients must check the per-runtime capability; a runtime feature
alone does not establish support in an older Socket.

Send `{type:'spark.chat.open.request'}` inside the usual authenticated command
envelope. The client supplies no session, model, permission or correlation fields.
The correlated `spark.chat.open.response` contains `ok`, the canonical
`sessionId:'spark-companion'`, `modelProfileId` (or null), `toolPermissionMode` and
`readiness` (`ready`, `model_required`, or `model_unavailable`). Failure responses
contain a bounded public error code. Other runtime fields are not forwarded.

Opening creates or reuses the marked companion without starting a model request.
Load history and recover waiting approvals through the existing APIs. Send chat
through `run_request` with the returned session and permission mode; the runtime
selects its configured SPARK model. Opening can report a mode above the relay's
grant, but does not authorize it: the existing grant check rejects that send.
The runtime also rejects a mode changed since open with
`spark_chat_permission_mismatch`; refresh state and let the user retry, never
silently increase permissions or automatically resubmit an uncertain request.

Unsupported runtimes reject SPARK open/run with `spark_chat_unsupported`.
Correlations remain bound to the requesting client and exact runtime connection,
are consumed once, and expire after 30 seconds. This contract does not expose
SPARK settings writes, collection, jobs or autonomous activity.

### Session mutations

Each runtime in `/v2/runtimes` and the WebSocket `authenticated` frame includes
`capabilities.sessionMutation: true` for these three relay operations. Clients must treat an
absent/false flag as unsupported and require explicit user confirmation.

| Request body | Response body (inside `relay.response`) |
| --- | --- |
| `{type:'session.delete.request', sessionId}` | `{type:'session.delete.response', ok, sessionId, deleted, deletedMessages, deletedRequests}` |
| `{type:'session.messages.clear.request', sessionId}` | `{type:'session.messages.clear.response', ok, sessionId, cleared, deletedMessages, deletedRequests, updatedAt}` |
| `{type:'session.message.delete.request', sessionId, messageId}` | `{type:'session.message.delete.response', ok, sessionId, messageId, deleted, updatedAt, deletedRequestId?, deletedRequestEvents?}` |

Use canonical message IDs from a fresh runtime snapshot, not local UI IDs.
Numeric message IDs are normalized to strings. Only `ok:true` together with
`deleted:true` / `cleared:true` confirms a change; reload canonical history after
the result. The runtime's single-message delete removes only that message row,
plus its associated request replay/context and memory checkpoints; sibling
message rows remain. Session deletion/clearing follows the existing runtime's
history and attachment cleanup semantics.

The relay rejects observed active/uncertain requests and in-flight uploads with
`session_busy`. Before forwarding a mutation it reads a complete snapshot with
`includeRequests:true`; active requests prevent deletion, and an incomplete or
unrecognized snapshot returns `session_state_unavailable`. No snapshot contents
are added to the mutation response. A pending mutation blocks another mutation,
new run or upload in that session (`session_mutation_pending`). It retains this
guard after client disconnect until the outcome or the shared 30-second timeout.
A client disconnected during the read check cannot begin deletion.

This check is not an atomic lock over independent Web UI clients. A request
started directly at the runtime after the check can race with deletion; the
runtime fences deleted generations and that request may be cancelled. Wait for
work on all clients to finish. `outcome_unknown` never authorizes an automatic
retry: reload authoritative history first. Missing sessions report
`session_not_found`; runtime failures remain failures.

## Runtime bridge

Connect to `/agent-bridge` using the key handshake below, then send the
existing `{type:'register', agentId, features?, modelCatalog?}` message. The
registered ID must match the credential's grant. A second connection cannot
replace an already connected runtime with the same ID. Client device credentials
cannot authenticate this role.

### One-use Runtime enrollment and computer authentication

New `setup` and `add-runtime` handoffs contain exactly
`{type:'abot-runtime-enrollment',version:1,runtimeId,agentBridgeUrl,invitationId,invitationCode,expiresAt}`.
The code is 32 random bytes encoded as base64url; its SHA-256 hash, five-minute
expiry and UUID invitation ID live in the private configuration. The grant also
has a stable UUID `identityGeneration`. `invite-runtime` reissues only the
invitation, preserving this generation and the existing modes/legacy token.

The Runtime durably saves a separate Ed25519 transport key before contacting the
server. `publicKey` is canonical base64url SPKI DER (44 bytes); `keyId` is its
lower-case SHA-256 hex digest. The HTTP upgrade uses one of:

- `Authorization: RuntimeEnrollment <base64url-UTF8-JSON>` with exact fields
  `{v:1,runtimeId,invitationId,invitationCode,publicKey,keyId}`.
- `Authorization: RuntimeKey <base64url-UTF8-JSON>` with exact fields
  `{v:1,runtimeId,keyId}` after enrollment.

The server identifies support with `ABot-Runtime-Auth: key-v1` on upgrade
responses, including rejections. Neither format can fall back to bearer. Header
payloads are bounded to 4096 characters. Before any relay attachment the server
sends `{type:'runtime.auth.challenge',v:1,runtimeId,keyId,mode,invitationId,serverOrigin,challenge,expiresAt}`.
`mode` is `enroll` or `key`; `invitationId` is null for key authentication.
The random 32-byte base64url challenge is bound to this websocket, expires after
10 seconds and is single-use. The server clock determines expiry.

The Runtime signs these exact UTF-8 bytes using Ed25519:

```js
JSON.stringify(['abot.runtime.auth.v1', serverOrigin, '/agent-bridge', runtimeId,
  keyId, mode, invitationId, challenge, expiresAt])
```

It replies with exactly `{type:'runtime.auth.proof',v:1,signature}`, where the
64-byte signature is canonical base64url. The server atomically checks the
configured invitation and binds the first successful key, then returns
`{type:'runtime.auth.ok',v:1,runtimeId,keyId}`. Only then may registration occur.
Rejected handshakes close with code 1008 and disclose no credential details.
Pending connections use the existing global/source connection limits; their
messages are limited to 4096 bytes and they expire within 10 seconds.

A signed retry from the bound key recovers a lost result even after invitation
expiry. A different key cannot consume/reissue its way into an existing identity.
Generation changes or config removal disable an existing key; a new invitation
does not rotate or reset it. The identity row remains a permanent bearer fence
for that Runtime ID. Migration detaches any open legacy peer before admitting
the key-authenticated peer. Ordinary duplicate key connections cannot replace a
live connection. Legacy bearer grants remain supported only for IDs never enrolled.

This transport identity is independent of phone authority: phone QR fields,
signing keys, runtime IDs and authorization envelopes are unchanged.

### Phone authority transport

This transport supports the coordinated Runtime 2.6.0 and phone-app change. It
does not enable phone authority on an older runtime or upgrade any deployment.
`authenticated.capabilities.remoteAuthority` advertises Socket transport support;
the corresponding `/v2/runtimes` capability is true only for an online runtime
advertising `remote_authority_v1`. Capability discovery is not authenticated
execution authority and must never enable an unsigned fallback in the app.

The existing client wrapper stays `{id, runtimeId, body}` (`type:'relay.command'`
is also accepted). `body` is one of:

- `{type:'authority.hello', channelId, computerId, phoneKeyId}`
- `{type:'authority.pair', channelId, payload, signature, proof}`
- `{type:'authority.command', channelId, payload, signature}`
- `{type:'authority.close', channelId}`

The pairing invitation and its secret originate locally on the runtime computer.
The secret never passes through Socket. Socket pairing remains a separate weak
transport credential: it does not register a trusted phone key or authorize a
runtime operation. Endpoint pairing verifies phone possession and the invitation
proof; endpoint command admission verifies signatures, target, challenge,
authority revision and sequence before dispatch.

`payload` is the exact UTF-8 JSON string covered by the endpoint signature.
Socket validates only bounded transport fields and canonical encoded signature
and proof shapes. It forwards the body unchanged and never parses/reserializes
the signed string for forwarding. This is authenticity, not confidentiality:
signed content and attachments remain readable on the relay. The 16 MiB encoded
WebSocket-frame limit remains; the payload is not additionally base64-encoded.

Only hello or pair can reserve a channel. A channel belongs to one physical
client connection and one current runtime connection generation, with at most
32 active or detached channels per runtime. A command cannot create a channel,
and another client cannot take over a live or detached binding. A runtime
`authority.frame` is delivered unchanged as
`{type:'relay.authority', runtimeId, body:<authority.frame>}`. Socket does not
emit a run acknowledgement on this path. Only the verified runtime message
from its actual `onAccepted` callback confirms admission:
`relay.ack.body:{requestId,sessionId,status:'accepted'}`.

Signed subscription recovery acknowledges
`{requestId,sessionId,status:'subscribed',terminal:boolean}`. A live subscription
and a current approval-recovery response can restore a delivery view without
creating authority to execute or approve. Terminal history does not retain an
active stream. The app verifies each runtime signature and full channel binding
before passing an inner `relay.ack`, `relay.response`, `relay.event` or
`relay.error` to its existing controllers.

An explicit close or client disconnect removes live client routing immediately.
Idle channels send `authority.close` to the runtime immediately; the runtime
invalidates that challenge before a fresh hello can reuse the ID. Channels with
accepted work or an uncertain run/subscription remain notification-only until
all tracked work terminates or its bounded 12-hour tracking retention expires.
This preserves offline completion and approval notifications without keeping a
client connection or execution grant. Device-session revocation removes these
observational owners and closes their channels. Runtime disconnect clears all
generation-bound routes and observations. A failed close retains its reservation
until runtime disconnect rather than retrying an uncertain operation.

Notification observation uses only matching runtime-origin messages: a run must
first receive its exact signed acceptance; recovery must receive the matching
current runtime response. The first observed request owner retains its inbox
when another channel subscribes. Existing generic notifications and opt-in
previews keep their delivery path. A notification is never approval evidence;
the app must fetch and authenticate current runtime details before an action.

Legacy clear commands remain available only to legacy runtimes. Socket returns
`authority_required` for them when the runtime advertises this feature, while
the new runtime independently rejects every unsigned application command even
if a malicious relay lies about capabilities. Socket rate limits, weak device
revocation, runtime allowlists and connection/frame limits still apply.

## Recovery and capability limits

- A timeout or disconnect can return `outcome_unknown`; do not retry commands
  automatically. Read canonical runtime history/replay to reconcile the result;
  the durable decision retry rules below apply only to that decision, never a run.
- Live `eventSequence` and replay `seqNo` are separate counters. `afterSeq` uses
  the persisted replay counter only.
- Legacy `tool_approval_response` requires a live observed pending approval for
  the correct owner, runtime and request. Positive approval expires after five
  minutes; an explicit decline can remain possible once on that same active
  runtime connection and request. Historical replay never creates authority.
- `cancel` remains false. Restart, cron, configuration, and generic administration
  are not exposed.
- The relay keeps bounded routing state and persistent durable-request ownership
  metadata. It is not an offline queue, conversation store, or exactly-once
  execution service.

### Durable approval recovery

The WebSocket `authenticated.capabilities.durableApprovals` flag describes
whether the Socket has the persistent ownership store required by this API.
Each `/v2/runtimes` entry reports the flag separately: it is true only while that
runtime is online and advertises `request_approvals_v1`. Clients must check the
chosen runtime, not infer its support from the global flag. Older runtimes remain
usable through the legacy path.

To opt in, a new `run_request` includes `approvalMode:'durable_v1'`. Omitting it
retains legacy behavior. The relay persists its owner, originating device,
runtime, session and request identity before forwarding the run. It does not
persist the prompt, approval payload, decision or runtime continuation. An
unavailable capability rejects the opt-in instead of silently downgrading it.

| Request body | Response body inside `relay.response` |
| --- | --- |
| `{type:'request.approvals.request', sessionId, requestId}` | `{type:'request.approvals.response', correlationId, sessionId, requestId, ok:true, approvals:[{request,wait?}], lifecycle, finalState}` |
| `{type:'request.approval.decide.request', sessionId, requestId, approvalId, approved, reason?, generation?, waitId?, revision?, commandId?}` | `{type:'request.approval.decide.response', correlationId, sessionId, requestId, ok:true, result:{accepted,duplicate?,reason?}}` |

Runtime failures use `ok:false,error` with the same scope. The relay assigns the
private correlation; clients correlate the outer command `id`. Only a response
from the current runtime connection with matching request, session and correlation
is accepted. One approval query/decision per request may be in flight at a time.

Recovery requires a durable ownership record admitted by this Socket. When an
authorized paired device queries approvals for a request created directly on
its runtime, the relay can establish that record after a fresh, privately
correlated snapshot from the current runtime connection confirms the exact
session and request. Client-provided history or a replayed
`tool.approval.required` event cannot establish ownership. An existing record
for another owner or session is never reassigned. A decision alone cannot
establish ownership; query the current approvals first.
After a Socket or runtime restart, an authenticated device belonging to the same
installation owner may recover the request; revoking the originating device does
not transfer its credential or notification inbox. Recovery also restores live
delivery for that request. It does not rerun it or reconstruct missed events.

The runtime remains authoritative for pending approvals and their lifecycle.
Durable waits do not inherit the relay's legacy five-minute approval timeout.
For a returned `wait`, send its exact `generation`, `waitId` and `revision` together
with a stable client-generated `commandId`. All four fields are required together;
omit all four only for a legacy approval returned by the runtime. Do not substitute
new wait identities when retrying an uncertain decision. Reuse the original
decision and `commandId` so the runtime can recognize its durable receipt, then
reload canonical state. Accepted duplicate decisions must not execute the action
again. A declined or stale decision remains a refusal, not an invitation to retry
against a newer approval.

Ownership storage is capped at 512 records. Open records are not age-evicted;
confirmed terminal records are retained for 12 hours, or removed after confirmed
deletion of their complete session. Capacity exhaustion rejects new admission.

Use the new pairing-capable client. Email-only personal builds cannot enroll
through this authentication contract. Clients and runtime adapters that omit the
durable approval opt-in retain legacy behavior.

## Notifications

`capabilities.notifications: true` advertises the authenticated notification API.
Session notifications are owned by the **paired device that initiated the request**, or
by the **device that first adopts an unowned computer-created request** through
the verified recovery flow above. Ownership does not follow the current
WebSocket connection: later recovery by another paired device does not transfer
the notification inbox. Other paired devices cannot list or mark that device's
records. There are no new unsolicited WebSocket frame types; clients poll the
inbox while foregrounded and reconcile on resume or push tap.
Agent notifications use a separately negotiated recipient and destination model;
see [Durable Agent notifications](#durable-agent-notifications) below.

| Method and path | Request / response |
| --- | --- |
| `GET /v2/notifications?limit=50&before=<cursor>` | Device inbox, descending time; limit 1–100; opaque optional cursor. |
| `POST /v2/notifications/read` | `{ids:[...]}` (maximum 100) → `{ok:true}`. Unknown or foreign IDs have no effect. |
| `POST /v2/notifications/presence` | `{foreground:boolean,runtimeId?,sessionId?}` → `{ok:true}`; a session requires its runtime. |
| `PUT /v2/notifications/push` | `{provider:'fcm',token}` or `{provider:'gateway',endpointId,sendToken}` → `{ok:true}`. |
| `DELETE /v2/notifications/push` | Remove this device's push registration, preview key and queued deliveries → `{ok:true}`. |
| `PUT /v2/notifications/push/preview` | Exact `{keyId,key}` → `{ok:true}`; opt in after registering push. Replaces the device's key. |
| `DELETE /v2/notifications/push/preview` | Remove this device's preview key and queued ciphertext, retaining generic deliveries → `{ok:true}`. |

The default session-only inbox response is `{version:1,items,nextCursor,unreadCount,unreadByRuntime,
unreadBySession,delivery,registration,preview}`. Each item is
`{id,runtimeId,sessionId,requestId,kind,createdAt,readAt,expiresAt}`; timestamps
are epoch milliseconds, and `readAt` is null until read. `kind` is `completed`,
`failed` or `approval_required`. `unreadByRuntime` maps runtime IDs to counts;
`unreadBySession` maps runtime IDs to session-ID/count maps. `delivery` is
`{mode:'disabled'|'fcm'|'gateway',configured:boolean}`, and `registration` is
`{enabled:boolean}`. `preview` is `{supported:true,enabled:boolean,keyId:string|null}`.
Older servers omit `preview`; clients treat that as unsupported and off. Keys
and registration credentials are never returned by this API.

Foreground presence lasts 45 seconds. Renew while active; `foreground:false`
clears it. Presence is advisory: the phone may be suspended before its background
update arrives, so presence alone never marks records read or suppresses delivery.
Only an explicit authenticated read acknowledgement consumes records and cancels
queued deliveries. Clients acknowledge fetched IDs after showing the conversation.
Counts share the same ledger; they are not runtime transcript read receipts.
Push taps resolve the notification ID through this authenticated inbox
before opening a conversation; a push payload grants no execution or approval authority.

Only validated live `completed`, `failed` and `tool.approval.required` frames for
known relay requests create records. Streaming/progress events and replay do not.
Granted/rejected/terminal events cancel pending approval deliveries. Approval
notifications expire after five minutes; other records after at most seven days
or device credential expiry. Storage is capped at 500 records per device.
Expiration, logout and revocation remove registrations and pending deliveries.
The outbox retries at most five times, with bounded backoff. Duplicate source
events are deduplicated, but provider delivery is not an exactly-once guarantee.

The inbox and queued deliveries survive relay restarts. Live subscriptions must
be restored explicitly; durable ownership permits the scoped recovery described
above. This is not a complete runtime-wide event subscription or an offline
execution queue. Work started outside the relay has no automatic notification
subscription. After an existing computer request is verified and adopted, later
validated live events for that request can create notifications for its adopting
device; recovery does not backfill missed notifications. Never interpret a missing
notification as a failed request or auto-retry it.

Push is disabled unless private operator configuration includes
`notifications.delivery`. A self-built client uses
`{type:'fcm',serviceAccountFile:'./private-sender.json'}`; the path is resolved
relative to the private socket configuration, and sender credentials stay on
that operator's server. The client must belong to the same configured Firebase
project. Official builds can use `{type:'gateway',gatewayOrigin:'https://<trusted-host>'}`
with a separately enrolled endpoint. Clients cannot choose a gateway URL or send
provider credentials through the registration API. A missing or mismatched
configured transport returns `409 push_unavailable`; ordinary chat and the inbox
continue to work with delivery disabled.


### Optional encrypted answer previews

Previews are off by default and enabled per paired device, only after an active
push registration exists. The app generates a random 32-byte AES-256-GCM key and
16-byte key ID, sends both over authenticated HTTPS to its own Socket, and enables
local display only after acknowledgement. Both fields use canonical unpadded
base64url. No email, additional identity provider, or runtime change is involved.
Provider-token rotation preserves the preview setting. Key replacement clears
pending ciphertext. Disabling previews clears the key and ciphertext while leaving
the generic queue intact; unregistering push removes the entire delivery queue.
In-flight sends are aborted where possible, but provider-accepted notifications
cannot be recalled. The client must discard its key immediately on disable/logout.

Only a nonempty final `completed.output` is eligible. The Socket takes a bounded
prefix, removes unsafe controls and bidi override characters, and truncates on a
Unicode scalar boundary to at most 1024 UTF-8 bytes, including an ellipsis when
needed. It is an excerpt, not secret redaction. Approval, failure and progress
content is never included. No plaintext preview is stored in the inbox or outbox.
The inbox remains metadata-only; encrypted content exists only in the pending
outbox and is removed on delivery, read acknowledgement, revocation or expiry.

The exact encrypted envelope is `{v:1,keyId,nonce,ciphertext,expiresAt}`. Nonce is
12 random bytes. Ciphertext contains encrypted UTF-8 followed by the 16-byte GCM
authentication tag (at most 1040 bytes), using canonical unpadded base64url.
Authenticated additional data is UTF-8, with literal newline separators:

```text
ABot push preview v1
<keyId>
<notificationId>
<expiresAt decimal epoch milliseconds>
```

The expiry equals notification expiry, capped by the device credential and seven
days. The device rejects an unknown key, altered ID/expiry/content, expired data
or malformed envelope and retains a generic alert. The gateway receives neither
the key nor plaintext. Its `/v1/deliver` accepts an optional strictly validated
`preview` field alongside the existing fixed delivery fields. Upgrade the gateway
before enabling previews; older gateways do not accept this field.

Encrypted FCM sends have no top-level `notification` or `android.notification`.
Their string-valued data is `notificationId`, `abotPreview` (envelope JSON),
`abotKind` (`completed`), `abotExpiresAt` and `abotBadge`. Android renders the
notification locally. APNs retains a generic alert and sets `mutable-content:1`
for the app's notification-service extension. Generic sends keep their existing
payload. Serialized provider envelopes are bounded to 4096 UTF-8 bytes. Foreground
display and navigation continue to use the authenticated inbox; push cannot grant
access or approval authority.

### Agent workspace

The authenticated capability `agents` describes relay support. Check the selected entry of `GET /v2/runtimes` for an online runtime advertising `agents_v1`. Send `{id,runtimeId,body}` over the authenticated client socket. The runtime registration's historical `agentId` identifies a machine. Workspace operations identify an Agent with `body.targetAgentId`.

| Request body type | Client fields |
| --- | --- |
| `agents.list.request` | `limit?, cursor?` |
| `agents.detail.request` | `targetAgentId, limit?, beforeMessageId?` |
| `agents.message.send.request` | `targetAgentId, clientMessageId, text, intent?, limits?` |
| `agents.action.request` | `targetAgentId, action, text?, limits?, expectedRevision?` |
| `agents.approval.decide.request` | `targetAgentId, approvalId, approved, reason?`, optional durable identity `generation, waitId, revision, commandId` together |
| `agents.authoring.preview.request` | `authoring, targetAgentId?` |
| `agents.create.request`, `agents.update.request` | `expectedRevision` and either `authoring` or the existing `definition, limits, onboarding?`. Updates include `targetAgentId`. |
| `agents.delete.request` | `targetAgentId, expectedRevision` |
| `agents.sessions.request`, `agents.session.request` | `targetAgentId, limit?, cursor?`, plus `sessionId` for a session page |
| `agents.schedules.list.request` | `targetAgentId, limit?, cursor?` |
| `agents.schedules.create.request`, `agents.schedules.update.request` | `targetAgentId, scheduleId, title, text, startAt, intervalMs, maxOccurrences, limits`, plus `expectedRevision` for updates |
| `agents.schedules.cancel.request` | `targetAgentId, scheduleId, expectedRevision` |
| `agents.subscribe.request`, `agents.unsubscribe.request` | No additional fields |

`intent` is `auto` (default), `message`, or `task`. Reuse the same `clientMessageId` when reconciling an uncertain send through a new outer command ID. Actions are `pause`, `cancel`, `steer`, `resume`, `archive`, and `restore`. Steer/resume require text; archive/restore require the expected revision. Configure a name, icon, base prompt, model profile and tool-permission mode in `definition`. The runtime resolves execution policy from the model profile. For guided onboarding, submit `authoring:{name,icon,modelProfileId,toolPermissionMode,onboarding,limits?}`. Draft preview accepts partial choices and returns `data.preview` with the generated `basePrompt`, three model-aware budget `presets` and selected `limits` (null when no budget is ready). To save, send the complete choices. Provide explicit authoring limits only for a custom budget. An existing Agent can be the preview target when editing. Pages default to 50 items with a maximum of 100. The response body limit is 1 MiB.

Responses carry the original outer command ID and `.response` body type. A successful body has `ok:true,data`, and a failure carries `ok:false,error`. Targeted replies echo `targetAgentId`, message sends echo `clientMessageId`, and session pages echo `sessionId`. A created Agent's ID is at `data.agent.id`. If a committed mutation's view cannot be returned, its successful receipt carries `data:{acknowledged:true,needsRefetch:true,targetAgentId,revision?}`. Refresh that Agent using the receipt's ID. A read can return `agents_response_too_large` or `agents_response_too_complex` when its projected data exceeds the transport bounds. List data carries summaries and `nextCursor`. Details carry the public conversation, task, progress, recovery and approvals. Session pages carry conversation messages. Schedule operations return schedule records.

Runtime access grants workspace visibility and pause, cancel and cleanup operations. Socket supplies the authenticated runtime grant's `allowedModes` to the runtime. Starting or continuing execution, deciding a pending approval, configuring a mode or scheduling work requires the allowed range through the Agent's permission level. Approval decisions also check the work session's bound mode because resolving the last pending decision can resume the session. The application can use `canSend` in snapshots to reflect that distinction.

Subscribe, wait for the correlated response with `data.subscribed:true`, then read the snapshot. Each `relay.event` with body `{type:"agents.changed",revision}` invalidates the cached view even if its revision equals the previous one. Runtime work may advance within the same workspace revision. When the runtime disconnects, its still-authorized subscribers receive a final `relay.event` with `{type:"agents.subscription.invalidated",reason:"runtime_disconnected"}` and the affected outer `runtimeId`. Mark that view stale. While the client socket stays connected, retry the subscription with backoff on `runtime_offline` and read a new snapshot after the subscription succeeds. A client reconnect also requires a fresh subscription and snapshot. Subscriptions carry no conversation content or event history.

### Agent orbit summary projection (2026-11-18)

Each remote list entry may include `mission:{id,status}`, `thinkingSince`,
`latestWorkUpdate:{id,missionId,text,createdAt}` and `latestReply.missionId`.
Work updates must bind the current active mission; text is bounded to 1,200
characters. They contain only public model reports, never private assignments,
coordination replies or rationale. Older runtimes may omit these optional fields.
Change hints can arrive during reads: retain the previous usable view while
fetching, and schedule another bounded read rather than erasing displayed notices.

### Durable Agent notifications

Live `agents.changed` invalidations remain unchanged. They are not phone push
notifications. A Runtime advertising both `agents_v1` and
`agents_notifications_v1` may send the separate notification stream only after
`registered.agentNotifications:{version:1}` is present. Echoed feature names alone
are not negotiation: older relays echo unknown advertised names.

A notification frame is:

```json
{
  "type": "agents.notification",
  "eventId": "<64 lowercase SHA-256 hex characters>",
  "targetAgentId": "researcher",
  "missionId": "<mission ID>",
  "messageId": "<public message ID>",
  "reason": "reply",
  "createdAt": 1795000000000,
  "expiresAt": 1795604800000,
  "output": "<optional public model excerpt>"
}
```

Reasons are `reply`, `question`, `completed`, `result`, `exhausted`, `plan`, and
`attention`. The last represents a canonical state needing a user decision when no
public model message exists; it may omit `messageId` and cannot contain a nonempty
`output`. Other reasons require a public message ID. Runtime identity comes from
the authenticated connection and cannot be supplied in this frame. Agent/mission
IDs are nonblank, control-free opaque strings of at most 256 code units; message IDs
allow 4,096. Output allows 600 Unicode code points. Frames are bounded to 24 KiB.
Timestamps are integer epoch milliseconds; retention is at most seven days and
creation time cannot exceed the receiver clock by more than five minutes.

The Socket returns `{type:"agents.notification.ack",eventId}` only after one
transaction stores the Runtime-scoped receipt and all eligible device inbox/outbox
rows. Retrying the identical event is safe after a lost ACK or server restart.
Reusing an event ID with different content is rejected. A valid expired event is
acknowledged without delivery. Receipts expire with the event and are limited to
10,000 per Runtime; capacity/storage failure leaves the event unacknowledged for
bounded Runtime retry. The Runtime establishes an activation baseline so old
conversation history is not sent as new notifications. Neither side reruns work.

Only active paired devices that have automatically negotiated Agent support and
whose pairing/opt-in predates the event receive it. There is no dependency on a
live phone socket, Web UI, currently selected Agent, or an originating chat session.
Operator-paired owner devices retain the configured Runtime list. Runtime-paired
devices receive only events within their explicit scope, created after that grant;
recipient identity cannot be injected by a Runtime event. Replays cannot add newly
paired devices to an already recorded event.

New clients call authenticated `PUT /v2/notifications/capabilities` with
`{agents:true}` and receive `{ok:true,agents:true}`. This is automatic client-version
negotiation, not an extra user setting. Repeated opt-in preserves its original time;
`{agents:false}` cancels queued Agent deliveries. Old clients default to disabled.
Only after successful negotiation, clients add `includeAgents=true` to
`GET /v2/notifications`; default responses retain session-only rows and counts.
An unsupported endpoint on an older server leaves ordinary notifications usable.

Agent inbox rows contain the existing ID, Runtime, kind and timestamps plus
`target:"agent",agentId,missionId,reason,messageId?`. They omit `sessionId` and
`requestId` and must open an Agent conversation, never an internal work session.
Agent-enabled responses add `unreadByAgent` alongside existing counts. Presence may
contain `agentId` instead of `sessionId`, with the same authenticated Runtime scope;
it remains advisory and does not silently mark messages read.

Provider kinds remain compatible: public reply/result/completion maps to
`completed`; questions and other needs-attention events map to `failed`, not tool
approval. The app uses the Agent destination/reason for its user-facing copy.
Push still carries only an opaque inbox ID. Completed public excerpts reuse the
existing opt-in encrypted-preview format; attention content stays generic. No new
plaintext content is retained in the inbox, receipts or delivery queue. Schema v5
preserves existing device tokens, pending pairing, notification IDs, delivery
attempts, registrations and encrypted previews in an atomic migration.

## Runtime-issued scoped phone pairing

A Runtime advertises `socket_pairing_v1` in `register.features` and waits for the
Socket-authored `registered.serverFeatures` to contain that value. Echoed Runtime
features alone do not prove support. Only the currently registered authenticated
Runtime connection can send this control message:

```json
{"type":"socket.pairing.create","id":"<UUID v4>"}
```

Socket derives the target from that connection. Caller-supplied Runtime IDs,
origins, TTLs or other fields are rejected. The correlated success is:

```json
{"type":"socket.pairing.created","id":"<same UUID>","runtimeId":"<authenticated Runtime>","pairing":{"type":"abot-pairing","version":1,"serverUrl":"https://socket.example","pairingId":"<32 base64url characters>","code":"123456","expiresAt":1795000300000}}
```

The weak pairing object retains the existing v1 QR format and the configured
public HTTPS origin. Socket never receives the strong Runtime invitation or its
secret. The trusted Runtime validates this response, creates its local strong
invitation, and displays the combined `abot-pairing` v2 QR. Its expiry is the
minimum of both invitations. Discovery is not authority to pair other computers.

Errors use `{type:"socket.pairing.error",id,code}`. Codes include
`pairing_unsupported`, `invalid_request`, `rate_limited`, `pairing_capacity`,
`pairing_unavailable` and `runtime_forbidden`. UUIDs belong to one Runtime
connection generation. Repeating a successful UUID returns the same still-pending
invitation without extending its five-minute expiry. Superseded, consumed or
expired IDs are unavailable. At most five new mint attempts per minute per Runtime
are admitted, with 512 remembered IDs per connection; reconnect clears those IDs
but does not reset the per-Runtime minute quota. Replies never move to another
connection. A new UUID replaces only that Runtime's unconsumed invitation, leaving
operator invitations and other Runtimes untouched. Consumed receipts expire with
the invitation; storage is bounded to 32 pending/consumed rows per Runtime.

Redeem still uses `POST /v2/pairing/redeem` with
`{pairingId,code,deviceName}`. Without Authorization, a successful scoped invite
creates a normal opaque device token whose transport scope includes only its
Runtime. With a valid existing device bearer, it atomically adds that Runtime to
the same session. Token, session ID, name and fixed expiry remain unchanged; the
response retains `{token,expiresAt,session}`. Supplied invalid credentials fail
with `unauthorized`; they never create a replacement session. A consumed scoped
invitation can be repeated before expiry only with the exact consuming device's
valid bearer and correct code. Anonymous or different-device replay fails.
A lost fresh redemption response has an unknown outcome: obtain a fresh QR, do not
automatically redeem repeatedly or infer that no device was created.

Runtime scope is durable and applies to discovery, live commands, presence and
notification recipients. Extending a scope also updates command admission on an
already connected phone. Agent events predating the Runtime grant are not
backfilled. Scoped devices can list and revoke only their own device session.
Existing/operator-created sessions retain owner scope. Operator invitations
cannot be redeemed with an existing bearer to silently broaden a scoped session.
Strong phone signatures, approvals and execution authority remain Runtime-owned.
