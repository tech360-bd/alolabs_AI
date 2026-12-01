# Final Platform Audit

**Repository:** `tech360-bd/alolabs_AI` · **Branch:** `arena/f2f5833e-alolabs-ai`
**Base:** `7a15a5f` (`main`, merge of PR #102) · **Audit head:** `c01c2cc`
**Date:** 2026-11-30

This is the platform-level audit for the current work: what exists, what is wired to
what, and which parts are real versus present-but-inert. It is measured against the
tree, not against documentation claims — several of those claims were false, and
finding the false ones is part of the audit (§6).

Companion reports: [security remediation](./SECURITY_REMEDIATION_REPORT.md),
[deployment](../operations/PRODUCTION_DEPLOYMENT_REPORT.md),
[acceptance](../operations/PRODUCTION_ACCEPTANCE_REPORT.md),
[rollback](../operations/ROLLBACK_RUNBOOK.md).

---

## 1. Verified inventory

Derived from the tree at `c01c2cc`. These numbers are now CI-enforced by
`scripts/check-readme-counts.mjs`, so they cannot silently drift again.

| Metric | Value | How derived |
|---|---|---|
| Prisma models | 288 | `grep -c '^model ' prisma/schema.prisma` |
| API route files | 572 | `find src/app -name route.ts` |
| Non-public API handlers | 903 | `validate-route-auth.mjs` |
| Public allowlist entries | 22 | ditto (2 documented exceptions) |
| App Router pages | 51 | `find src/app -name page.tsx` |
| Schemas kept in parity | 3 | `schema.prisma`, `schema.mysql.prisma`, `schema.mysql.push.prisma` |
| MySQL migrations | 23 forward / 20 rollback | `check-migrations.mjs`, all paired |
| GitHub workflows | 13 (48 action refs, all SHA-pinned) | `validate-workflow-security.mjs` |
| Frameworks | Next 16.4.6, React 19.2.3, Prisma 6.19.2 | resolved versions |

Test suite: **285 files / 3143 tests** — 3119 passing, 15 skipped, 9 failing. The
nine failures are one environmental cause, described in §5.

---

## 2. Architecture as built

The platform is a single Next.js application with a shared core and two
business-facing paths. The diagram below reflects what the code does, not what the
documents say it does.

```
                    ┌──────────────────────────────┐
   customer portal  │  Super Admin / Command Center │  ← both call real APIs
                    └──────────────┬───────────────┘
                                   │
        ┌──────────────────────────┴───────────────────────────┐
        │            SHARED CORE (single implementation)        │
        │                                                       │
        │  auth/RBAC ── tenant boundary ── entitlements+quota   │
        │  governance engine (policy catalog, emergency stops)  │
        │  autonomy engine  ← NEW: enforces agent permissions   │
        │  AI gateway ── agent registry ── execution runtime    │
        │  SSRF guard (pinned) ── rate limiter (shared)         │
        └──────────────────────────┬───────────────────────────┘
                                   │
             ┌─────────────────────┴─────────────────────┐
             │                                           │
   PATH A: create a new AI business        PATH B: transform an existing business
   (discovery → plan → workforce)          (capability mapping → gap → rollout)
```

Both paths share the core. Neither has a private copy of auth, quota, or policy —
that was the main design constraint, because duplicating those is how tenant
boundaries develop holes.

### 2.1 AI workforce architecture

The department → employee → profile → skills → knowledge → tools → permission →
runtime chain exists in `src/lib/workforce/`, `src/lib/department-registry/`,
`src/lib/ai-workforce/` (canonical record in `workforce/canonical.ts`). The
permission layer is the part that was **inert** and is now enforced — see §3.

**Capacity targets (100 departments / 2,000 agents / 10,000 skills) are catalog
targets, not concurrent processes.** The platform does not spawn one process per
agent; agents are records executed by a shared runtime. No bulk "seed 2,000 agents"
script was written, and no empty fixture rows were created to inflate a count. The
targets are reachable as catalog entries, and stating them as "capacity achieved"
would require a load test that has not been run (§5).

### 2.2 Two business-transformation paths

| | Path A — new AI business | Path B — transform existing business |
|---|---|---|
| Entry | discovery engine | capability mapping |
| Discovery | `src/lib/discovery/engine.ts` (SSRF-pinned probe) | industry recommendations |
| Plan | workspace provisioning | gap analysis → rollout plan |
| Tenant isolation | `companyId` on every row, enforced per route | same |

Tenant isolation is verified by tests that attempt cross-tenant access and require
refusal (`__tests__/security/tenant-isolation.test.ts`, plus the cross-tenant cases in
`__tests__/api/autonomy-route.test.ts`).

---

## 3. What was inert, and is now enforced

This is the audit's most important section, because these were not missing features —
they were present, documented, and connected to nothing.

### 3.1 Agent autonomy was a label

`Agent` had no autonomy column at all, and `src/lib/approval-engine/types.ts`
exported a `DEFAULT_RISK_RULES` table that **no code read**. An "autonomous agent" was
a string in a record.

Now: `Agent.autonomyLevel` + `Agent.forbiddenActions` are columns, and
`src/lib/governance/autonomy.ts` decides whether a given action may proceed unaided.
It is a **layer over** `evaluateGovernance()` — the versioned policy catalog,
emergency stops and tenant invariants keep exactly one implementation. Levels
OBSERVE/ASSIST/DELEGATE/AUTONOMOUS cap the risk band an agent may take alone;
**CRITICAL is reachable by no level**, asserted twice (a rule and a test that fails if
a future ceiling edit raises one to it). Exposed at
`/api/v1/agents/autonomy/:id` and audited on every decision, including permitted ones.

### 3.2 Quota was reported but not enforced

`capabilities` and `usage` **display** `quotaUsed` to customers. Only one route ever
incremented it, and the check-then-increment had a TOCTOU window. The figure shown was
not the figure enforced. Fixed in §3 of the remediation report; the durable point for
this audit is that **a number displayed to a customer must be produced by the same
mechanism that enforces it**, and here it was not.

### 3.3 Rate limits described as global were per-process

Two module-level `Map`s, one per surface. A key at 10/min got `10 × instanceCount`,
and a fresh window on each deploy. Fixed in §4 of the remediation report.

### 3.4 Unmetered surfaces — **OPEN, NOT FIXED**

Recorded here rather than buried, because it is larger than the finding that led to it.

`AiWorkspace.plan` is stored and **never enforced**: no code reads it to gate
anything, and no quota table sits on the workspace/platform path.
`AiUsageRecord` is written after the fact by `fallback-engine.ts:433` only.

Therefore these are **entirely unmetered today**:

- `/api/v1/platform/chat`
- `/api/v1/platform/embeddings`
- `/api/v1/ai/gateway/*` (OpenAI/Anthropic/Gemini passthrough)
- `agents/execute`

Entitlement quota (now atomic) covers **only** `/api/v1/ai/tasks`. A tenant on a metered
plan can consume arbitrarily much inference on the gateway path. This is a second,
larger metering hole than the TOCTOU.

**Status: OPEN.** Closing it requires a decision the directive reserves for the owner:
whether `AiWorkspace.plan` becomes an enforced limit and what the limits are. Enforcing
a new paid boundary unilaterally would change what customers get, and the standing
instruction is not to silently change billing behaviour. Inputs and options are laid
out in `PRODUCTION_ACCEPTANCE_REPORT.md` §6 (Owner actions).

---

## 4. Portals

| Surface | State |
|---|---|
| Customer portal | Wired to real APIs; 31 tests in `client-portal-separation.test.ts` assert a client can reach the portal and **nothing** internal, and cannot read another client's records |
| Super Admin / Command Center | Wired to real APIs; autonomy management added this session |

The portal tests are the reason two missing-import bugs in `register` and `webhooks`
were caught (§2 of the remediation report) — those routes were 500ing on first use.

No decorative buttons were added. Where an action requires a permission the test
session lacks, the route refuses with 403 rather than silently succeeding.

---

## 5. Honest limits of this audit

These are the reasons nothing below claims completeness.

### 5.1 Nine test failures, one environmental cause

`agent-health-integrity`, `backup-restore` (7), `sqlite-foreign-keys` fail with:

```
Error: Could not locate the bindings file
  .../node_modules/better-sqlite3/build/Release/better_sqlite3.node
```

`better-sqlite3`'s native binary is absent (no prebuilt for this platform and no
network to build one). **These are pre-existing and not caused by this work:**
reverting my changes and running the same files against pristine `7a15a5f` produces
the identical 3 files / 9 tests. They are documented as environmental, not skipped.

