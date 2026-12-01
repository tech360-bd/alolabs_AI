# Production Deployment Report

**Repository:** `tech360-bd/alolabs_AI`
**Branch:** `arena/f2f5833e-alolabs-ai`
**Head at report time:** `c01c2cc`
**Target:** `alolabs.net`
**Date:** 2026-11-30

---

## 0. Headline

**No production deployment occurred.** Nothing was pushed to `main`, no pull request was
merged, and no code was sent to the production host.

This is not a scheduling omission. Three hard blockers, each independent of the others,
make a deployment from this environment impossible to perform *or* to verify:

| # | Blocker | Consequence |
|---|---|---|
| B1 | No production build artifact was produced here | Nothing verified to deploy |
| B2 | `alolabs.net` is unreachable from this sandbox | Health could not be verified even if deployed |
| B3 | Production SSH secrets and host pin are not present | The deploy job cannot run |

Per the standing instruction — *do not claim production is live until verified
externally* — this report documents what is ready, what is blocked, and the exact owner
actions required. It does not describe a deployment that did not happen.

---

## 1. What is ready to deploy

The branch is pushed and green on every gate that can run locally.

| Gate | Command | Result |
|---|---|---|
| Typecheck (app) | `node scripts/typecheck/run.mjs` | clean |
| Typecheck (tests) | `node scripts/typecheck/run.mjs --tests` | clean |
| ESLint (touched files) | `npx eslint <files>` | clean |
| Unit/integration suite | `npx vitest run` | 3119 pass / 9 fail / 15 skip |
| Route auth coverage | `validate-route-auth.mjs` | 572 files, 903 handlers, OK |
| Migration pairing | `check-migrations.mjs` | 23 forward / 20 rollback, OK |
| Compose consistency | `validate-compose.mjs` | port 3011 consistent, OK |
| Workflow security | `validate-workflow-security.mjs` | 48 pinned actions, OK |
| README count drift | `check-readme-counts.mjs` | 288 models / 572 routes, OK |
| Lockfile agreement | `check-lockfiles.mjs` | 91 deps in both, OK |

The 9 failing tests are one environmental cause (`better-sqlite3` native bindings absent),
present identically on the base commit `7a15a5f`. Attribution is in
[`SECURITY_REMEDIATION_REPORT.md`](../reviews/SECURITY_REMEDIATION_REPORT.md) §5.1.

---

## 2. Blocker B1 — no build artifact

`next build` **compiles successfully**:

```
✓ Compiled successfully in 7.0s
```

Then the Next-integrated TypeScript pass exhausts the heap:

```
FATAL ERROR: Ineffective mark-compacts near heap limit
Allocation failed - JavaScript heap out of memory
```

Environment: **3.9 GB RAM, 2 cores, no swap.** `--max-old-space-size=8192` does not
help; the kernel kills the process before V8 can use the heap.

**This is not a type error.** The repository's own runner reports clean for app and
tests, and covers all of `src/**`:

```
node scripts/typecheck/run.mjs        → EXIT 0
node scripts/typecheck/run.mjs --tests → EXIT 0
```

**Why it still blocks deployment.** A deployment must ship an artifact that was built
and, ideally, smoke-tested. Artifacts built under memory pressure that required an
unusual heap configuration are not something to ship to production on the first try —
if the build only completes at an elevated heap ceiling, the production build host needs
that ceiling too, and nobody has checked what the production host actually has. Shipping
an unverified artifact to `alolabs.net` would be exactly the kind of claim this report is
supposed to avoid.

**Owner action A1:** run the build on a host with ≥ 8 GB available and the heap ceiling
set explicitly, confirm `✓ Compiled successfully` *and* a completed type-check pass *and*
the presence of `.next/standalone/server.js`, then record the resulting commit SHA as the
deploy candidate.

---

## 3. Blocker B2 — the target is not reachable

```
$ curl -sS -o /dev/null -w "%{http_code}" https://alolabs.net
curl: (35) OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to alolabs.net:443
alolabs.net: 000

$ curl https://alolabs.net/api/health
api: 000
```

Outbound access from this sandbox is restricted to `github.com`,
`codeload.github.com`, `api.github.com`, `registry.npmjs.org`, `pypi.org`,
`files.pythonhosted.org`. `alolabs.net` is not on that list, so this is a sandbox
restriction rather than evidence that production is down.

It does mean, unambiguously, that **no health check of production was performed by me**,
and none can be from here. Any statement about the live site would be invented.

**Owner action A2:** after deployment, from a network with access, record:
`/api/health/live`, `/api/health/ready`, `/api/health/deep`, the HTTP status of `/`, and
the deployed commit SHA served by the app.

---

## 4. Blocker B3 — no production credentials

The deploy workflow requires four secrets plus a host fingerprint, none of which are
present in this environment, and I must not invent or request credentials:

