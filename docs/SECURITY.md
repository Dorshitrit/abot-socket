# Security boundaries

ABot Socket is a single-owner relay. Each installation has its own runtime
grants, device credentials, private state and HTTPS origin. Every paired device
represents that owner; this is not tenant isolation for unrelated users.

## Authentication and credentials

- Ordinary installations issue pairing through local operator commands. A random temporary
  pairing key and six-digit code expire after five minutes or one successful use.
  Five incorrect code attempts invalidate the challenge; expiry and attempts
  persist across server restarts. Source and global verification limits apply only
  to requests identifying an unexpired, unlocked pending pairing key. Unrelated
  requests do not spend that quota; general HTTP request limits still apply.
- Generating fresh pairing details replaces only the pending challenge, not
  existing devices. Consumption and device creation are atomic in SQLite.
- Device tokens are independently random. Only token digests are stored by the
  server. Sessions last at most 30 days without sliding renewal, survive restarts
  and can be revoked locally or by an authenticated owner device. Revocation and
  expiry close existing WebSockets. At most 10 active device sessions are allowed.
- The app binds credentials to the selected HTTPS origin in iOS Keychain and
  refuses redirects. The pairing key is temporary, not a permanent shared key.
- New Runtime JSON handoffs are five-minute, one-use enrollment invitations.
  The computer creates its own Ed25519 transport key and proves possession for
  each connection. Only its public key is stored by Socket; the handoff contains
  no durable computer credential. Protect an unused invitation against theft.
  Legacy Runtime token hashes remain supported until that ID enrolls; successful
  enrollment permanently fences legacy bearer and closes its existing connection.
  Neither transport credential grants phone execution authority or belongs in the app.
- Configuration is private; state directories are 0700 and files 0600. State
  symlinks, unexpected entries and unsafe ownership/permissions are rejected.
  Keep installation files outside source, and never log codes, keys or bodies.
- Setup and `pair` intentionally display new one-time details to the operator.
  The ordinary Socket HTTP API does not generate or expose pairing bundles and
  offers no email fallback or login bypass.
- A separately enabled [app-review portal](APP-REVIEW.md) can generate and display
  bundles after reviewer authentication. It binds to a dedicated review
  installation, uses a separate listener/origin and must not share production
  state or runtime credentials. Protect its access details as credentials.

## Trusted components

Runtime identity records and configuration are security state. Preserve the stable
`identityGeneration` during invitation reissue, and retain the database through
upgrades. An older configuration must not revive a previously enrolled bearer;
the persistent identity row prevents that downgrade. Restoring an old database
can remove this protection and is not a supported rollback after enrollment.
Removing/readding an enrolled ID never replaces its key automatically. A lost key
requires deliberate operator recovery; use a fresh Runtime ID and explicitly
re-pair its phone, or restore the same protected computer key from an appropriate
backup. Do not erase identity rows or downgrade schemas to bypass enrollment.

The relay and its local reverse proxy remain trusted for content confidentiality
and availability. Legacy runtimes also trust them for execution authority.
There is no email delivery or third-party identity provider. HTTPS/WSS protects
transport; the relay can read routed messages and attachments. This is not
end-to-end encryption against its operator or a compromised relay host.

With the coordinated Runtime 2.6.0 phone-authority protocol, the runtime computer
independently verifies a locally pinned phone identity for remote operations.
The relay does not possess the phone signing key or local pairing secret, cannot
approve a device, and cannot confer execution authority. Local UI and locally
scheduled work retain their independent authorization. Existing app-entry
biometrics or device passcode unlock automatic signing in the phone app; this
does not add a prompt to each command. These endpoint guarantees require the
matching runtime and app; Socket transport alone cannot establish them.