### 5.2 Build artifact not produced

`next build` compiles but its integrated TypeScript pass exhausts the heap at
3.9 GB RAM / 2 cores / no swap (`FATAL ERROR: Ineffective mark-compacts near heap
limit`). The repo's own `scripts/typecheck/run.mjs` is **clean** and covers all of
`src/**`, so this is memory, not code. It still means **no production artifact was
produced here** and therefore none was deployed from here.

### 5.3 No live verification

`alolabs.net` is not reachable from this environment (egress is allowlisted to
package registries and GitHub). No health endpoint was checked against production.
The deployment and acceptance reports treat this as a blocker, not a formality.

### 5.4 Capacity targets not load-tested

100 departments / 2,000 agents / 10,000 skills is a catalog statement. No concurrent
load test was run, so no throughput or latency claim is made.

---

## 6. Documentation claims that were false

Found by checking claims against the tree. Each is now either corrected or gated.

| Claim | Reality | Resolution |
|---|---|---|
| README: 272 models / 557 routes | 288 / 573 | Corrected; CI gate added |
| README: "82 Admin Panels" | 51 pages, 11 admin components | Replaced with a derived count |
| `DEPLOYMENT.md` §16.4: `db push --force-reset` | Destroys all customer data | Replaced with `migrate deploy` |
| Two lockfiles assumed equivalent | Different resolved graphs (3 bun-only, 6 divergent sets) | Gate added; divergence reported |
| `check-migrations.mjs` "enforced in CI" | Not wired into CI at all | Wired in |
| Agent autonomy "supported" | No column, nothing read it | Implemented and enforced |

