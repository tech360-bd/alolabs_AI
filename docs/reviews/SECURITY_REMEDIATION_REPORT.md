# Security Remediation Report

**Repository:** `tech360-bd/alolabs_AI`
**Branch:** `arena/f2f5833e-alolabs-ai`
**Base commit:** `7a15a5f76359d739c0847ba7de0c87c9cb9e40ee` (merge of PR #102 into `main`)
**Baseline review:** [`docs/reviews/2026-11-29-code-review.md`](../reviews/2026-11-29-code-review.md)
**Report written:** 2026-11-30

This report covers findings **1–9 and 11** of the 2026-11-29 review. Every claim below
is tied to a commit, a command, or a test that can be re-run. Where I could not verify
something in this environment, it says so and says why.

Findings **10, 12 and 13** are **NOT STARTED** and are listed in §10 rather than being
quietly omitted.

---

## Status summary

| # | Finding | Status | Evidence |
|---|---|---|---|
| 1 | SSRF guard defeated by encoded IP forms | **PASS** | `158553f`, 43 tests in `__tests__/security/ssrf-e2e.test.ts` |
| 1b | DNS-rebind window between check and connect | **PASS** | `158553f`, `8c19d59`; pinned connections |
| 2 | Client IP taken from client-controlled `X-Forwarded-For` | **PASS** | `4999f4d`, 16 tests in `__tests__/security/request-ip.test.ts` |
| 3 | Quota TOCTOU; usage reported but not enforced | **PASS** | `28a2d12`, 14 real-database tests, mutation-verified |
| 4 | Rate limiter not shared between replicas | **PASS** (single-instance) / **PARTIAL** (cross-replica) | `75a8c35`, see §4 for the split |
| 5 | `db push --force-reset` recommended for production | **PASS** | `4c4f7aa` |
| 6 | README counts stale by 16 on both figures | **PASS** | `4c4f7aa`, `c01c2cc`, CI gate `scripts/check-readme-counts.mjs` |
| 7 | Two lockfiles, only one verified | **PASS** (gate) / **PARTIAL** (conversion) | `6c8340d`, see §7 |
| 8 | No regression coverage for the security boundaries | **PASS** | 96 new security tests; see §8 |
| 9 | `/api/metrics` label filter applies only the last label | **PASS** | `c56d43f`, 9 real-DB tests, mutation-verified |
| 10 | Test-suite blind spots around the security core | **NOT STARTED** | see §10 |
| 11 | Two lockfiles, only one verified (doc/CI gap) | **PASS** | same commit as 7 |
| 12 | `AGENTS.md` misstates suite size; 73 markdown files at root | **NOT STARTED** | see §10 |
| 13 | `validate-route-auth.mjs` undocumented, coverage hole | **NOT STARTED** | see §10 |

> Numbering note: the review document's own numbering is used here so the two
> documents can be read side by side. `docs/reviews/2026-11-29-code-review.md` has
> not been edited.

---

## 1. SSRF: encoded address forms and the rebind window

**Defect.** The guard compared an address against a list of blocked strings. Every
encoding of the same address compares unequal to that list, so all of these passed:

- decimal (`http://2130706433/` = 127.0.0.1)
- hex (`http://0x7f000001/`)
- octal and mixed-radix shorthand (`http://0177.0.0.1/`)
- IPv4-mapped IPv6 (`http://[::ffff:127.0.0.1]/`)
- IPv6 forms of private ranges

A second, independent defect: the guard resolved DNS, then `fetch()` resolved DNS
again. A hostname that answers with a public address for the first lookup and a
private one for the second passes the guard and connects internally. That is a DNS
rebind, and it makes the guard advisory rather than enforcing.

**Fix.** `src/lib/security/ip-policy.ts` is now the single classifier. It parses an
address to a numeric form, classifies numerically, and unmaps IPv4-mapped IPv6
before comparing, so encoding cannot change the verdict. `src/lib/security/ssrf.ts`
applies it to the initial check *and* to every redirect hop.
`src/lib/webhooks/ssrf-guard.ts` remains as a compatibility shim so existing
importers keep working against the canonical implementation.

For the rebind window, `fetchWithPinnedDns()` resolves once and dials the exact
address it validated. Callers that still had a check-then-`fetch()` pair were
migrated in `8c19d59`: the research fetcher, the discovery probe, and the webhook
dispatcher.

**Naming collision, worth recording.** The first version of this work named the
pinned fetcher `guardedFetch`, which already existed in
`src/lib/integrations/types.ts` as a different egress path. It shadowed that
function and broke nine integration tests. The SSRF one is `fetchWithPinnedDns`,
and a test asserts the module exports no second `guardedFetch` so the collision
cannot come back.

**Preserved contract.** `assertSafeExternalUrl` previously threw on DNS resolution
failure. Its documented contract is fail-safe *at connect time*, so a resolution
failure is not a policy verdict. That behaviour is restored; callers that need the
address opt in with `strictResolution`. A test pins the distinction.

**Verified by.** 43 tests in `__tests__/security/ssrf-e2e.test.ts`, including the
encoded-form matrix and per-hop redirect revalidation, all through the public
`checkSsrf()` entry point rather than a test-only helper.

---

## 2. Client IP: client-controlled forwarding headers

**Defect.** `X-Forwarded-For` was read by taking the first entry, which the client
writes. Every rate limit, lockout and audit record keyed on that value could be
evaded by sending a different header per request — including the lockout protecting
credential verification.

**Fix.** `src/lib/request-ip.ts` resolves from the right-hand end of the chain,
skipping exactly `TRUSTED_PROXY_HOPS` hops (default 1, clamped 0–16) when
`TRUST_PROXY` is enabled, and returns `UNKNOWN_CLIENT_IP` rather than guessing when
the chain is shorter than configured. Nine routes with ad-hoc parsing now call it.

**Two production bugs found while doing this.** `src/app/api/auth/register/route.ts`
and `src/app/api/webhooks/route.ts` called `resolveClientIp` without importing it —
a `ReferenceError` on first use, i.e. registration and webhook ingestion would have
returned 500. The portal test surfaced them only because the shared helper made the
missing import visible.

**Verified by.** 16 tests in `__tests__/security/request-ip.test.ts`. The property
that matters: with `TRUST_PROXY=false`, N requests each carrying a *different*
forged `X-Forwarded-For` collapse into one bucket.

---

## 3. Quota: decision and charge were separate operations

**Defect.** `requireEntitlement()` read the entitlement, compared `quotaUsed` to
`quotaLimit`, ran the handler, and incremented afterwards.

1. **TOCTOU under burst** — N concurrent requests all read the same `quotaUsed`,
   all passed, all incremented. A tenant at quota admitted an unbounded burst.
2. **Charge depended on reaching the end of the handler** — work refused downstream
   was still charged; admitted work was charged only if nothing threw.
3. **Reported ≠ enforced** — only `/api/v1/ai/tasks` called `incrementUsage()`, yet
   `capabilities` and `usage` *report* `quotaUsed` to customers. The number in the
   usage panel was not the number being enforced.

**Fix.** `src/lib/api/quota-service.ts` makes decision and charge one operation: a
single conditional `UPDATE` whose `WHERE` compares two columns of the same row.
Exactly `quotaLimit` admissions are possible at any concurrency; `rowsAffected === 0`
is the refuse signal. A `quotaUsed < <literal>` form is **not** equivalent — Prisma's
`updateMany` cannot compare two columns of the same row, which is why this is raw SQL
and why a mocked Prisma client could never have caught the original bug.

Supporting behaviour:

- **`ALO_QUOTA_MODE` rollout**: `off` (default — behaviour unchanged) / `audit`
  (charge and record `quota.would_exceed` without refusing) / `enforce`. Making
  enforcement real rejects traffic that succeeds today, so the impact is measurable
  from real traffic before it is user-visible. No price changes, no silent charges.
- **`refundUsage()`** releases a charge when no billable work happened, clamped so
  a double release cannot credit free capacity.
- **Per-period reset** uses the new nullable `Entitlement.quotaPeriodStart`. The
  conditional update on the stale start means two concurrent requests cannot both
  roll the window and issue two quotas. A `NULL` window is deliberately left alone,
  so a migrated tenant does not regain a full quota merely by being migrated.

**Verified by.** 14 tests in `__tests__/security/quota-concurrency.test.ts`, against
a **real** SQLite database via `__tests__/helpers/real-db.ts`. Mocks cannot exhibit
this race — a mock is a plain object, so concurrent calls serialise however the test
awaits them. **Mutation-verified:** reintroducing the read-then-write fails 8 of the
14 tests. The suite is therefore a genuine guard, not a description.

**Migration:** `prisma/migrations/mysql/20261130_quota_period_start.sql` plus a
paired rollback; `check-migrations.mjs` passes (23 forward / 20 rollback). Additive
and nullable.

---

## 4. Rate limiting: one budget per key, shared

**Defect.** Two independent process-local counters billed the same API key.
`src/lib/api-gateway.ts` kept a `Map` keyed `apiKeyId:minute`; `src/lib/api/rate-limit.ts`
kept a second `Map` on the `/v1` plane. Both were module-level, so:

- neither was shared between replicas — a key at 10/min got `10 × N` with N instances;
- both reset on every deploy and cold start;
- the two maps could not see each other, so a key got one full window on the gateway
  and another on `/v1`.

**Fix.** Both now delegate to `src/lib/security/rate-limiter.ts` (one atomic Redis
Lua script per check, in-process fallback) under a single `v1:key:` namespace. The
dead `Map` and its `setInterval` are deleted rather than left beside the new path.
An `abuseSensitive` option makes credential and paid-resource callers **fail closed**
when Redis is configured but unreachable, while normal read paths keep fail-open
availability.

**Honest split of evidence:**

- **PASS — single-instance sharing.** Proven without Redis: both surfaces now consume
  one bucket, which fails against the old code. 7 tests in
  `__tests__/security/rate-limit-shared.test.ts`.
- **PARTIAL — cross-replica sharing.** This is the actual multi-instance fix and it
  **cannot** be demonstrated against the module-local fallback. The assertion runs
  only when `REDIS_URL` points at a reachable Redis, and prints a visible warning when
  it skips. **No Redis was available in this environment, so that assertion did not
  run.** It is not claimed as verified.

---

## 5. `db push --force-reset` in the production runbook

**Defect.** `DEPLOYMENT.md` §16.4 ("Database Errors") told an operator to run
`bunx prisma db push --force-reset` against `/opt/alo-labs-ai-eos/db/custom.db`. That
command drops every table. The documented remedy for "the database is misbehaving"
was "delete all customer data".

**Fix.** The section diagnoses first, then applies `prisma migrate deploy` — the
supported path here, since schema changes ship as paired migrations enforced by
`check-migrations.mjs`. Recovery now points at `ROLLBACK_RUNBOOK.md` rather than
offering a destructive shortcut.

**Scope check.** `package.json` `db:push` scripts and the `mysql.yml` CI job use
`db push` against throwaway databases, which is legitimate. `deploy.yml` runs
neither. Only the production-facing documentation was wrong.

---

## 6. README advertised stale counts

**Defect.** README claimed **272 Prisma models** and **557 API routes**. The tree
had **288** and **573** — 16 behind on both, in seven places. It also claimed
**"82 Admin Panels"**; the app has 51 `page.tsx` files and 11 admin `.tsx` files, so
the figure corresponded to nothing.

**Fix.** `scripts/check-readme-counts.mjs` derives both numbers from
`schema.prisma` and the route tree and fails on drift; it is wired into CI. The gate
caught its own first real drift within this session (adding the autonomy endpoint
moved the route count), and that correction is commit `c01c2cc` — which is the gate
working, not a separate bug.

**Current, verified:** 288 models, 572 API routes.

---

## 7. Two lockfiles, only one verified

**Defect.** CI installs from `bun.lock` (`bun install --frozen-lockfile`, including
the release build). `Dockerfile:10` installs from `package-lock.json` (`npm ci`).
Nothing compared them, so the tree CI proved and the tree that shipped were only
assumed to match. One `bun add` would pass CI and break the deploy — at deploy time,
not at review.

**What the audit found, beyond the review.** Nothing is broken today: all 91
declared dependencies resolve in both files. But the two lockfiles resolve
**different graphs**: 3 packages resolve only through bun
(`@alolabs/build-typecheck`, `alo-queue-service`, `alolabs-realtime-service`) and 6
resolve to different version *sets* (`typescript`, the `@emnapi/*` wasm shims). That
is ordinary bun-vs-npm dedupe rather than a defect, so it is reported rather than
failed on.

**Fix (PASS).** `scripts/check-lockfiles.mjs` is dependency-free — it parses both
lockfiles instead of reinstalling:
- **hard fail** when a dependency in `package.json` is absent from either lockfile
  (verified by adding a phantom dependency, confirming exit 1, then restoring);
- **hard fail** on a root name/version disagreement;
- **report** version-set divergence, so the tested-vs-shipped gap is visible.

**Not done (PARTIAL).** Converting the Docker build from `npm ci` to
`bun install --frozen-lockfile` was **not** performed. It changes the image's
dependency resolution and bun is not installed in this environment, so the resulting
image could not be verified to build. Making the discrepancy visible is the safe
half; the conversion needs a run where the image can actually be built.

---

## 8. Regression coverage for the boundaries

Reporting this as **PASS** because the new tests target the boundaries themselves,
through public entry points, rather than helpers:

| Suite | Tests | What it proves |
|---|---|---|
| `__tests__/security/ssrf-e2e.test.ts` | 43 | Encoded-form matrix, per-hop redirects, pinned-connect behaviour, via `checkSsrf()` |
| `__tests__/security/request-ip.test.ts` | 16 | Forged `X-Forwarded-For` collapses to one bucket |
| `__tests__/security/quota-concurrency.test.ts` | 14 | Atomic admission on a real database, over-burst, period roll, rollout modes |
| `__tests__/security/rate-limit-shared.test.ts` | 7 | One bucket across both surfaces; fail-closed behaviour |
| `__tests__/security/autonomy-policy.test.ts` | 28 | Autonomy ceilings, prompt-immunity, fail-closed, tenant boundary |
| `__tests__/api/autonomy-route.test.ts` | 10 | Real route, real API keys, cross-tenant refusal |
| `__tests__/api/metrics-label-filter.test.ts` | 9 | Multi-label AND on a real DB; mutation-verified |

Two suites were validated by **reintroducing the defect** and confirming failure rather
than by passing alone — quota (8 of 14 fail) and metrics labels (2 of 9 fail). A test
that has never been seen to fail is an assumption.

---

## 9. `/api/metrics` discarded all but the last label filter

**Defect.** The label filter assigned inside a loop:

```ts
for (const [key, value] of Object.entries(labelFilters)) {
  where.labels = { contains: `"${key}":"${value}"` };   // overwrites each pass
}
```

A request for `{env:prod, region:eu}` filtered on `region` only and returned `prod`
metrics from every region — **200 OK, no error, wrong rows**. The surface used to judge
whether the system is healthy was quietly answering a different question than the one
asked.

**Fix.** `parseLabelFilters()` returns one predicate per label and the route ANDs them.
Two related defects fixed in the same pass:

- A value containing `"` or `\` produced a needle that matched nothing. It is now a
  **400** — refusing is honest; silently returning zero rows is not.
- A non-object `labels` value (array, bare number) previously produced no predicates and
  returned **unfiltered** rows. Now a 400.

**Verified by.** 9 tests in `__tests__/api/metrics-label-filter.test.ts`, against a real
SQLite database **through the route handler** — because the bug was in how predicates
were *combined*, and a unit test of the builder would have passed. Mutation-verified:
restoring the assignment-in-loop form fails 2 of the 9.

Two harness details cost real time and are worth recording: the handler calls
`requireAuth()` with **no argument**, so auth resolves via `next/headers()` and an
`Authorization` header on the `NextRequest` is ignored; and `labels` is a JSON substring
match on a TEXT column, so `name: 'cpu'` is a column match rather than a label match.

---

## 10. Findings not started

Listed explicitly so their absence is not mistaken for success.

| # | Finding | Status |
|---|---|---|
| 10 | Test-suite blind spots around the security core — `vi.mock('@/lib/db')` in ~80 files leaves Prisma-level assumptions unverified; provider stubs return `{}` with 200 | **NOT STARTED** |
| 12 | `AGENTS.md` misstates suite size ("~2,100 tests"); 73 markdown files at repo root | **NOT STARTED** |
| 13 | `validate-route-auth.mjs` is load-bearing but undocumented, and has a coverage hole | **NOT STARTED** |

Finding 10's remedy is a change of default (make the provider stub throw and require
explicit opt-in) across many test files — mechanical but large, and it risks turning a
green suite red for reasons unrelated to this work. It should be its own change.

---

## 11. CI as a gate

**PASS — local gates.** Every gate CI runs now passes locally, and two were added
(`check-migrations.mjs` was **not running in CI at all**, so the migration-pairing
guarantee this work relies on was unenforced; `check-readme-counts.mjs` and
`check-lockfiles.mjs` are new):

```
check-migrations         23 forward / 20 rollback, all paired
check-readme-counts      288 models / 572 routes
check-lockfiles          91 dependencies resolve in both lockfiles
validate-route-auth      572 route files, 903 handlers
validate-compose         port contract 3011 consistent
validate-workflow-security  13 workflows, 48 pinned actions
typecheck (app)          clean
typecheck (tests)        clean
```

**PARTIAL — Actions runs not observed.** I could not watch a GitHub Actions run in
this environment, so CI *passing* is inferred from the same commands passing locally,
not witnessed. See `PRODUCTION_ACCEPTANCE_REPORT.md` §2.

---

## Build status — a real, unexplained environment limit

`next build` compiles successfully (`✓ Compiled successfully`) but the **Next-integrated
TypeScript pass dies of heap exhaustion** in this sandbox:

```
FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory
```

The sandbox has **3.9 GB RAM, 2 cores, no swap**. `NODE_OPTIONS=--max-old-space-size=8192`
does not help; the process is killed by the kernel before V8 can use the heap.

What this is **not**: it is not a type error. The repo's own typecheck runner
(`scripts/typecheck/run.mjs`) reports **clean** for the app and for tests, and it
covers all of `src/**` (its `exclude` list is `node_modules`, `scripts`, `skills`,
`examples`, `mini-services`, `__tests__`, `src/__tests__`, `audit`, `audit-report`,
`download`, `deploy`). So the code type-checks; the *build task's* integrated pass
exceeds available memory.

**Consequence, stated plainly:** I cannot claim a production build artifact was
produced here, which means I cannot claim a deployment from it. This is recorded as a
BLOCKER on the acceptance report rather than papered over.

---

## A regression I caused, and what it revealed

Adding the autonomy gate to `/api/v1/agents/execute` broke an existing integration test:
`phase3-auth-proxy-v1` expected 200 and got 403. The cause is not a bug in either module —
the test's fixture agent had no autonomy level, so it inherited the schema default of
observe, and observe agents may not execute.

Two things worth recording rather than quietly patching:

1. **The failure was correct behaviour.** The gate refused an unconfigured agent. The
   fix belongs in the fixture (declare the intended level), not in the gate.
2. **It exposes a deployment consequence that is easy to miss.** The same thing happens
   to every real pre-existing agent on deploy: they become observe-only and their
   execution requests start returning 403. That is a visible, reversible, non-destructive
   behaviour change — but it would look like an outage to anyone using agent execution.
   The required pre-deployment step (export agents, set levels, then release) is written
   into `PRODUCTION_DEPLOYMENT_REPORT.md` §5.

I would rather ship a control that visibly refuses than one that silently permits. But a
security change that breaks working behaviour must be named in the deployment plan, not
discovered by a customer, which is why it is now in that document.

---

## What this report does not claim

- No production deployment occurred. No live URL was verified.
- The cross-replica rate-limit property was not exercised (no Redis available).
- The Docker image was not built; the packaging assumption is unchanged.
- The build task's integrated type check was not completed (memory limit above).

Owner actions implied by the above are listed in
[`PRODUCTION_ACCEPTANCE_REPORT.md`](./PRODUCTION_ACCEPTANCE_REPORT.md) §6.
