# AUDIT_04 — Domain Lifecycle, API, and UI Design

## Shared lifecycle

Reference-Based Engineering and Original Innovation use one phase sequence:

`intake → reference_analysis → discovery → architecture → planning → implementation → verification → staging → release_candidate → approval → approved_pending_deployment → released`

An approval ends at `approved_pending_deployment`. The `released` phase is reachable only after a future deployment operation, which this slice does not implement.

Reference mode currently records reference metadata/operator notes only; it does not fetch or automatically analyze a source. It does not skip build, test, security, quality, license, staging, or approval gates. Evidence states are `passed`, `failed`, `blocked`, or `not_verified`. Missing evidence is never inferred to have passed.

## API surface

All routes are Super Admin-only and tenant-scoped through the shared guard:

- project collection/detail: GET/POST, GET/PATCH
- existing-agent eligibility and project assignment/removal
- conversations/messages and task create/update/list
- workspace provision/list and bounded allowlisted verification runs
- release candidates, gates, staging evidence, approval request/review
- project event timeline and reference-analysis record

Every route remains behind per-request auth. The repository route-auth checker was updated to recognize the shared studio guard explicitly; the new endpoints were not added to the public edge allowlist.

## Release and approval invariants

1. Candidate must reference a tenant-owned artifact with verified checksum and a concrete commit SHA.
2. Every required gate and healthy staging status must be backed by an existing project-linked artifact whose checksum is revalidated when readiness is checked. Passing a gate remains an explicit operator attestation; artifact semantics are not automatically interpreted.
3. Every required gate must be passed for the exact candidate commit; staging must be healthy.
4. Approval binds tenant/project/candidate, commit, artifact id/checksum, target, and deterministic plan hash.
5. Any material mutation invalidates the approval; review rechecks binding, checksum, staging, and evidence.
6. Approval review reports `deploymentExecuted: false`; production deploy is outside this slice.

## UI integration

The panel is registered lazily in the existing dashboard navigation and there is a server-gated page at `/dashboard/super-admin/technology-studio`. The page requires an authenticated server session and a Super Admin role. APIs independently repeat the role/tenant check; UI hiding is not considered authorization.

## Known design limitation

This slice configures existing agents and captures explicit manual/workflow evidence, but does not dispatch real AgentOS tasks. A future dispatch integration must use the existing execution engine/queue, link completed executions, and only then update assignment operational status.
