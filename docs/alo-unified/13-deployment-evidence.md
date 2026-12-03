# 13 — Deployment and CI evidence

**Status:** `NO DEPLOYMENT PERFORMED; branch CI not run`.
**Current branch:** `arena/2a5a2925-alolabs-ai`
**Commit state:** implementation changes are local to the active branch; no push or branch CI run.

## Current branch

`gh run list --branch arena/2a5a2925-alolabs-ai` returned no workflow runs during the audit. The local implementation has not been pushed, so GitHub Actions has not validated these changes. This is not a CI pass.

## Base/main workflow evidence

The following runs are for the base SHA `2f724b1cd697072366ea77c8588a233380212e0a`, not for new branch changes:

| Workflow | Run | Result and job evidence |
|---|---|---|
| CI | [46663528803](https://github.com/tech360-bd/alolabs_AI/actions/runs/46663528803) | Failure. `TypeScript, tests, lint, and build` job failed at `Production dependency advisory gate`; Prisma generation, schema checks, typecheck, test suite, ESLint and build steps were skipped. Separate `Login and MFA (isolated Chromium)` job succeeded. |
| Security Scan | [46663529608](https://github.com/tech360-bd/alolabs_AI/actions/runs/46663529608) | Failure. `Secret Scan` succeeded; `Dependency Audit` failed at `Audit dependencies`. |
| MySQL production datasource verification | [46663529427](https://github.com/tech360-bd/alolabs_AI/actions/runs/46663529427) | Success. `MySQL schema, client, and real read/write` job succeeded on the base SHA. This is remote base-branch evidence only, not validation of the Studio migration in this working tree. |
| CodeQL Static Analysis | [46663528714](https://github.com/tech360-bd/alolabs_AI/actions/runs/46663528714) | Success. `Analyze (javascript-typescript)` succeeded on the base SHA. |
| Production database-safe deployment | [46663528866](https://github.com/tech360-bd/alolabs_AI/actions/runs/46663528866) | Failure at `Production dependency advisory gate (blocks deployment)`. Quality/build checks after it were skipped; `Deploy configuration` and `Deploy production` jobs were skipped. No deployment occurred. |
| Backup freshness monitor | [46801636568](https://github.com/tech360-bd/alolabs_AI/actions/runs/46801636568) | Success on the base SHA. Freshness-monitor success is not a restore test. |
| Verified production database backup | [46995251799](https://github.com/tech360-bd/alolabs_AI/actions/runs/46995251799) | Failure at `Validate required production SSH secrets`; backup implementation and actual backup steps were skipped. No backup was performed by this run. |

## Deployment evidence

No local or remote deployment, staging preview, production migration, production DB write, infrastructure change, DNS change, release, or external service activation was performed. No deployment URL or release artifact exists for this worktree. Approval for implementation is not deployment authorization.

The implementation remains local. No push or PR was performed; no CI run was triggered.
