# 16 — Release-readiness evidence and staging preparation

**Assessment date:** 2026-12-02 UTC
**Branch:** `arena/2a5a2925-alolabs-ai` (active; uncommitted work preserved)
**Decision:** **NOT RELEASE READY — staging and disposable infrastructure evidence are outstanding.** No deployment, migration application, production access, or production-impacting action was performed.

This document deliberately separates evidence by environment. A local test, static schema inspection, a CI workflow definition, and a production run are not interchangeable evidence.

## Evidence by environment

| Environment | Status | Evidence and limits |
|---|---|---|
| Local workspace | **PARTIAL PASS** | Re-ran Studio API security integration: `PRISMA_SQLITE_ADAPTER=1 npm test -- --run src/__tests__/technology-studio/security.integration.test.ts src/__tests__/technology-studio/api.test.ts --reporter=dot`; Vitest discovered one matching file and passed **5/5 tests**. Static gates passed: `npm run verify:mysql` (299/299 schema model parity), `npm run verify:migrations` (24 forward / 21 paired rollback; static only), `node scripts/validate-workflows.mjs` (13 workflows), and `git diff --check`. Existing prior full-suite/build/typecheck/lint results are in `12-test-evidence.md`; they were not rerun here. |
| Disposable MySQL | **NOT VERIFIED** | No MySQL client/server, Docker, or Podman executable was available in this workspace; no dedicated disposable DB endpoint was discovered. `.github/workflows/mysql.yml` defines a disposable MySQL 8 service and real MySQL checks, but that workflow was not run for this branch. Static parity/migration checks do not prove a live connection, applied migration, rollback, restore, or data behavior. |
| Disposable Redis | **NOT VERIFIED — BLOCKED** | No Redis server/client or Docker/Podman executable and no `REDIS_URL`/matching DB/cache endpoint variable was available. Redis integration assertions that require a service remain skipped/unverified. Do not describe local mocks or skipped tests as live Redis evidence. |
| Staging | **NOT VERIFIED — NO STAGING TARGET IDENTIFIED** | Repository inspection found a production-gated workflow (`.github/workflows/deploy.yml`) and production Compose/config examples, but no staging-specific workflow, environment contract, endpoint, or deployment target. No staging URL or credentials were sought or used. A standalone runtime launch was attempted only with a temporary SQLite datasource; the mandatory production datasource guard rejected SQLite before serving, as designed. No valid MySQL staging-like runtime was available. |
| Production | **NOT VERIFIED / NOT TOUCHED** | No production endpoint, database, secret value, host, migration, DNS, service, backup, or deployment was accessed or changed. `.github/workflows/deploy.yml` has a protected production environment and explicit `workflow_dispatch`/main/confirmation conditions. Workflow configuration is not evidence that production requirements or current health have been satisfied. Separate approval is required before any production-impacting action. |
| Unverified | **OPEN** | Live MySQL and Redis behavior, Studio MySQL migration forward/rollback, staging acceptance, production readiness, runtime route check, migration backup/restore, real health, logs, external providers, and the exact staging configuration remain open. |

## Studio authorization assessment

- The checked Studio API guard requires a Super Admin platform role and an authenticated session company context. Its local direct API security integration passed 5 tests in this rerun; prior local Studio suite evidence and coverage details remain in `12-test-evidence.md`.
- Shared mechanisms were inspected before considering new roles. `src/lib/api-auth.ts` has authentication/company-membership and company-role helpers. Prisma contains `CompanyUser`, `CompanyRole`, `CompanyPermission`, and global `Role`/`Permission`/`RolePermission` models. The actual `CompanyRole.permissions` field is a JSON string; no shared permission-evaluation service or Studio policy consumer was found. Global role/permission tables have limited legacy API/UI call sites, are not tenant-scoped, and do not establish a canonical Studio role policy.
- Therefore, **no new Studio RBAC roles or parallel authorization subsystem were added**. No Owner/Admin/Manager/Developer/Member/Viewer permissions are claimed. The currently implemented Super Admin boundary is preserved; any future tenant-facing access change requires an approved policy and reusable shared evaluator, plus direct API tests for membership, tenant isolation, revoked sessions, privilege escalation, and audit behavior. No DELETE route was added.
- MySQL acceptance and staging validation of Studio remain outstanding. The paired Studio SQL files have not been applied to any database.

