# Moving to pairing

Installing the package does not change existing services or applications. Use a
separately approved cutover after real-device verification.

## Runtime identity schema upgrade

Version 0.4.0 introduces additive schema v7. Opening schemas v1–v6 upgrades
transactionally while preserving phone sessions/scopes, phone authority routing,
pairing, request ownership and notification state. Runtime identities have a
dedicated table. Existing bearer grants continue working until each Runtime is
explicitly enrolled with a key; updating Socket alone does not migrate computers.

Deploy the compatible Socket first, then a Runtime supporting
`abot-runtime-enrollment` version 1. Back up private config/state and matching
code before deployment. For an existing computer, issue `invite-runtime` for
the same Runtime ID, deliberately restart Socket to load the invitation, and
import it on that computer within five minutes. Preserve its local data and
phone-authority keys. The Runtime saves its transport key before enrollment;
uncertain responses retry that same key, never generate a replacement. The
server commits the key only after a valid websocket challenge signature.

After enrollment, bearer authentication for that ID is permanently disabled,
including any still-open legacy connection. Reissuing an invitation preserves
the generation and cannot rotate an existing key. Removing/readding an ID with a
different generation fails closed rather than resurrecting its old key.

Older binaries reject schema v7. After any identity enrollment, restoring a
pre-upgrade database/configuration would revive legacy credentials and is **not
a supported rollback**. Retain schema7-aware code and identity state, diagnose
and fix forward; do not delete identity records or downgrade the schema. A lost
computer key needs deliberate operator recovery (for example a fresh Runtime ID
and new phone pairing), not an automatic bearer fallback. Before any rollback
without enrollments, inspect changes since the backup, including phone revocations
and notifications; do not blindly restore earlier state.

## Migrating from the legacy email service

The chat envelopes, runtime bridge and runtime credential grants remain compatible.
Authentication changes: the new client uses local-operator pairing instead of
email. Old in-memory sessions cannot be imported. Existing devices must pair to
the new service, receiving separate credentials bound to its HTTPS origin.

1. Back up the current private configuration and deployed version.
2. Prepare a separate candidate endpoint and private state with a unique test
   runtime identity. Do not attach two active runtimes using the same ID.
3. Issue pairing locally; verify pairing, restart persistence, runtime discovery,
   history, chat, steering, approvals and revocation through the actual app.
4. Perform the approved service/client cutover while retaining a rollback path.

The new configuration has `publicOrigin`, `port`, `stateDirectory`, and
`runtimeGrants`. Remove old `allowedEmail` and `mail` settings; they are rejected.
`ABOT_SOCKET_CONFIG` accepts `SOCKET_V2_CONFIG` as a path alias. No mail-token
variable is used. The existing runtime adapter needs configuration only, not
source changes. Setup generates new runtime credentials rather than rotating or
migrating an existing installation automatically.

After cutover, retain the private state directory through upgrades. Device
sessions persist there. Socket connections and transient subscriptions still
disappear on restart; durable request ownership is described below. Interrupted
requests must be reconciled against runtime state before retry.

## Agent notification schema upgrade

The published 0.3.0 release introduced schema v5. Schemas v1 through v4 upgrade transactionally when
the new code opens the private database. The migration preserves owner identity,
paired-device tokens, pending pairing, request ownership, notification IDs,
read state, push registrations, preview keys, encrypted queued previews and
delivery attempts. It adds device capability records and Runtime-scoped receipts
for durable Agent notifications. No new dependency or separate state file is
required, and existing devices do not need to pair again.

Stop the service and back up its private configuration, complete state directory
and matching deployed code before upgrading. Version 0.2.0 and earlier binaries
reject schema v5. To roll back, stop the service and restore both the pre-upgrade
state snapshot and its matching code; do not point an older binary at migrated
state or delete the database to make it start. Reconcile device revocations and
deliveries made since that snapshot before resuming service.

