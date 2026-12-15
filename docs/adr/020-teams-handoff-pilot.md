# ADR 020: Separate Teams handoff metadata from desktop execution

- Status: Proposed, exercised as a local pilot
- Scope: ToolOnize Teams only

## Context

Developers need to resume a shared task under their own identity without inheriting another user's terminal, credentials or unpushed changes.
Project leads need actionable progress rather than employee surveillance.

## Decision

Pilot a separate, single-company process using loopback HTTP and SQLite. Explicit project membership authorizes access to records.
A manager can withdraw a pending handoff in that project. Only the assigned member can publish task context and offer a handoff.
The project operator can bind an HTTPS repository once. A sender's assertion that they pushed the commit does not
prove the recipient can open it. Only the named recipient can accept after attesting to access, or report a blocked
commit while leaving the handoff pending. The board displays vetted HTTPS link formats without dereferencing them;
test evidence is explicitly user-provided, and the server never executes Git or any tests. Each mutation includes an expected version and is recorded in the same SQLite transaction as the task change.
Initial ownership stays with the author until a handoff is offered; while pending, no party can update the context until accepted or withdrawn.
Human-entered work metadata is advisory and never interpreted as a command or filesystem path. The existing desktop process/IPC and storage model remain unchanged. The scoped persistence exception applies only to the
standalone loopback pilot using fictional data. Desktop `persist::Store` is not a server database: it cannot provide the shared
transaction, foreign-key constraints and version check required across multiple pilot browser sessions. SQLite owns the pilot
file; no application code edits it directly. The release gate for a real company installation must specify backup/restore,
integrity checks and retention before any real team data is accepted.

## Consequences

The pilot proves the shared board, access checks and handoff workflow independent of individual desktops. It does not replace Git transport,
manage employee sessions, or independently verify branch accessibility or test outcomes. No new third-party dependencies. The Python stdlib HTTP server is
for loopback testing only. A production company edition requires hardened runtime and company identity, revocable enrollment,
retention/backup controls, and desktop integration for explicitly shared metadata. Remote execution and monitoring were rejected for this phase.
