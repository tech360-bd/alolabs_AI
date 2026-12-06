# 15 — Remaining blockers and next actions

**Status:** `OPEN — implementation and verification are not complete`.
**Branch:** `arena/2a5a2925-alolabs-ai` (active).

## Infrastructure access blocker

1. **`alo-server-lap` is not reachable from this sandbox.** The configured SSH alias failed name resolution before any remote command. Live resources, services/owners, GPU, Ollama, workload, and data state are unknown. Next step is to restore an approved reachable route/alias; then repeat only read-only checks. Do not assume historical resource values or claim a server audit.
2. The coding sandbox is not a staging/production environment. No live staging or production integration, MySQL service, provider, or Ollama inference was verified.

## Build and data verification blockers

3. **Studio DB migration:** additive MySQL forward and rollback files are present but unapplied. Static migration/schema checks pass; no actual MySQL migration-forward/rollback acceptance has run. Apply only to an approved disposable database after explicitly verifying its identity and rollback behavior; never use production without separate approval.
4. **Build warning:** the successful local build reports dynamic filesystem access in `src/app/api/ecosystem/[slug]/route.ts`, which expands standalone file tracing. Assess and fix only with regression evidence; the warning is not a build failure.
5. **Studio release path:** no isolated code runner or real isolated staging test is established. No arbitrary project build/tests were executed. Approval records do not mean deployment approval.
6. Local SQLite build/test evidence is not MySQL production behavior. The production DB guard rejected the absent database URL during static collection; this is expected and no production database was contacted.
7. Real Redis cross-replica and real MySQL integration assertions are environment-gated and skipped when service URLs are absent. Their behavior remains unverified here.

## Research and source audit blockers

8. **40 competitor targets:** `02-competitive-research.md` has a status register, but company-by-company product, API, pricing, legal/security and current availability review is incomplete. Five original target names are missing from continuation context; no substitutions were guessed.
9. **Repository audits:** 13 repositories have partial metadata/README/tree/license/manifest inspection. Pinned-commit source/security/dependency/API/database review, code execution and adoption decisions are incomplete. Continue only where relevant/access is available.
10. **Sibling repositories:** `ALO_WEB_CRM_TECH` remains unavailable/unconfirmed; `ALAMINN` and `ALO-LEARNING-JOURNEY-PRODUCTION` have not received full source/contract audit. Continue to use existing primary-repository systems until ownership/contracts are verified.

## Product and operations blockers

11. **Studio authorization scope:** local direct backend API tests confirm tenant isolation and the current actual guard policy (Super Admin role plus authenticated company context). Company membership roles do not grant Studio access; no Owner/Admin/Manager/Developer/Member/Viewer behavior should be assumed. Workspace API-key and usage endpoints were tested; no dedicated Studio billing route/permission behavior was established. Full MySQL/staging acceptance remains open.
12. **Autonomous AgentOS:** durable distributed task DAGs, independently operated worker/model lifecycles, measured global resource admission/recovery, isolated code/browser execution, real-state visualization, and end-to-end local-model operation remain unproven or incomplete. Route/UI presence is not execution evidence.
13. **Gateway and identity:** all four supported gateway protocols now have local mock-provider cancellation evidence, including upstream stream closure and tenant-isolated slot release. Provider quota/availability, tenant usage/billing under a live database, workspace ensure concurrency and live database behavior still need appropriate database-backed acceptance. Do not silently fall back to paid providers.
14. **Existing CRM/workflow integration:** the existing connector registry and durable CRM follow-up workflow were inspected and remain the extension points. Keep tenant-scoped credentials, approvals/audit, durable `AgentOSRun`/queue semantics, idempotency and the no-send guarantee; do not create a parallel CRM/AgentOS/workflow subsystem. Continue further relevant regressions and implementation against those existing paths.
15. **Agent/workflow/CRM side effects:** continue verifying execution-time permissions, approvals, retries/idempotency, tenant scoping and audit records. No duplicate subsystem should be introduced.
16. **Provider activation/communications:** credentials, terms, data location, region, budgets and consent are unknown. No calls, messages, campaigns or paid provider calls are authorized by this task.
17. **Production operations:** backup restore, SLO/cost budgets, ownership, observability, data residency, recovery, rollback and disaster recovery evidence are incomplete.

## Completed local evidence (not release proof)

- Full local test suite: **292 files passed / 1 skipped; 3,182 tests passed / 15 skipped** after local SQLite native-binding setup.
- Focused local protocol cancellation, Studio security, control-plane concurrency and existing CRM workflow cancellation: **8 files / 73 tests passed**. Full repository typecheck, full lint, production build, static MySQL/migration checks and final diff check are recorded in `12-test-evidence.md`.
- Temporary SQLite is used by database-backed tests. No production DB URL was used, no unknown DB reset/truncate was attempted and no migration was applied.
- No production/server mutation, migration apply, deployment, staging test, model download, provider activation, customer communication, purchase, or DNS/network change occurred.

## Release-readiness follow-up — 2026-12-02

18. **Disposable MySQL and Redis:** neither service was available locally (no Docker/Podman/MySQL/Redis tools or discovered service URLs); the real MySQL CI service workflow has not been run on this branch. Static schema/migration checks do not establish live behavior or applied migrations. Run against dedicated disposable endpoints only.
19. **Staging target:** repository inspection identified production deploy configuration, but no staging-specific deployment workflow, target, or effective staging configuration. Obtain an owner-approved staging endpoint and verify secret-free variable-name inventory, isolated DB/cache, workers, domain/TLS, health/logging, backup/restore and rollback before claiming staging readiness.
20. **Dynamic filesystem trace:** the ecosystem evidence route calls `existsSync(join(process.cwd(), item.path))`; existing NFT metadata lists 2,590 files. This is a likely source of build trace expansion, but runtime has not been validated under MySQL. Do not suppress/exclude until safe runtime coverage and artifact inventory establish that evidence paths remain correct.
21. **Standalone isolated run:** temporary SQLite launch was rejected by the production DB guard as intended. No valid MySQL-based staging-like runtime could be run. See `16-release-readiness.md` for evidence levels and the release-gate checklist.
22. **CI execution record:** MySQL migration-baseline and Redis service jobs have been authored locally, but no branch workflow run exists because changes are uncommitted and push is prohibited. Exact run URL/SHA/server versions/test totals are therefore unavailable. Do not report CI integration as executed until a run is authorized and recorded.
23. **Redis-backed tenant semaphore:** current `acquireTenantSlot()` is a process-local Map. New Redis CI coverage exercises real shared rate-limit state across independent processes and local cancellation/release tests, but does not make the tenant concurrency guard distributed. Multi-worker tenant concurrency is an unresolved product/runtime blocker, not verified by the Redis job.
24. **Prisma local validation:** schema validation for the new pinned baseline was blocked because the Prisma engine download host is outside sandbox egress. The workflow has a runner-side validation step but it is not yet executed.

Do not mark unverified capabilities `VERIFIED COMPLETE`. Continue safe, testable implementation on the active branch; preserve approval gates for production and sensitive operations.