`PRODUCTION_HOST`, `PRODUCTION_USER`, `PRODUCTION_PORT`, `PRODUCTION_SSH_KEY`,
`PRODUCTION_HOST_FINGERPRINT`.

The workflow is correctly hard to run by accident:

- `confirm_production_deploy` — required input, **default `false`**
- `migrations_approved` — required input, **default `false`**
- host fingerprint regex-checked in the deploy job itself
- refuses a pre-existing `/tmp/alo-deploy-*` staging path (symlink attack guard)
- `validate-production-secrets.sh` gate before any host contact

So no deployment can occur without a human supplying both confirmations *and* the
credentials. That is the intended design.

**Owner action A3:** confirm the five secrets exist in the `production` environment, then
run the workflow with both confirmations true.

---

## 5. Migration posture

This branch adds **two** paired migrations:

| Migration | Change | Destructive? |
|---|---|---|
| `20261130_quota_period_start` | `Entitlement.quotaPeriodStart DATETIME NULL` | No — additive, nullable |
| `20261130_agent_autonomy` | `Agent.autonomyLevel INT NULL DEFAULT 1`, `Agent.forbiddenActions TEXT NOT NULL DEFAULT '[]'` | No — additive |

Both are nullable/defaulted, so applying them to a live table does not rewrite rows and
does not require downtime. Both have rollback SQL. `check-migrations.mjs` confirms no
destructive DDL appears in any forward migration (23 forward / 20 rollback, all paired).

**Behavioural note requiring owner awareness — this is a real behaviour change.**
`autonomyLevel` defaults to **1 (observe)**, deliberately: a migration must not make
every pre-existing agent autonomous. But autonomy is now **enforced** on
`/api/v1/agents/execute`, so immediately after this deploy **every existing agent stops
being able to execute** until an administrator raises its level.

This is not theoretical. It was caught here by an existing integration test
(`phase3-auth-proxy-v1`) that began returning 403 for an agent it had previously been
able to execute — the test's fixture agent had no level, so it inherited observe. The
fixture was updated to declare a level, which is exactly the step every real tenant will
need.

**Therefore the rollout is not "deploy and watch".** Before enabling:
1. Export existing agents: `SELECT id, agentId, name, companyId FROM Agent;`
2. Decide the intended level per agent (or a blanket level per tenant).
3. Apply with `PUT /api/v1/agents/autonomy/:id`, which is audited.
4. Only then let execution traffic through.

Skipping this step does not corrupt data — it causes 403s, which are visible and
reversible — but it will look like an outage to anyone using agent execution. If
`ALO_QUOTA_MODE=enforce` is set at the same time, behaviour changes in two places at
once and diagnosis becomes harder. Recommended sequence in §6.

---

## 6. Recommended deployment sequence

Ordered so that each step is reversible and a failure is attributable to one change.

1. **Build on an adequate host** (A1). Record the SHA. Do not proceed without
   `.next/standalone/server.js`.
2. **Deploy with `ALO_QUOTA_MODE=off`** (the default). Quota code runs but refuses
   nothing, so this step changes no customer-visible behaviour.
3. **Apply the two migrations** with `migrations_approved: true`. Verify
   `prisma migrate status` reports both applied.
4. **Check health** (A2). `/api/health/ready` and `/api/health/deep`.
5. **Observe autonomy at level 1** for a short period. Expected: agents are observe-only.
   Raise specific agents to their intended level deliberately, via
   `PUT /api/v1/agents/autonomy/:id`, which is audited.
6. **Switch quota to `audit`** for at least one billing period. Enforcement stays off;
   `quota.would_exceed` events accumulate in `SecurityEvent`.
7. **Review the would-exceed events**, then decide whether to set `enforce`. This is the
   step that rejects traffic which succeeds today, which is why it is separate and last.

Steps 6–7 are the billing-safety path: the impact of enforcement is measurable from
real traffic before it becomes user-visible, and no price changes anywhere.

---

## 7. Rollback

Full procedure in [`ROLLBACK_RUNBOOK.md`](./ROLLBACK_RUNBOOK.md). Summary: a release
pointer plus the paired rollback SQL; both migrations are additive so rollback drops only
the columns they added. Rolling back the autonomy migration discards configured levels —
re-applying resets every agent to observe.

---

## 8. Status

| Item | Status |
|---|---|
| Branch pushed, all local gates green | **PASS** |
| Production build artifact | **BLOCKED** (B1) |
| Production deployment | **BLOCKED** (B3) |
| Live URL + health verification | **BLOCKED** (B2) |
| Migrations authored, paired, non-destructive | **PASS** |
| Rollback runbook | **PASS** |
| Deploy workflow hard to run accidentally | **PASS** |
| PR to `main` | **NOT STARTED** — awaiting owner direction on B1 so the PR proposes a deployable SHA |
