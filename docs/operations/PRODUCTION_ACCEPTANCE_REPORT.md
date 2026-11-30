# Production Acceptance Report

**Repository:** `tech360-bd/alolabs_AI`
**Branch:** `arena/f2f5833e-alolabs-ai` (head `c01c2cc`, base `7a15a5f`)
**Date:** 2026-11-30
**Verdict:** **NOT ACCEPTED for production.** Three blockers, all external to the code,
enumerated in §5 with the exact owner action for each.

This report exists to make the distinction explicit: substantial work is complete and
verified, and the platform is nonetheless **not** accepted for production, because three
claims required for acceptance could not be tested from this environment. Reporting the
work as done while silently omitting the last three items is the failure mode this
document is written to prevent.

---

## 1. Scoring method

Every row is one of four values and nothing else:

- **PASS** — verified here, with a command or test that can be re-run.
- **PARTIAL** — partly verified; the unverified part is named.
- **BLOCKED** — cannot be verified in this environment; owner action identified.
- **NOT STARTED** — no work done.

No row is PASS on the strength of documentation, a UI element, or an intent.

---

## 2. Verification results

### 2.1 Test suite

```
Test Files   3 failed | 281 passed | 1 skipped (285)
     Tests   9 failed | 3119 passed | 15 skipped (3143)
```

| Metric | Value |
|---|---|
| Tests passing | **3119** |
| Tests failing | **9** |
| Tests skipped | **15** |
| Files passing | 281 of 285 |

**The 9 failures are one environmental cause, and I proved it rather than asserting it.**
Reverting my source changes and running the same files against the pristine base commit
`7a15a5f` produces the **identical** 3 files / 9 tests:

- `__tests__/integration/agent-health-integrity.test.ts` (1)
- `__tests__/integration/backup-restore.test.ts` (7)
- `__tests__/integration/sqlite-foreign-keys.test.ts` (1)

Cause:

```
Error: Could not locate the bindings file. Tried:
 → node_modules/better-sqlite3/build/Release/better_sqlite3.node
```

The native addon has no prebuilt for this platform and cannot be compiled without
network access. These are **pre-existing, environmental, and not attributable to this
work**. They are not silently skipped or excluded from the count.

Baseline was **3019 passing**; this branch adds **100 net passing tests** (3019 → 3119).

### 2.2 Static gates

| Gate | Command | Result | Status |
|---|---|---|---|
| Typecheck (app) | `node scripts/typecheck/run.mjs` | EXIT 0 | **PASS** |
| Typecheck (tests) | `node scripts/typecheck/run.mjs --tests` | EXIT 0 | **PASS** |
| Lint (touched files) | `npx eslint <files>` | EXIT 0 | **PASS** |
| Route auth coverage | `node scripts/validate-route-auth.mjs` | 572 files / 903 handlers | **PASS** |
| Migration pairing | `node scripts/check-migrations.mjs` | 23 fwd / 20 rollback, paired | **PASS** |
| Compose consistency | `node scripts/validate-compose.mjs` | port 3011 consistent | **PASS** |
| Workflow security | `node scripts/validate-workflow-security.mjs` | 48 actions pinned | **PASS** |
| README drift | `node scripts/check-readme-counts.mjs` | 288 models / 572 routes | **PASS** |
| Lockfile agreement | `node scripts/check-lockfiles.mjs` | 91 deps in both | **PASS** |

### 2.3 Security boundaries — verified end to end

Each boundary is tested through its **public entry point**, not a test-only helper. A
helper-only test proves the helper works and says nothing about the boundary.

| Boundary | Tests | Notable assertion |
|---|---|---|
| SSRF (encoded forms) | 43 | decimal / hex / octal / mapped-IPv6 all refused via `checkSsrf()` |
| SSRF (redirect hops) | (above) | every hop revalidated, not just the first |
| SSRF (rebind) | (above) | connection pinned to the validated address |
| Client IP | 16 | N forged `X-Forwarded-For` headers collapse to one bucket |
| Quota atomicity | 14 | exactly `limit` of a 50-burst admitted, **on a real DB** |
| Metrics label filtering | 9 | multi-label AND applied, not just the last label |
| Quota roll | (above) | concurrent rollers cannot both issue a quota |
| Rate limit sharing | 7 | one bucket across gateway and `/v1` |
| Autonomy | 28 | prompt-immunity asserted structurally |
| Autonomy API | 10 | real API keys, cross-tenant refusal |
| Autonomy on execution | 6 | gate blocks before side effects; audit recorded |

