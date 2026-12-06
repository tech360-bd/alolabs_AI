# AUDIT_01 — Repository and Runtime Baseline

**Assessment date:** 2026-12-02 (UTC)
**Scope:** ALO Labs AgentOS repository checkout and this Technology Innovation Studio vertical slice.
**Evidence class:** local source inspection and commands run in the sandbox; not a production/runtime inspection.

## Executive conclusion

The repository already contains substantial shared platform infrastructure. This slice is designed as an additive tenant-scoped feature, not a second AgentOS, workforce, approval service, or audit store. The local checkout has a large Prisma schema (299 models after this slice), 590 API route files at the latest auth check, and existing auth, projects, agents, runs, approvals, artifacts, audit, sandbox, and dashboard integration points.

No live domain, production revision/database/data, running tenant workloads, agents, or credentials were inspected. All such runtime assertions are **NOT VERIFIED**. No migration was applied and no deployment was attempted.

## Repository evidence

- Existing auth: `src/lib/api-auth.ts`, `src/lib/server-session.ts`; company identity is derived by existing auth and membership context.
- Existing shared entities: `Project`, `Agent`, `AgentSession`, `AgentExecution`, `Approval`, artifact records, and audit events in `prisma/schema.prisma` and corresponding services.
- Existing dashboard integration: lazy panel registry in `src/lib/dashboard/navigation.ts`; server-gated Super Admin pages under `src/app/dashboard/super-admin/`.
- Existing sandbox-related code: `src/lib/coding-agents/harness-registry.ts`; the new Studio workspace code uses bounded server-owned verification, not arbitrary client shell commands.
- Current slice adds 11 studio-domain models and uses existing platform entities for generic projects, agents, approvals, artifact storage, and audit.

## Local verification evidence

- `node scripts/validate-route-auth.mjs`: passed, 590 route files; 931 non-public handlers checked; 22 public allowlist entries; 2 documented exceptions.
- `node scripts/check-migrations.mjs`: passed after adding the paired additive migration files; no destructive DDL in forward migrations.
- Focused Studio Vitest suite: passed, 4 files / 26 tests at the latest verification run (see AUDIT_06).
- Prisma client generation and full project TypeScript/build verification are **NOT VERIFIED**: installed generated client is absent and Prisma engine fetch failed over TLS; the full temporary TypeScript check therefore reports environment/schema-client-dependent diagnostics, while a narrower strict check passed for pure domain modules.
- Full Vitest suite was previously run but remains environmentally inconclusive because Prisma Client/native SQLite bindings were unavailable.

## Seven audit/design deliverables

1. `AUDIT_01_REPOSITORY_BASELINE.md` — source and runtime baseline
2. `AUDIT_02_SECURITY_AND_TENANCY.md` — threat boundaries and controls
3. `AUDIT_03_SHARED_PLATFORM_REUSE.md` — reuse/data ownership map
4. `AUDIT_04_DOMAIN_LIFECYCLE_AND_API.md` — lifecycle, API, UI, release design
5. `AUDIT_05_SCHEMA_MIGRATION_AND_ROLLBACK.md` — additive schema and migration plan
6. `AUDIT_06_VERIFICATION_AND_EVIDENCE.md` — verification matrix and limits
7. `AUDIT_07_READINESS_AND_REMEDIATION.md` — readiness decision and remaining gates

## Adjacent repository findings retained from the broader source review

These findings are not Studio regressions and were not remediated in this slice; they remain relevant to platform-wide readiness: SQLite backup SQL was observed without a `COMMIT`; legacy adapter backups omit row inserts; one-time scheduler timers cannot be cancelled/destroyed and cron validation accepts invalid fields; production CSP allows `script-src 'unsafe-inline'`; Redis rate limiting can silently fall back to process memory; coding-agent branch names require stricter Git-ref/option validation; Bun/npm dependency trees diverge; and setup/count documentation is stale. Revalidate each against current mainline before acting.

Positive controls noted in the source review include DB-backed sessions and tenant membership, SSRF protections, WhatsApp webhook HMAC verification, MFA, field encryption, and staged checksum-verified backup restore. These controls were not re-exercised as part of this Studio change.

## Scope boundary

This baseline is a checkout-level report. It is not a forensic statement about current production behavior or data. See `AUDIT_06_VERIFICATION_AND_EVIDENCE.md` for exact limitations and command outcomes.