## Dynamic filesystem tracing warning

- Source review found the dynamic route `src/app/api/ecosystem/[slug]/route.ts` resolves registry evidence paths with `existsSync(join(process.cwd(), item.path))` and detects whether the source tree is readable. That intentionally makes evidence checks relative to the runtime working tree, but the dynamic `process.cwd()` filesystem access is the likely reason the successful build warns that tracing expands the project.
- Inspection of the existing `.next/server/app/api/ecosystem/[slug]/route.js.nft.json` showed **2,590 traced files**, primarily paths rooted at the project directory; this is build-artifact evidence, not a runtime request test. The standalone package contains source/docs paths that make the feature potentially meaningful, but runtime correctness under the actual MySQL production policy was not established.
- No warning suppression or tracing exclusion was added: it could remove files the evidence verifier promises to inspect. A runtime test against an isolated MySQL fixture and a deliberate artifact-size/path inventory are prerequisites to a safe optimization.
- An isolated launch using the standalone artifact with a temporary SQLite URL and `PRISMA_SQLITE_ADAPTER=1` was correctly refused by the production datasource guard (`SQLite is not permitted in production`). This is expected safety behavior, not an application failure; no valid staging-like runtime was available to test the endpoint. No DB or external service was contacted.

## Staging contract inventory — names only, no values

Inspected sources: `deploy/env.production.example`, `.env.example`, `docker-compose.yml`, `docker-compose.prod.yml`, `.github/workflows/deploy.yml`, `.github/workflows/mysql.yml`, Dockerfile, health route, and deployment/rollback scripts. This is a candidate inventory for an operator to validate against a real staging platform; it is not proof that these are configured there.

- **Application/runtime and origin:** `NODE_ENV`, `PORT`, `APP_PORT`, `HOSTNAME`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_BASE_URL`, `ALLOWED_ORIGINS`, `SITE_NAME`, `SITE_URL`, `TRUST_PROXY`, `INTERNAL_APP_URL`.
- **Authentication/crypto:** `APP_SECRET`, `JWT_SECRET`, `SESSION_SECRET`, `ENCRYPTION_KEY` (optionally `ENCRYPTION_KEYS`, `ENCRYPTION_KEY_ACTIVE`, `ENCRYPTION_KEY_PREVIOUS`), `CSRF_SECRET`, and where enabled `STORAGE_SIGNING_SECRET`.
- **Dedicated database:** `DATABASE_URL` must name an isolated disposable/staging MySQL or MariaDB database, never production; check restricted DB account, charset/collation, pool sizing, migration ownership, backup and tested restore before applying migrations.
- **Redis and workers:** `REDIS_URL` (or `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, `REDIS_DB`), `REDIS_PREFIX`; verify isolation/prefixing, persistence/eviction policy, worker service, queue health, shutdown and retry behavior. Compose sets app/worker relationships, but no target staging deployment was verified.
- **Storage and auxiliary services, only if enabled:** `STORAGE_PROVIDER`, `STORAGE_PATH`, `STORAGE_LOCAL_PATH`, MinIO/S3 keys (`MINIO_URL`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY`, `MINIO_BUCKET`, `MINIO_REGION`, `MINIO_SSL`; corresponding `S3_*`), `QDRANT_URL`, `QDRANT_API_KEY`, `OLLAMA_URL`/`OLLAMA_BASE_URL`.
- **Providers/integrations, only after explicit approval:** provider API keys and endpoints; SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`); OAuth/webhook credentials. Do not copy production secrets to staging; use scoped staging-only accounts and test destinations.
- **Deployment bridge:** production workflow currently names `PRODUCTION_HOST_FINGERPRINT`, `PRODUCTION_HOST`, `PRODUCTION_USER`, `PRODUCTION_SSH_KEY`, `PRODUCTION_PORT`, and `PRODUCTION_APP_DIR`; these are production-only workflow inputs and must not be repurposed as staging configuration.

### Staging verification required before sign-off