Follow [the proxy requirements](SELF-HOSTING.md#3-configure-https-and-the-proxy-boundary).
The listener is private loopback. Proxy headers must be overwritten by a trusted
local proxy; forwarded addresses are not trustworthy simply because a header
exists. CDN chains require a separate trusted-peer policy.

## Permission and routing limits

For legacy routes, runtime grants limit the permitted tool modes; `ask` is the setup default.
Requests and responses are bound to their runtime connection and private
correlation. Clients cannot use this relay to call generic runtime administration,
restart, or scheduling. Session deletion/clearing is limited to three validated
commands for an authorized runtime, with private response correlations and a
read-before-delete check for active work. See the
[mutation contract and its cross-client race limit](PROTOCOL.md#session-mutations).

The relay validates command shapes, bounds frames, connections and routing state,
and rejects unsupported operations. These controls do not make a compromised
authorized device harmless: it can act within its owner's configured grants.
Revoking that device session removes its relay access.

Paired owner devices can continue requests started directly on an authorized
runtime. Before admitting an unowned request for approval recovery, the relay
verifies its exact session/request identity through a fresh response from that
runtime connection. It never replaces an existing ownership binding for a
different owner or session. The runtime still validates every approval decision
against its current wait; a session snapshot is not approval authority.

The relay does not automatically retry uncertain operations, restore approval
authority from historical events, or provide exactly-once execution. After a
disconnect, reconcile against runtime history before resubmission.

For phone-authority routes, the endpoint owns command allowlists, permissions,
approval validation and replay protection. Socket forwards the exact signed
payload and accepts responses only from the currently bound runtime connection.
At most 32 active/detached channels are retained per runtime. Idle closes retire
the runtime challenge; closes with uncertain or accepted work are deferred for
bounded notification observation. Notification metadata cannot route a command,
restore a channel, or authorize an approval. Device revocation removes both
delivery routes and retained notification ownership. See the
[phone-authority transport contract](PROTOCOL.md#phone-authority-transport).

## SPARK chat boundary

SPARK chat uses the same paired-device runtime access and tool-permission ceiling
as ordinary chat. Opening it exposes only the canonical session, selected model,
permission mode and model readiness, never the full preferences or internal
diagnostics. Runtime support is required before dispatch. The runtime remains
responsible for its marked companion and rereads its policy at every new send;
the relay never caches that policy as permission to execute. Existing approval
ownership and recovery checks remain in force. SPARK configuration and autonomous
activity are outside this API.

## Push preview boundary

Answer previews are opt-in per paired device and off by default. The already
trusted Socket sees final answers and encrypts a bounded excerpt with a random
per-device AES-256-GCM key provisioned over the existing authenticated HTTPS API.
That shared key is stored in the restricted Socket state; it is not sent to the
publisher gateway, FCM or APNs. The gateway validates and forwards ciphertext only.
This protects preview content from delivery intermediaries; it does not protect
against a compromised Socket, device, or its operator. It is not a transcript
end-to-end encryption claim.

Keys are scoped to the paired device, and notification ID and expiry are bound
into authenticated data. Key replacement, disable, logout and revocation remove
queued ciphertext; provider token rotation retains the key. The inbox never
returns preview content or keys. Pending ciphertext is deleted after delivery,
read or expiry. SQLite deletion is logical cleanup, not forensic secure erasure;
protect state backups as credentials. The OS may retain displayed notifications,
and previews can reveal answer content on a lock screen according to user settings.
Disabling cannot recall alerts already accepted or displayed by the provider/OS.
The device must remove its local key immediately so later queued ciphertext falls
back to generic text. Unsupported, expired or invalid payloads also fail generic.

## Validation status

Local tests use dummy principals, a mock runtime. Some
tests exercise loopback HTTP/WebSocket transport. Configuration checking itself
does not send email or open a listener. None of these checks proves a deployed
proxy, domain, or real client/runtime behavior.

Package publication is not a claim of a completed independent security
audit. When investigating a problem, use synthetic credentials and redact
configuration, tokens, codes, and conversation content from reports.

## Unified invitation boundary

Only an authenticated, registered Runtime connection can mint a weak invitation
for its own Runtime ID. The Socket cannot request a different target or learn the
strong Runtime secret through this API. The combined QR must originate in the
trusted local Runtime UI: a Socket-created QR cannot establish trust against a
compromised Socket. No end-to-end confidentiality is claimed.

Scoped phone credentials persist an explicit Runtime allowlist. HTTP discovery,
WebSocket admission, presence and notification writes use that scope; Agent
fanout also checks when the grant was issued. Scoped sessions cannot enumerate or
revoke other device sessions. Operator-issued owner credentials keep their prior
access. Adding another computer with an existing bearer extends its current
session without minting/replacing a token or conferring execution authority.

Scoped and operator redemption share the existing durable attempt quota and
salted code verification. Codes expire after five minutes; consumed scoped
receipts are retryable only by the same authenticated device and expire with the
original challenge. Stored device credentials remain salted hashes. A response
lost before a new device token is saved cannot be recovered by claiming an ID;
clients preserve the unknown result and request a new QR explicitly.