**Mutation-verified** for two suites — reintroducing the quota read-then-write fails 8 of
14 tests, and reintroducing the metrics assignment-in-loop fails 2 of 9. Passing tests
alone do not prove a guard works; failing after the defect is restored does.

---

## 3. Directive requirements

| Requirement | Status | Basis |
|---|---|---|
| Fix all 13 review findings | **PARTIAL** | 1–9 and 11 done; 10, 12, 13 **NOT STARTED** |
| Findings 1–9, 11 | **PASS** | See remediation report |
| Findings 10, 12, 13 | **NOT STARTED** | Listed in §6 with the reason each is a separate change |
| Shared core + 2 transformation paths | **PASS** | No per-path duplication of auth/quota/policy |
| Tenant isolation | **PASS** | Cross-tenant refusal tests on a real DB |
| AI workforce hierarchy | **PASS** | Department→…→Runtime modules present |
| Capacity 100/2,000/10,000 — catalog | **PASS** | Designed capacity; no fixture inflation |
| Capacity 100/2,000/10,000 — tested | **NOT STARTED** | No load test run |
| Risk-based autonomy engine | **PASS** | LOW/MEDIUM/HIGH/CRITICAL; CRITICAL never autonomous |
| Full execution audit record | **PASS** | Every decision, permitted or refused |
| Prompts cannot override permissions | **PASS** | Structural: no prompt parameter exists |
| Cloud + private deployment factory | **PARTIAL** | Config + gates pass; no isolated acceptance run |
| Super Admin + customer portals on real APIs | **PASS** | 31 separation tests; 2 production 500s fixed |
| Preserve routes / APIs / schemas / data | **PASS** | No destructive operation; additive migrations only |
| Preserve tenant boundaries / auth / RBAC | **PASS** | Strengthened, not relaxed |
| No force-push, no destructive DB ops | **PASS** | Additive migrations; destructive doc removed |
| No dev defaults in prod config | **PASS** | `validate-production-secrets.sh` gate |
| Never expose secrets | **PASS** | No credential read, written, or printed |
| 8 named reports | **PASS** | This file + 7 companions |
| Status table using only the 4 values | **PASS** | §2 and §5 |

---

## 4. Operational features

| Feature | Status | Notes |
|---|---|---|
| Atomic quota with `off`/`audit`/`enforce` rollout | **PASS** | Default `off`; billing-safe path in §6 of the deployment report |
| Refund on failed work | **PASS** | Clamped against double-release |
| Per-period quota roll | **PASS** | Concurrency-safe |
| Shared rate limiter, one budget per key | **PASS** (single instance) | Cross-replica **PARTIAL** — no Redis here |
| Fail-closed on Redis outage for credential paths | **PASS** | Availability preserved for read paths |
| SSRF pinned connections | **PASS** | Applied to all outbound callers |
| Autonomy configuration API | **PASS** | GET / POST dry-run / PUT, tenant-scoped, audited |
| Autonomy enforced on execution | **PASS** | `/v1/agents/execute` gated before the engine, mutation-verified |
| Global emergency stop honoured by autonomy | **PASS** | `governance.global_stop` |
| Backup before destructive action (policy) | **PASS** | `GLOB-DESTRUCT-001` requires backup + rollback plan |
| Automated rollback on failed deploy | **PASS** | `finish_release` EXIT trap |
| Migration pairing + authorization gates | **PASS** | CI-wired; deploy requires explicit `true` |
| Count/lockfile/migration drift gates | **PASS** | All CI-wired this session |

---

## 5. Blockers

### B1 — Production build artifact not produced — **BLOCKED**

