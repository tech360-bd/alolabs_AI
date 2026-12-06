# PR #108 — WP-1 and WP-3 evidence report

**Date:** 2026-12-04 · **Branch:** `arena/fe339399-alolabs-ai` · **Status:** changes are in the working tree, **not committed, not pushed**

This report is the evidence for the two work packages that follow the final security review
(`docs/reviews/2026-12-03-pr108-final-security-review.md`):

- **WP-1** — close the emergency-control bypasses F-01, F-02, F-03 and the hardening findings F-09, F-10, F-11.
- **WP-3** — remove the `cross-spawn` vulnerability from the `bun.lock` tree and keep the two lockfiles in agreement.

Nothing here has been committed or pushed. Section 12 lists what is still needed and the one decision that is yours.

---

## 1. Base, and the discrepancy between HEAD and the reviewed head

| | commit | date | meaning |
|---|---|---|---|
| Local `HEAD` | `2f724b1` | 2026-12-01 20:05 +0600 | merge of PR #105 — **older than the PR base** |
| PR #108 base | `99bfaf5` | 2026-12-04 00:28 +0600 | merge of PR #107 (`main`) |
| PR #108 head | `f2ea8e3` | 2026-12-03 20:46 UTC | the reviewed head, also `origin/arena/fe339399-alolabs-ai` |

The local branch has no PR #108 commits: it was created from `main` at `2f724b1`, which is behind the PR base.
The PR's content is present in the working tree as uncommitted changes. That was verified file by file against
`f2ea8e3` (now fetched, so the comparison is direct):

- **33 tracked files** differ from `f2ea8e3` — 31 are WP-1, 2 are WP-3 (`package.json`, `bun.lock`).
- **7 new files** are not in `f2ea8e3` — all WP-1.
- Every other path is **byte-identical** to `f2ea8e3` (the 80 remaining paths that `git diff` reports are untracked-in-HEAD artefacts and compare equal; nothing is missing).

So the working tree is exactly `f2ea8e3` + WP-1 + WP-3, while `git status` shows 114 modified and 33 untracked entries because the index is at the older `2f724b1`. A commit made here would have `2f724b1` as its parent, would carry the whole PR diff plus `main`'s newer files as changes, and could not be pushed to the PR branch without a merge or a force — neither of which was done.

---

## 2. Deliverables

| file | content | size |
|---|---|---|
| `docs/reviews/2026-12-04-pr108-wp1-emergency-controls.patch` | WP-1 against `f2ea8e3`: 38 files, +3,125 / −51, 7 new files | 3,946 lines · 174,777 bytes · sha256 `1e35f1ee436ae7c15cba0ba132d2b9c6445844549ee081559e511be449f4d3d1` |
| `docs/reviews/2026-12-04-pr108-wp3-cross-spawn.patch` | WP-3 against `f2ea8e3`: 2 files, +4 / −2 | 35 lines · 1,530 bytes · sha256 `db560ea4d887a4f13e0e5beabc5d761a921856d5570813c91c9c5f62c35c4eaf` |
| `docs/reviews/2026-12-04-pr108-wp1-wp3-evidence.md` | this report | |

Both patches were applied with `git apply -p1` to a pristine `git archive f2ea8e3` export; after applying, every touched file is byte-identical to the working tree. The patches were produced with a throw-away index and object directory, so the repository's index and object store were not modified.

---

## 3. F-01 — one emergency gate in the proxy (High)

**Change.** `src/proxy.ts` freezes every mutating `/api/**` request (POST, PUT, PATCH, DELETE) that is not exempt when a global stop or read-only mode is engaged, or when the control state cannot be read. The gate runs after credential verification, audience separation and rate limiting, so an unauthenticated caller still gets 401. It does not enforce the communication stop (route-aware, section 4). It fails closed: a gate that cannot be evaluated answers 503 `emergency_stop` / `state_unavailable` with `retry-after: 60`.

Exempt, by exact path: `/api/emergency`, `/api/emergency/action`, `/api/auth/login`, `/api/auth/sso`, `/api/auth/mfa/verify`, `/api/auth/mfa/resend`, `/api/auth/logout`, `/api/auth/sessions`, `/api/auth/password-change`, `/api/access-denied`, `/api/cron`; by pattern `/api/auth/oauth/<provider>` excluding `providers`.

