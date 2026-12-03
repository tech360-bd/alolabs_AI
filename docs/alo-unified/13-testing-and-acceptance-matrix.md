# 13 — Test and acceptance matrix

**Status:** `PARTIAL / FAIL — focused checks pass, full suite/typecheck/build are blocked or failing; unified product acceptance not complete`. Current full evidence is recorded in `12-test-evidence.md`.

| Area | Evidence now | Acceptance not yet complete |
|---|---|---|
| Focused workspace, Studio, route-hardening and tenant tests | 7 files, 92 tests passed in the latest focused run; includes three workspace provisioning idempotency/key-option cases. | Prisma client/DB integration, full build/typecheck, staging review. |
| Migration safety | `npm run verify:migrations` passed: 24 forward, 21 rollback; checker allowlists four legacy unpaired forward migrations and one legacy rollback name; no destructive DDL in forward migration. | Schema-engine validation, apply/rollback against disposable supported databases. |
| Dependency gate | Production-only and full npm audits pass locally following lockfile updates. | Clean CI install and remote branch checks. |
| Route authorization | `npm run audit:routes` passes all 590 routes; 18 Studio routes are classified under `studioActor` after scanner recognition of their shared role+tenant guard. | Adversarial role/tenant behavior tests for every guarded operation; classification does not prove authorization semantics. |
| Gateway | Source-reviewed existing endpoints. | Protocol contract, tenant/scopes, provider fallback/usage, stream cancellation and failure tests. |
| Identity/workspaces | Source-reviewed workspace/key primitives. | Adversarial cross-tenant and concurrency/idempotency tests. |
| CRM/communications | Routes found. | Mock-provider contracts, consent/opt-out, webhook security and no-side-effect tests. |
| Agent/workflow | Existing runtime and workflow libraries found. | High-impact approvals, injection resistance, retry/idempotency and tenant policy. |
| CloudOS/media/developer | Limited repository evidence. | Module-specific discovery and gated-operation test harnesses. |

## Report vocabulary

`VERIFIED` requires passing acceptance tests for the specific capability and environment. `PARTIAL` means some evidence exists but criteria are incomplete. `BLOCKED` means a concrete access/environment/approval dependency prevents completion. `UNKNOWN` is for claims not evidenced. `DESIGNED` is not implemented. No production feature is claimed VERIFIED by these documents.

## Commands recorded

- `npm test -- --run src/__tests__/lib/platform-workspaces.test.ts src/__tests__/technology-studio __tests__/api/route-hardening.test.ts __tests__/api/agent-intelligence-tenant.test.ts` — pass, 7 files / 92 tests (workspace provisioning, Studio, route-hardening and tenant tests).
- Full `npm test` — failed: 230 files passed, 59 failed, 2 skipped; 2,581 tests passed, 23 failed, 299 skipped. Missing Prisma generated client and native SQLite binding are known environmental blockers; see `12-test-evidence.md`.
- `npm run lint` — pass. `npm run build` — failed before Next build because typecheck did not pass; see `12-test-evidence.md`.
- `npm run verify:migrations` — pass.
- `npm run audit:routes` — pass, all 590 routes classified; 18 `requireStudioActor` routes recognized through the verified shared guard.
- `npm audit --omit=dev --audit-level=moderate` and `npm audit --audit-level=moderate` — pass after dependency remediation.
- `npm run typecheck` — attempted, failed due missing generated Prisma client and additional TypeScript diagnostics; full build, Studio DB integration, and clean CI are not yet passed in this sandbox.