Agent workspace access requires `agents_v1` on the selected Runtime. Agent
notifications additionally require `agents_notifications_v1` and the relay's
explicit `registered.agentNotifications` acknowledgement, plus automatic
capability negotiation by a compatible client. Existing clients retain their
session-only inbox and notifications. Push delivery remains off unless configured
by the operator. See the [Agent notification protocol](PROTOCOL.md#durable-agent-notifications).

Installing the package does not restart an existing service. Retain its current
configuration instead of rerunning `setup`; use [`add-runtime`](SELF-HOSTING.md#add-a-second-or-third-computer)
only when enrolling an additional computer.

## Durable request ownership schema upgrade

Schema v4 adds a routing-ownership table to the existing private database.
Schemas v1, v2 and v3 upgrade transactionally, preserving owner identity, paired
devices, pending pairing, notification metadata, preview keys and delivery queues.
No new dependency or additional state file is required.

New durable requests record their runtime, session, request, owner and
initiating device identifiers, plus routing status and timestamps. A paired owner
device can also recover an unowned computer-created request: after a fresh
response from the authorized runtime verifies the exact session and request, the
Socket records that ownership with the adopting device. Existing ownership is
never reassigned to a different owner or session. There is no bulk import, and
historical events cannot establish ownership.

This table contains no conversation content, approval presentation, decision or
continuation. The runtime remains authoritative for pending approvals and decision
receipts. Recovery requires a compatible client and `request_approvals_v1` on the
selected runtime; legacy requests are not automatically converted during upgrade.

Ownership is persisted before forwarding a new request. Open or uncertain records
do not expire or get evicted; a full 512-record ledger rejects new admissions.
Only confirmed terminal records expire after 12 hours. Confirmed whole-session
deletion retires that session's records. Revoking the originating
device does not erase ownership: another paired device of the same owner can
still recover the request, but revoked credentials cannot connect or receive push.
An interrupted send is never automatically resent from this ledger.

Stop the service and preserve the private state directory and matching code before
upgrading. Older binaries reject schema v4. Rollback requires restoring the
matching pre-upgrade database snapshot and code while stopped; do not delete state
to make an old binary start. Reconcile device revocations and deliveries made
since that snapshot before resuming service. This source change alone does not
upgrade or restart a deployed service.


## Notification preview schema upgrade

Schema v3 adds a device-scoped preview-key table and nullable encrypted-preview
column on the existing outbox. Both schema v1 and v2 upgrade transactionally;
paired-device tokens, pending pairing, owner identity, notification metadata and
generic delivery queues are preserved. Preview remains off until that device
explicitly provisions a key after push registration. No runtime changes are needed.

Stop the service and back up the private state directory and matching deployed
code before upgrading. Older binaries reject schema v3. Rollback requires restoring
the matching pre-upgrade database snapshot together with old code while stopped;
do not point an old binary at the migrated state or delete the database to make it
start. Restoring a snapshot also restores its older device/revocation/delivery state,
so reconcile changes made since that snapshot before resuming service.

For gateway delivery, upgrade the publisher gateway before clients enable previews.
Keep previews off until compatible client support is installed. Old clients and
opted-out devices retain the original generic push behavior. This source change
alone does not deploy or enable preview delivery on an existing installation.


## Scoped phone pairing schema upgrade

Schema v6 added separate Runtime invitations,
explicit scoped-device markers and per-device Runtime grants, including grant
creation times. Schemas v1 through v5 upgrade in one transaction. Existing device
tokens, owner identity, operator pairing, request ownership, notification IDs,
registrations, previews and queues remain unchanged. Existing/operator devices
retain owner scope; only newly Runtime-paired devices start with restricted scope.
No dependency, operator configuration or deployment change is needed by the code.

Use matching Runtime and phone versions for the single combined QR. Older peers
lack the explicit `socket_pairing_v1` capability and must not trigger a silent
fallback to weaker pairing. Operator pairing remains available separately.
Adding a Runtime uses the current phone bearer to extend the same session; it does
not replace the credential or clear local drafts. If the first redemption response
is lost, the client must show the uncertain outcome and request a new QR.

Before a separately authorized deployment, stop the service and back up its private
state plus matching code. Older binaries reject schema v6. Rollback requires the
matching pre-upgrade database and code while stopped, with later revocations and
deliveries reconciled; do not delete or downgrade live state. This source change
alone does not start, migrate or restart an existing deployed service.
