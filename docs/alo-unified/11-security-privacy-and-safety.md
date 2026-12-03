# 11 — Security, privacy and operational safety

**Status:** `PARTIAL — baseline controls and security workflows exist; this is not a comprehensive security certification`.

## Controls to preserve and verify

- Fail-closed authentication/authorization, tenant-scoped queries, least-privilege service and API-key scopes.
- Secrets external to source; hashing at rest for API keys; rotation/revocation and restricted access.
- Input validation, bounded payloads, output encoding, CSRF/session protections, webhook signature/replay checks, SSRF restrictions and safe URL handling.
- Redacted audit logs, request IDs, retention and access controls; avoid logging credentials, sensitive prompts or CRM/contact contents.
- Dependency, static-analysis, migration and route-authorization checks remain enabled. Never remove tests or lower thresholds to make CI green.
- Backups are verified and restore-tested under authorized non-production conditions; backup workflow gaps are not fixed by weakening secret requirements.

## High-impact actions

Require explicit permission, tenant context, approval and a durable audit event for production deployment, destructive or irreversible data changes, customer communication, purchases, privileged external access, domain/DNS changes, and critical infrastructure changes. Approval to implement is not approval to execute.

## Known findings and limits

A dependency advisory gate on the primary branch was reproduced locally. Compatible transitive updates for `engine.io`, `ws` and `cross-spawn` have been applied; local production-only and full npm audits now report zero vulnerabilities. This is dependency-audit evidence only, not a complete security review. `npm run audit:routes` now passes all 590 routes after explicitly classifying `requireStudioActor` (a shared guard requiring super-admin role and session-derived tenant context). Classification is not a replacement for per-operation authorization tests. `npm run typecheck` was attempted and failed with missing generated Prisma client types plus additional TypeScript diagnostics; full build, generated Prisma client, DB integration and production configuration remain unverified.