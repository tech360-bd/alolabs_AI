# AUDIT_06 — Verification Results and Evidence Limits

**Assessment date:** 2026-12-02 UTC. Results describe this checkout only.

## Verification matrix

| Check | Result | Qualification |
|---|---|---|
| Focused Vitest (`npx vitest run src/__tests__/technology-studio --reporter=dot`) | PASS — 4 files, 26 tests (after final fixes) | Pure validation/lifecycle/output-redaction tests plus a mocked API-guard test; no database/API integration covered |
| `node scripts/validate-route-auth.mjs` | PASS — 590 route files, 931 non-public handlers, 22 allowlist entries, 2 exceptions | Confirms source-level auth-helper presence, not correct runtime auth configuration |
| `node scripts/check-migrations.mjs` | PASS — 24 forward, 21 rollback; checker allowlists four legacy unpaired forward migrations and one legacy rollback name; no destructive forward DDL | Structural convention check only; does not execute SQL against MySQL |
| MySQL schema regeneration (`npx tsx scripts/generate-mysql-schema.ts`) | Completed | Both variants contain 11 Studio model declarations; Prisma engine/client generation remains separate |
| Studio schema/forward-SQL column-name parity script | PASS — 11 model tables matched | Compares field/column names only, not SQL types, defaults, indexes, or engine behavior |
| Prisma client generation / schema validation | NOT VERIFIED | Engine fetch from `binaries.prisma.sh` failed TLS; generated client unavailable |
| Focused strict `tsc` on pure domain/evidence/validation/SSRF modules | PASS | Temporary project-local config; excludes DB-bound services, routes, and UI |
| TypeScript syntax/transpile on 32 Studio TS/TSX files | PASS — 0 transpile diagnostics | Syntax only; not a substitute for full semantic typechecking |
| Targeted ESLint across Studio modules, routes, UI, tests, navigation, and auth checker | PASS | `npx eslint src/lib/technology-studio src/app/api/super-admin/technology-studio src/app/dashboard/super-admin/technology-studio src/components/technology-studio src/__tests__/technology-studio src/lib/dashboard/navigation.ts scripts/validate-route-auth.mjs` |
| Full focused TypeScript project check | INCONCLUSIVE / NOT VERIFIED | Could not typecheck cleanly without generated Prisma client; external declaration and existing-project diagnostics surfaced. Do not treat output as source pass/fail |
| Full Vitest suite | INCONCLUSIVE | Earlier full run was blocked by unavailable generated Prisma client/native SQLite binding from `npm ci --ignore-scripts` setup |
| Next build / runtime API execution | NOT RUN / NOT VERIFIED | No reliable generated client; no production/staging configuration or runtime test |
| MySQL migration execution, rollback, data preservation | NOT RUN / NOT VERIFIED | No database was touched |
| Production domain, revision, DB/data, tenants, live agents, credentials | NOT VERIFIED | No production access or inspection occurred |

## Focused test coverage

Tests cover project modes, SSRF-sensitive URL syntax, branch names, assignments, messages, tasks, workspace/run/candidate/review inputs, lifecycle phase progression, evidence-derived gates, exact-commit readiness, stable plan hashing, approval binding mutations, guard role/tenant behavior, and common credential-output redaction. The Studio's runtime check runner is limited to Git metadata and a non-executing Node syntax check; it is not an OS/network-isolated code execution service. Temporary-directory owner/mode and symlink checks reduce path risk but do not replace a container/VM boundary.

## Failure and remediation notes

- A focused unit test initially exposed acceptance of a leading slash in Git branch validation; validation was tightened and the suite then passed.
- `npx prisma generate` failed on external engine download over TLS; retry did not resolve it.
- `npm ci` without `--ignore-scripts` failed while downloading Node headers for `better-sqlite3`; dependency install with scripts disabled allowed pure tests but not native DB tests.
- A temporary TypeScript config under `/tmp` first failed Node type discovery. After type-root repair, diagnostics were dominated by absent Prisma client and upstream dependency types; they are explicitly not counted as Studio type-check evidence.

## Required follow-up before calling implementation verified

Run `npm ci` with native build prerequisites in CI; validate/generate Prisma client; run schema parity and type checks; add mocked route authorization + tenant-isolation tests and DB-backed approval/migration tests; run full suite and Next build. Do not misrepresent skipped or environmentally blocked checks as successful.
