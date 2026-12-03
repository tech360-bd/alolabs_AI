# 07 — Automation and workflows

**Status:** `PARTIAL — workflow/event infrastructure exists; operational semantics require deeper audit`.

## Existing surfaces

`src/app/api/automation/`, `src/lib/workflow-engine/`, and `src/lib/event-bus/` are the extension points. Do not add a parallel scheduler or automation engine without evidence the existing system cannot satisfy a bounded requirement.

## Target guarantees

- Versioned workflow definitions with validated schemas and immutable execution snapshots.
- Tenant-scoped triggers, credentials and execution records.
- Explicit delivery semantics (at-least-once or exactly-once effect through idempotency), bounded retries/backoff, dead-letter visibility and cancellation.
- Per-step permission, timeout, budget and side-effect classification; approval gate for high-impact steps.
- Secret references rather than plaintext secret values; logs redact prompt, PII and credentials.
- Replay and dry-run are non-side-effecting by default; replay uses original tenant policy and cannot execute against production without separately granted permission.

## Acceptance work

Test duplicate/out-of-order events, crash between provider side effect and checkpoint, tenant mismatch, revoked credentials, cancellation, retry exhaustion, pause/resume and schema evolution. Ensure workflows cannot self-authorize or change policy via untrusted payload. No campaign, communication, purchase, or production workflow was run during this audit.