---

## 7. Status table

Only **PASS / PARTIAL / BLOCKED / NOT STARTED** are used, per the directive.

| Area | Status | Basis |
|---|---|---|
| SSRF structural classifier + pinned connect | **PASS** | 43 tests, public entry point |
| Metrics label filtering (finding 9) | **PASS** | 9 real-DB tests, mutation-verified |
| Trusted-proxy client IP | **PASS** | 16 tests; 2 production 500s fixed |
| Atomic quota enforcement | **PASS** | 14 real-DB tests, mutation-verified |
| Quota rollout switch (`off`/`audit`/`enforce`) | **PASS** | All three modes tested |
| Shared rate limiter (single surface) | **PASS** | 7 tests, one bucket across surfaces |
| Shared rate limiter (across replicas) | **PARTIAL** | No Redis available; assertion skipped visibly |
| Risk-based autonomy engine | **PASS** | 28 engine + 10 route tests |
| Autonomy audit trail | **PASS** | Every decision via redacting `writeAuditEvent` |
| Autonomy enforced on execution | **PASS** | `/v1/agents/execute` gated pre-execution, mutation-verified |
| Prompt cannot override permissions | **PASS** | Structural assertions on signatures |
| Tenant isolation | **PASS** | Cross-tenant refusal tests, real DB |
| Customer portal wired to real APIs | **PASS** | 31 separation tests |
| Super Admin portal wired | **PASS** | Autonomy endpoints live and tested |
| AI workforce catalog hierarchy | **PASS** | Modules present; permission layer now enforced |
| Capacity 100/2,000/10,000 load test | **NOT STARTED** | Catalog targets only; no load test |
| Platform/gateway metering | **BLOCKED** | Needs owner decision on `AiWorkspace.plan` |
| Lockfile agreement gate | **PASS** | Hard-fails on phantom dependency |
| Docker build on bun lockfile | **NOT STARTED** | bun absent; image unverifiable here |
| Migration pairing in CI | **PASS** | Wired in; 23/20 paired |
| README count drift gate | **PASS** | Caught its own first drift |
| Typecheck (app + tests) | **PASS** | `scripts/typecheck/run.mjs` clean |
| Production build artifact | **BLOCKED** | Heap OOM at 3.9 GB, 2 cores |
| Cloud + private deployment factory | **PARTIAL** | Config and runbooks present; no isolated acceptance run executed |
| Production deployment | **BLOCKED** | No reachable host, no authorization |
| Live URL + health verification | **BLOCKED** | `alolabs.net` unreachable from sandbox |
| Full test suite green | **PARTIAL** | 3119 pass / 9 fail (all environmental, attributed) |
| Review findings 10, 12, 13 | **NOT STARTED** | Each is a separate, larger change; documented not performed |