**Evidence.** `__tests__/security/emergency-proxy-gate.test.ts` — **15 tests**, all passing: every mutating method refused during a stop while reads pass; read-only mode; legacy console keys; unreadable state; gate-not-evaluable; the communication stop is *not* enforced here; queue/GPU/paid/API-key controls are not enforced here; the exempt set exactly; neighbours of exempt routes refused; 401 before the gate; API-key callers and provider webhooks covered; page routes left to the CSRF check.

**Mutation.** P01–P16, 16 of 16 killed.

---

## 4. F-02 — outbound communication stop, and typed authorisation failures (High)

**Change.** The communication stop is now enforced on every outbound path the review found ungated:

| surface | file | gate |
|---|---|---|
| WhatsApp agent reply | `src/app/api/whatsapp/inbox/[id]/route.ts` | `emergencyMutationResponse(method, { kind: 'outbound' })` after authentication |
| manual dial | `src/app/api/voice/calls/route.ts` | same, before rate limit / idempotency / quota |
| v1 dial | `src/app/api/v1/voice/calls/route.ts` | `V1Error(503, 'EMERGENCY_STOP')` |
| every dial path | `src/lib/voice/call-service.ts` (`startCall`) | `assertHttpEmergency('POST', 'outbound')` before the session row |
| public contact form | `src/app/api/public/contact/route.ts` | mutating gate on the POST; outbound gate on the notification (lead still recorded) |
| password recovery | `src/app/api/auth/password-reset/route.ts` | mutating gate for both halves; outbound gate before a code is minted |
| tenant webhooks | `src/lib/webhooks/dispatcher.ts` | refused and logged as a failed delivery (`attempts: 0`) |
| operator push | `src/lib/notifications/operator.ts` | suppressed, recorded as `lastError`, recoverable through `retryFailedDeliveries` |
| httpSMS | `src/lib/integrations/connectors/messaging/httpsms.ts` | refused inside `runConnectorOp` → `{ ok: false, httpStatus: 503 }` |

Both wrappers map a service-layer refusal to the canonical 503 (`src/lib/voice/api-helpers.ts`, `src/lib/v1.ts`).

Separately, the `api-auth` guards now throw `ApiAuthError` (`status` 401/403 + a code) instead of a bare `Error('Unauthorized' | 'Forbidden')`, with `apiAuthErrorResponse()` for wrappers. The legacy messages are unchanged, so the ~260 routes that compare strings keep working; `withCompany` now answers 403 "no company is linked to this session" instead of 401.