1. Identify an owner-approved staging endpoint, account and data classification; confirm it is isolated from production and can be discarded/reset safely.
2. Record effective variable **names and presence only** in the secret manager (never values in this repo); validate domain/DNS ownership, TLS certificate, reverse-proxy trusted headers, CORS/trusted origins, public and internal callback origins.
3. Provision dedicated MySQL and Redis instances/databases/credentials, verify actual endpoints privately, then run schema/client checks, migration forward, application smoke, migration rollback where safe, and test-only backup/restore. Confirm no production URL is present before running.
4. Verify app, queue/worker and dependent-service startup/health; `/api/health/ready` must return ready only after a real DB round-trip. Exercise Redis-backed cross-replica behavior, logs/redaction, queue retries, storage ACLs, and provider calls only with approved non-billable/test fixtures.
5. Review deploy artifact, file tracing size, logs/metrics/alerts, TLS, backup freshness and restore evidence; record deployment SHA and migration state. Define rollback owner, tested artifact/DB compatibility and stop conditions.
6. Obtain explicit approval before any production deployment or production migration. Staging sign-off alone is not production authorization.

## Release gates still required

1. Run the branch's real MySQL and Redis integration gates using dedicated disposable services, including Studio forward/rollback behavior.
2. Explain/measure the tracing warning in a staging-like MySQL runtime and only then decide whether a code change is safe.
3. Obtain actual staging configuration and perform approved isolated staging verification; document observed results and exact SHA.
4. Re-run required full local release gates after any change; keep remote CI evidence distinct from local results.
5. Production remains separately gated and requires explicit approval; no automatic deploy is authorized by this assessment.

## Isolated CI integration changes — authored, not executed

- `.github/workflows/mysql.yml` already used an ephemeral `mysql:8.0` GitHub Actions service. It previously used `prisma db push` on the current complete schema, which did **not** exercise the Studio migration. It now pins a pre-Studio MySQL push-schema baseline captured from branch-point commit `2f724b1cd697072366ea77c8588a233380212e0a` (288 models; SHA-256 `092af40d46129234c09a017c52a2fa168ade1afeffd3d619d891848b6077164a`), then applies the 2026-12-02 Studio forward SQL, runs real Prisma/MySQL tenant/constraint/transaction probes, applies rollback and checks all 11 Studio tables are gone, reapplies forward SQL, and finally syncs the current complete schema. The script refuses any non-GitHub Actions, non-loopback or non-`alolabs_test` target and uses only the CI test account. This tests the Studio migration from the documented pre-Studio schema baseline; it does **not** claim to replay every historic migration from an empty database/genesis baseline.
- Added `scripts/test-studio-mysql-migration.sh` and `scripts/test-studio-mysql-migration.ts` for forward/rollback/reapply and real MySQL FKs, unique/index constraints, tenant-scoped Prisma reads, and transaction rollback. Workflow output records run URL, commit SHA and actual server version when it executes.
- Added `.github/workflows/redis.yml` with an ephemeral `redis:7.4-alpine` service, health check, real Redis tests across independent Bun processes for atomic shared counters and key isolation, connection failure/recovery probes, and provider stream cancellation/failure/timeout test coverage. It records workflow URL, SHA, Redis image/runtime version and exact test totals.
- **Known implementation gap remains:** `acquireTenantSlot()` in `src/lib/ai-router/command-router.ts` is explicitly process-local, not Redis-backed. CI can verify local acquisition/limit/double-release/cancellation alongside real Redis rate-limit state, but the task's requirement for a tenant concurrency semaphore shared across application processes is **not satisfied** by this code/workflow. No Redis semaphore was invented as part of a test-only request. This must be treated as a release blocker unless the user explicitly authorizes implementing that product/runtime behavior.
- The workflow files and test additions are uncommitted on the active branch. `gh workflow list` confirmed the existing MySQL workflow is active; `gh run list --branch arena/2a5a2925-alolabs-ai` returned no branch runs. The checkout has not been pushed, and push is prohibited by the current instruction. Therefore **there is no workflow run ID, execution SHA, actual MySQL server version, actual Redis version, or live CI test result to record yet**. Previous remote runs are for the base commit and are not evidence for these changes.

## Studio authorization acceptance status

`docs/technology-innovation-studio/AUTHORIZATION_ACCEPTANCE.md` records the actual Super Admin + authenticated company-context contract and acceptance matrix. Added a direct backend route case covering unauthenticated (401), internal non-Super-Admin (403), Super Admin without company context (403), and valid Super Admin with selected company (200). Existing integration cases retain direct cross-company access, membership removal, session revocation, current-role downgrade and artifact isolation checks. Local results and the failed first expectation correction are listed in the current test evidence; no tenant role matrix was added.