`next build` compiles (`✓ Compiled successfully in 7.0s`) but the integrated TypeScript
pass dies: `FATAL ERROR: Ineffective mark-compacts near heap limit`. Sandbox has 3.9 GB
RAM, 2 cores, no swap; raising the heap ceiling does not help because the kernel kills
the process first.

Not a type error: `scripts/typecheck/run.mjs` (covering all of `src/**`) and its
`--tests` variant are both clean.

**Owner action:** build on a host with ≥ 8 GB and an explicit heap ceiling; confirm the
type-check pass completes and `.next/standalone/server.js` exists; record the SHA.

### B2 — Live site unreachable — **BLOCKED**

`https://alolabs.net` and `/api/health` both fail at TLS from this sandbox: egress is
allowlisted to GitHub and package registries. This is a sandbox restriction, not evidence
of an outage — and equally, it means **no live health check was performed**.

**Owner action:** after deployment, from a network with access, record
`/api/health/live`, `/api/health/ready`, `/api/health/deep`, `/` status, and the served
commit SHA.

### B3 — No production credentials or authorization — **BLOCKED**

Five secrets absent (`PRODUCTION_HOST`, `PRODUCTION_USER`, `PRODUCTION_PORT`,
`PRODUCTION_SSH_KEY`, `PRODUCTION_HOST_FINGERPRINT`). Not to be invented or requested.

**Owner action:** confirm the secrets exist in the `production` environment, then run the
workflow with `confirm_production_deploy: true` and `migrations_approved: true`.

### B4 — Platform/gateway metering — **BLOCKED** (decision, not engineering)

`AiWorkspace.plan` is stored and never enforced. `/api/v1/platform/chat`, `embeddings`,
`ai/gateway/*` and `agents/execute` are **entirely unmetered**. Entitlement quota covers
only `/api/v1/ai/tasks`.

Closing this defines a paid boundary on paths that are free today, which changes what
customers get. The standing constraint forbids silently changing billing behaviour, so
this needs a decision, not a patch. The mechanism already exists (`chargeQuota`).

**Owner action:** decide whether `AiWorkspace.plan` becomes enforced and what the limits
are. Implementation follows immediately.

### B5 — Cross-replica rate limiting unverified — **PARTIAL**

The multi-replica fix is the point of the change, and it cannot be demonstrated against
the module-local fallback. The assertion runs only with a reachable Redis and prints a
visible warning when it skips; **it skipped here**. Single-instance sharing *is* proven.

**Owner action:** run `__tests__/security/rate-limit-shared.test.ts` with `REDIS_URL`
pointing at a real Redis. Confirm the cross-replica assertion executes rather than warns.

---

## 6. Not in scope this session

Recorded so the gap is explicit rather than assumed complete.

| Item | Status |
|---|---|
| Review findings 10, 12, 13 | **NOT STARTED** |
| Load test at 100/2,000/10,000 | **NOT STARTED** |
| Private/air-gapped end-to-end acceptance run | **NOT STARTED** |
| Docker image built from `bun.lock` (findings §7 conversion) | **NOT STARTED** — bun absent, image unverifiable here |
| Autonomy on remaining legacy execution entry points | **PARTIAL** — primary v1 path gated; legacy call sites are follow-up |
| PR to `main` | **NOT STARTED** — awaiting B1 so the PR proposes a deployable SHA |
| Production deployment / merged SHA / live URL | **BLOCKED** |

---

## 7. Final verdict

**NOT ACCEPTED for production.**

What is genuinely true: nine security and reliability findings are fixed with
mutation-verified tests; a risk-based autonomy engine now enforces permissions that were
previously decorative; drift gates exist for counts, migrations and lockfiles; and 3119
tests pass with all nine remaining failures attributed to a pre-existing environmental
cause that I reproduced on the base commit.

What is also true: no build artifact exists, no deployment occurred, no live URL was
checked, no cross-replica limiter was exercised, no load test was run, and four surfaces
remain unmetered pending a billing decision.

Acceptance requires B1–B3 resolved by the owner; B4–B5 are follow-up scoped in §5.