**Evidence.** `__tests__/security/emergency-communication-stop.test.ts` — **26 tests** against a real SQLite database and the production loader (real route handlers, services and a real socket server; only the network and the mail transport are faked). `__tests__/unit/lib/api-auth-typed-errors.test.ts` — **19 tests** (every guard's status, code and message; `apiAuthErrorResponse` returning `null` for non-auth errors; the `withCompany` mapping including a genuine server error staying 500).

**Mutation.** C01–C19 and A01–A07, 26 of 26 killed.

---

## 5. F-03 — queue-service socket enqueue (High)

**Change.** `mini-services/queue-service/index.ts` calls `assertDispatchAllowed(jobType.trim())` before it writes the `queueItem` row and answers `job:error { error: 'QUEUE_STOPPED' }` on refusal. An unreadable emergency state closes the gate as well.

**Evidence.** Four socket tests in `emergency-communication-stop.test.ts`: accepted while queues run; refused while queues are stopped; GPU-class work refused while GPU jobs are stopped (including a padded job type, which is stored trimmed); refused while the state is unreadable; an unauthenticated socket is refused regardless. After every refusal the test fails if a `job:queued` broadcast arrives and re-counts the rows.

**Mutation.** Q01–Q03, 3 of 3 killed.

---

## 6. F-09 — a control change is one transaction

**Change.** `setEmergencyControl` and `setAllEmergencyControls` each run `applyEmergencyControl` inside `db.$transaction` (`maxWait` 10 s, `timeout` 30 s). Every write — intent audit event, both flag rows, the activity row, the side effects and the outcome event — goes through the transaction client; the state cache is reset only after the commit. `writeAuditEvent` accepts an optional `client` for this.

**Evidence.** `__tests__/security/emergency-controls.test.ts` — **20 tests**. Two rollback tests: a database-level trigger aborts the third control's activity row and nothing is committed (no flag, no audit event, no activity row, the session stays valid, the state loader still reports all-clear); and a failure on the *last* control (the clock read) rolls back the seven controls that had already finished.

**Mutation.** E01, E02, E03 killed.

**Limit of the evidence.** On SQLite the shared client and the transaction client share one connection, so a write that escapes the transaction still rolls back and the integration tests cannot show the difference. On MySQL they are different connections. The choice of client is therefore pinned directly by `__tests__/unit/lib/audit-events-client.test.ts` (3 tests), which is what kills E03.

---

## 7. F-10 — one clock for the revocation floor

**Change.** New `src/lib/governance/database-time.ts`: `databaseNowMs(client = db)` reads the database server's clock in milliseconds (`UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000` on MySQL/MariaDB, `julianday('now')` scaled on SQLite), refuses any other provider, and throws `DatabaseClockError` on a failed query or an unusable value — never falling back to `Date.now()`. `revokeAllSessions` reads the floor first and fails 500 `DATABASE_CLOCK_UNAVAILABLE` with nothing written if it cannot. `createSessionToken` stamps `createdAt` from the same clock; `lastUsedAt` and `expiresAt` stay on the application clock, which is what verifies them.

**Evidence.** `__tests__/unit/lib/governance/database-time.test.ts` — **17 tests** (statement and unit for both engines, BIGINT as bigint and as string, unset URL treated as SQLite, unsupported and unknown providers refused without querying, query failure, eight unusable values). Three tests in `emergency-controls.test.ts`: a session created while the application clock is an hour ahead is stamped with the database clock; a floor written while the application clock is an hour behind revokes the older session and spares a newer one; an unreadable clock writes nothing.

**Mutation.** E04–E06 and D01–D06, 9 of 9 killed.

---

## 8. F-11 — cron pause policy and its audit trail

**Change.** `src/lib/cron-jobs.ts`: `MAINTENANCE_JOB_NAMES` (`health-check`, `session-cleanup`, `notification-cleanup`, `usage-aggregation`, `temporary-agent-cleanup`) keeps the maintenance jobs running during a stop; `weekly-model-discovery` and any unregistered job stay paused. Every refusal — manual and scheduled — writes an `emergency.cron_skipped` audit event with the job, the trigger and the reason. The audit is best effort: a failed audit write never turns a skip into a run.

**Evidence.** `src/__tests__/lib/cron-jobs.test.ts` — **34 tests**, including the allowlist, the work jobs, both audit paths, the audit payload, and a failed audit write leaving the job skipped.

**Mutation.** K01–K11, 11 of 11 killed.

---

## 9. WP-3 — `cross-spawn` override and both lockfiles

**Change.** `package.json` gains `"cross-spawn": "^7.1.2"` in `overrides`; `bun.lock` was regenerated with bun 1.3.4 (`bun install --lockfile-only`) and now resolves `cross-spawn@7.1.2` instead of `7.0.6`. `package-lock.json` is **unchanged**: npm already resolved 7.1.2, the override is satisfied, and `npm install --package-lock-only` produces a byte-identical file.

**Evidence.**

| check | before (PR head lock) | after (WP-3) |
|---|---|---|
| `bun audit` | exit 1 — `cross-spawn >=7.0.0 <7.1.0`, `eslint › cross-spawn`, **critical** GHSA-ghv9-86vm-4v8m and **high** GHSA-m6qr-m48x-3xhh, "2 vulnerabilities (1 critical, 1 high)" | exit 0 — "No vulnerabilities found" |
| `npm audit --json` | 0 | 0 (918 dependencies) |
| `npm ls cross-spawn` | `eslint@9.39.5 → cross-spawn@7.1.2` | `cross-spawn@7.1.2 overridden` |
| `node scripts/check-lockfiles.mjs` | 7 version-set divergences, including `cross-spawn: npm{7.1.2} bun{7.0.6}` | 6 divergences, `cross-spawn` gone; exit 0 |
| `npm ci --ignore-scripts --dry-run` | — | exit 0 with the unchanged lockfile |
| `bun install --frozen-lockfile --dry-run` | — | exit 0 |

The `bun.lock` diff is two lines: the `overrides` entry and the `cross-spawn` resolution. bun 1.3.4 was obtained from the npm registry (`@oven/bun-linux-x64@1.3.4`) because the GitHub release download is blocked in this environment; that does not affect the lockfile content.

---

## 10. Verification on the final tree

Run on the final working tree (after every edit in this report):

| check | result |
|---|---|
| `npx vitest run` | **exit 0** — 304 files (302 passed, 2 skipped), 3,367 tests: 3,349 passed, 0 failed, 18 pending; 259 s |
| `npm run lint` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npm run typecheck:tests` | exit 0 |

The full suite caught two suites that mock `@/lib/db` and call the real `createSessionToken` without `$queryRawUnsafe` (`src/__tests__/lib/session-manager.test.ts`, `__tests__/unit/lib/security/session-manager.test.ts`; 15 tests). Both mocks were updated, as the four earlier ones had been.

---

## 11. Mutation re-verification

**Method.** Each mutant is one exact string replacement in one file of an isolated copy of the working tree (`/tmp/mutrun`, byte-identical to the tree, hard-linked `node_modules`); the mutant's targeted test files run and a non-zero exit is a kill. Every file is restored after its mutant. 68 mutants across the WP-1 code: proxy gate (16), outbound gates and typed auth (26), queue socket (3), transaction (3), database clock (9), cron (11).

**Result: 68 killed, 0 survived, 0 pattern errors.**

The first pass was 58 killed / 10 survived. Every survivor was either a real test gap or an equivalent mutant, and each was closed:

| survivor | finding | fix |
|---|---|---|
| P06 | gate failure path (import/evaluation throws) had no test | new test "fails closed when the gate itself cannot be evaluated" |
| P08, P09 | `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff` on a refusal were not asserted | header assertions on every refusal |
| P05 | gate also ran for reads — equivalent until the new test made the read path observable | killed by the same test |
| C10 | password *rotation* with a valid code during a stop was only covered on the "mint a code" path | new test for the second half of the endpoint |
| C18, C19 | wrapper mapping of a service-layer `EmergencyStopError` was never reached (the route-level check answers first) | new tests driving both wrappers with the service throwing |
| Q02 | a padded GPU job type (`' gpu.render '`) was stored trimmed but classified untrimmed | new case in the GPU socket test |
| Q03 | the "no row was created" assertion raced the handler | wait for a `job:queued` broadcast and fail if one arrives |
| E03 | `writeAuditEvent` ignoring its `client` is invisible on SQLite | new unit test pinning the client |

Two new unit suites were written before the run because the modules had no direct test at all: `api-auth-typed-errors.test.ts` (typed guards) and `governance/database-time.test.ts` (the clock). A second stop-all rollback test (failure on the last control) was added for the same reason.

---

## 12. Not verified, residual risks, and the decision that is yours

**Not verified**

- Production and staging. `https://alolabs.net` was unreachable from this environment (TLS handshake failure) and SSH was refused; the 24 staging scenarios in the review have not been run.
- MySQL behaviour of the transactional control change. The rollback is proven on SQLite; on MySQL the audit-write atomicity rests on the unit test in section 6, not on an integration test.
- The `dependency-audit` workflow artifacts and the Dependabot / secret-scanning / code-scanning alerts (the API returns 403 for this token).
- A production build (`npm run build`) was not run after these changes.

**Residual**

- `.github/workflows/security-scan.yml:55` pipes `bun audit` into `tee` without `pipefail`, so the audit's exit code is lost. WP-3 fixes what the audit finds; it does not fix the pipeline. That is outside the two work packages and was left alone.
- The six remaining lockfile divergences reported by `check-lockfiles.mjs` (`@emnapi/*`, `@napi-rs/wasm-runtime`, `@tybys/wasm-util`, `typescript`) are pre-existing and non-blocking.
- The review's K.2 figure (28 missing documentation paths) versus the pass-2 scan (32) is still unreconciled.
- The emergency gate's exemption list is exact-match by design; a new auth or control-plane route must be added to it deliberately.

**Decision**

The working tree is not committed. Because the local branch is behind the PR base (section 1), the clean way to land this on PR #108 is to apply the two patches on top of `f2ea8e3` in a checkout of the PR branch, commit, and push — a single stacked commit of 40 files. Committing the working tree as it stands would produce a commit parented at `2f724b1` that cannot be pushed without a merge or a force. Nothing was committed, merged, rebased or force-pushed; tell me which route you want and I will do only that.
