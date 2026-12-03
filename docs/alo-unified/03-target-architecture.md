# 03 — Target unified architecture

**Status:** `DESIGNED — target direction recorded; implementation and cross-product acceptance incomplete`.

## Architecture principle

One shared ALO identity and tenant boundary, consumed by independently deployable products and existing APIs. Keep each product's business records and API contracts in its current repository/system. The central platform supplies shared identity/session, organization membership, authorization, audit, AI gateway, metering, event/workflow capabilities, and integration policy; it does not become a reason to copy every product into one monolith.

## Logical layers

1. **Identity and policy:** existing user/session/company/workspace principals; membership and role resolution; API-key scope evaluation; tenant-aware authorization and auditable administrative actions.
2. **Platform APIs:** versioned APIs with stable request/response contracts and request IDs. Products use server-side clients and explicit service identities, never browser-held privileged credentials.
3. **Shared AI plane:** model/provider registry, capability-aware routing/fallback, secrets managed outside source, policy and budget checks, usage records and attribution, redacted diagnostics.
4. **Agent and automation plane:** existing agent runtime and workflow engine. Tool calls have a registry, least privilege, tenant scope, idempotency, execution budget, approval rules and immutable evidence.
5. **Product adapters:** CRM, communication, learning/workspace, developer/media, and CloudOS adapters. Each adapter owns contract translation and retries; no unverified provider is represented as connected.
6. **Operations:** CI, audit, observability, backups, migrations and release controls. Preview/staging evidence is distinct from production verification.

## Data flow invariants

- Resolve tenant identity from an authenticated principal, not caller-supplied tenant IDs alone.
- Authorize the resource and requested operation before side effects; scope every database query and event to the proven tenant.
- Carry request/correlation ID, actor, tenant, policy decision, and idempotency reference through internal calls.
- Record usage only after the defined execution outcome; avoid duplicate billing on retries. Reconcile provider usage separately from estimates.
- Do not log secrets, full prompts, private records or phone/email content by default.

## Decisions deferred

No evidence yet supports consolidating sibling applications, replacing current auth/session contracts, selecting a single workflow engine, committing to a cloud vendor, or exposing new cross-product APIs. Those decisions require source, deployment, data-residency, reliability, cost and contract audits. Maintain compatibility adapters and staged migration plans rather than destructive cutovers.