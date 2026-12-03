# 04 — Unified identity, tenancy and authorization

**Status:** `PARTIAL — existing principal/workspace/key primitives found; end-to-end cross-product consistency not verified`.

## Existing evidence

`src/lib/platform/principal.ts`, `src/lib/platform/http.ts`, `src/lib/platform/workspaces.ts`, and `/api/v1/platform/` provide session/API-key principals, scopes, workspace/project operations, and tenant-aware route helpers. OpenAI-compatible routes resolve company/workspace identity from the authenticated principal and require `ai:chat`. Registration provisions a workspace/project/key on a best-effort basis. Workspace provisioning and key lifecycle require additional transaction/concurrency and regression coverage.

## Target policy

- Canonical human identity: user ID; canonical tenant: company/organization ID; project/workspace are subordinate resources. Preserve legacy IDs and claims through explicit mappings.
- Session authentication is for interactive user actions. API keys are machine credentials with explicit scopes, tenant/project association, expiry, revocation, rate limit and hashed-at-rest secrets.
- A missing tenant is a deny for tenant-owned operations. Never permit an unscoped fallback that crosses organizations.
- Organization membership and role are read from trusted server-side records. Role alone does not bypass tenant scoping. Super-admin actions require explicit server-side policy checks and audit entries.
- Service identities are distinct from human users and narrowly scoped. No ambient admin token, unrestricted shell, or universal agent credential.

## Acceptance criteria (not yet VERIFIED)

1. Same-user requests cannot read or mutate another tenant's workspace, API key, usage, CRM, conversation, or workflow.
2. Session and key scopes are independently enforced; revoked, expired, wrong-project, and insufficient-scope keys fail closed.
3. Tenant changes and role changes take effect at the intended cache boundary and are auditable.
4. Concurrent registration/ensure requests yield one intended workspace/project/default-key outcome, with no silent repeated key minting.
5. Admin routes reject non-admins and unauthorized tenants even when identifiers are guessed.

## Next audit

Map all route guards, company membership semantics, API-key scope enumeration, session audience and service-token usage; add adversarial tests before claiming unified SSO or cross-product RBAC.