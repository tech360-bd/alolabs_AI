# PR #108 — WP-1 + WP-3 Requirement Traceability Matrix

**Document status:** final (post-execution). The pre-execution snapshot written in Pass 1, before any mutation was executed, is preserved at `artifacts/verification/pr108-wp1-wp3/pass1/03-traceability-pre-execution.md`; the difference between the two is exactly the Evidence and Status columns.

| Item | Value |
|---|---|
| Repository | `tech360-bd/alolabs_AI` |
| Working branch | `arena/fe339399-alolabs-ai` (HEAD `2f724b1cd697072366ea77c8588a233380212e0a`, unchanged) |
| WP-1 patch base | PR #108 head `f2ea8e31b068222e8ed0cdb64862dfb584991272` |
| WP-3 patch base | `main` `99bfaf53e254a51b75def9881f2c4e6d4c6455bd` |
| Source review | `docs/reviews/2026-12-03-pr108-final-security-review.md` (675 lines, sections A–M) |
| Prior evidence | `docs/reviews/2026-12-04-pr108-wp1-wp3-evidence.md` |
| Final report | `docs/reviews/pr108-wp1-wp3-final-implementation-report.md` |

## 0. Provenance and method

The requirements below are the master execution specification for this task as recorded for the session (Parts 0–18) together with the standing constraints. The verbatim specification text is not stored in the repository, so each requirement is stated in the words of the recorded requirement and no part numbers are invented. Where the recorded requirement is a summary, the summary is the requirement.

Three passes were executed and recorded independently:

| Pass | Purpose | Changed source? | Output |
|---|---|---|---|
| 1 | Requirements, traceability, mutation definitions, pre-execution state | No | `artifacts/verification/pr108-wp1-wp3/pass1/` (`01-identity.txt`, `02-mutation-targets-sha256.txt`, `03-traceability-pre-execution.md`) |
| 2 | Regression coverage for the Pass-2 survivors, executed mutations, patch generation | No (the regression tests were already in the working tree; every mutant was killed by the test written for it) | `docs/reviews/pr108-wp1-mutation-verification.md`, `artifacts/patches/`, `artifacts/verification/pr108-wp1-wp3/pass2/` |
| 3 | Independent verification of the final tree: tests, lint, type checks, production build, audits, patch application, final state | No | `docs/reviews/pr108-wp1-wp3-final-implementation-report.md`, `artifacts/verification/pr108-wp1-wp3/pass3/` |

Pass 3 re-ran every verification command from the final tree and did not reuse Pass 2 output.

## 1. Status vocabulary

Only these values are used.

| Kind | Values |
|---|---|
| Requirement | `PASS`, `BLOCKED`, `FAIL`, `NOT_VERIFIED` |
| Mutation | `KILLED`, `SURVIVED`, `EQUIVALENT`, `NOT_EXECUTED`, `BLOCKED` |
| Finding remediation | `FIXED_AND_VERIFIED`, `PARTIALLY_FIXED`, `BLOCKED` |
| Release gate | `BLOCKED` unless every condition is independently satisfied |

`PASS` on a requirement means the requirement is satisfied for the local, reviewable change. It does not mean the change is landed, and it does not mean production or staging behaviour is verified; those are separate conditions in §9.

## 2. Operating constraints

| ID | Requirement | How it was honoured | Evidence | Status |
|---|---|---|---|---|
| R-01 | No questions during execution; blocked items are recorded as blocked, not fabricated | No `ask_user` call; blocked items are listed in §9 | E-01 | PASS |
| R-02 | No commit, push, branch, PR, merge, deploy, secret rotation or live-infrastructure change | HEAD is still `2f724b1`; index empty; one worktree; no stash; no new branch | E-02 | PASS |
| R-03 | No deletion of untracked files, no `git clean`, `git reset --hard`, force-checkout, rebase or history rewrite | Mutants were applied in a disposable copy under `/tmp`; the seven targets have the same sha256 before and after; the untracked files that existed before the task are present | E-03 | PASS |
| R-04 | Existing architecture preserved: no duplicate authorization helpers or registries; `requireOwner()` (see note), Super Admin separation, public WebChat separation, zero-spend/local-first routing, queue/worker contracts, audit and approval rules kept | The eight shared authorization helpers have exactly one definition each in the working tree and in `f2ea8e3`; the WP-1 patch adds one source file (`governance/database-time.ts`) and six test files; no file under `src/lib/ai-router` and no WebChat file is touched | E-04 | PASS |
| R-05 | No `\|\| true`, no skipped failing tests, no weakened assertions, no mocked-away authorization logic | Every command's real exit code is recorded; the mutation runner classifies on the real exit code and requires a failed assertion for a kill | E-05 | PASS |
| R-06 | Every claim carries a command, working directory, exit code and artifact path | §10 | — | PASS |
| R-07 | Statuses restricted to the enumerations in §1 | This document and the two reports | — | PASS |
| R-08 | The release gate stays `BLOCKED` unless every condition is independently satisfied | §9: gate `BLOCKED` | E-06 | PASS |

Note on R-04: the standing constraint names `requireOwner()`. No symbol of that name exists in `src` or `mini-services`, in the working tree or in `f2ea8e3` (0 matches in both). The owner-only check for emergency controls is `assertOwner` in `src/lib/governance/emergency.ts:196`; it is unchanged in kind and is still called by both the single-control and the bulk path.

## 3. WP-1 functional requirements

| ID | Review finding | Requirement | Implementation (working tree) | Tests | Evidence | Status |
|---|---|---|---|---|---|---|
| R-10 | F-01 | A global stop, read-only mode and an unreadable state refuse mutating `/api/**` requests before the handler runs; reads are still served | `src/proxy.ts` (`isEmergencyExemptApiRoute`), `src/lib/governance/http.ts` (`evaluateHttpEmergency`, `emergencyHttpResponse`) | `__tests__/security/emergency-proxy-gate.test.ts` (15 tests) | E-07 | PASS |
| R-11 | F-02 | The communication stop cannot be bypassed by authenticated callers on the nine outbound paths | `src/app/api/whatsapp/inbox/[id]/route.ts`, `src/app/api/voice/calls/route.ts`, `src/app/api/v1/voice/calls/route.ts`, `src/app/api/public/contact/route.ts`, `src/app/api/auth/password-reset/route.ts`, `src/lib/webhooks/dispatcher.ts`, `src/lib/notifications/operator.ts`, `src/lib/integrations/connectors/messaging/httpsms.ts`, `src/lib/voice/call-service.ts`, `src/lib/voice/api-helpers.ts`, `src/lib/v1.ts` | `emergency-communication-stop.test.ts` (26), `emergency-campaigns.test.ts` (7), `voice-campaigns.test.ts` (9) | E-07 | PASS |
| R-12 | F-03 | The queue-service socket cannot enqueue while queues (or GPU jobs) are stopped | `mini-services/queue-service/index.ts` (`assertDispatchAllowed(jobType.trim())` before `db.queueItem.create`; `job:error` with `QUEUE_STOPPED`) | `emergency-communication-stop.test.ts` (socket enqueue) | E-07 | PASS |
| R-13 | F-09 | "Stop all" and single-control changes are transactional; a failure leaves no mixed state | `src/lib/governance/emergency.ts` (`applyEmergencyControl`, `db.$transaction` with `maxWait` 10 s / `timeout` 30 s, cache reset after commit) | `emergency-controls.test.ts` (20; "stop all is one transaction") | E-07 | PASS |
| R-14 | F-10 | The session revocation floor uses the database clock on both sides | `src/lib/governance/database-time.ts` (new), `src/lib/auth.ts` | `governance/database-time.test.ts` (17), `emergency-controls.test.ts` ("the revocation floor uses the database clock"), session suites | E-07 | PASS |
| R-15 | F-11 | A stop pauses only non-maintenance cron jobs and records an audit event per skip | `src/lib/cron-jobs.ts` (`MAINTENANCE_JOB_NAMES`, `isMaintenanceJob`, `emergencyPauseReason`, `auditEmergencySkip`) | `src/__tests__/lib/cron-jobs.test.ts` (34) | E-07 | PASS |
| R-16 | — | API authentication failures are typed and mapped to canonical responses | `src/lib/api-auth.ts` (`ApiAuthError`, `apiAuthErrorResponse`) | `api-auth-typed-errors.test.ts` (19) | E-07 | PASS |
| R-17 | — | Audit writes use the caller's transaction client when one is supplied | `src/lib/audit-events.ts` (`input.client ?? db`) | `audit-events-client.test.ts` (3) | E-07 | PASS |
| R-18 | — | Regression tests exist for the eleven Pass-2 mutation survivors and the mutations are executed | §4 | E-08 | PASS |
| R-19 | — | M06 equivalence is determined by execution and argument, not by assertion | §5 | E-08 | PASS |

## 4. Pass-2 survivor regression requirements

Each mutant is one textual substitution in one source file of the working tree. The mutation was applied in a disposable copy; the regression suites are the three files that hold the tests (50 tests).

| ID | Mutant | Substitution | Target | Regression test that failed | Mutation result | Evidence | Status |
|---|---|---|---|---|---|---|---|
| R-20 | M02 | `return record.enabled === true \|\| record.active === true;` → `return record.enabled === true;` | `emergency-state.ts:116` | `emergency-state-loader.test.ts` → "honours a legacy {active: true} row written by the older console" | KILLED (3 failed, exit 1) | E-08 | PASS |
| R-21 | M04 | `const STATE_CACHE_TTL_MS = 5_000;` → `= 600_000;` | `emergency-state.ts:30` | "trusts a successful read for 5 seconds, then reads again" | KILLED (1 failed, exit 1) | E-08 | PASS |
| R-22 | M05 | `const UNAVAILABLE_CACHE_TTL_MS = 1_000;` → `= 600_000;` | `emergency-state.ts:31` | "retries an unreadable state after 1 second instead of caching the failure" | KILLED (1 failed, exit 1) | E-08 | PASS |
| R-23 | M23 | `if (!gate.open) return [];` → `if (false) return [];` | `job-queue.ts:504` | `emergency-enforcement.test.ts` → "claims nothing while queues are stopped, and runs the same row once the stop is lifted" | KILLED (2 failed, exit 1) | E-08 | PASS |
| R-24 | M25 | `const jobs = gate.gpuOpen ? candidates : candidates.filter(…);` → `const jobs = candidates;` | `job-queue.ts:536` | "leaves GPU-class work queued while GPU jobs are stopped and runs ordinary work" | KILLED (1 failed, exit 1) | E-08 | PASS |
| R-25 | M29 | `if (!state) return;` → `if (!state) { this.emergencyPaidCeiling = false; this.emergencyGlobalStop = false; return; }` | `router.ts:268` | "keeps the paid ceiling closed and the last stop posture until a read succeeds" | KILLED (1 failed, exit 1) | E-08 | PASS |
| R-26 | M33b | the bulk lift-reason check is removed from `setAllEmergencyControls` | `emergency.ts:505–511` | `emergency-controls.test.ts` → "refuses to lift every control without a reason, and writes nothing" | KILLED (1 failed, exit 1) | E-08 | PASS |
| R-27 | M40 | `if (await apiKeyBlockReason()) { return null; }` is removed | `api-gateway.ts:83` | `emergency-enforcement.test.ts` → "the gateway and the principal resolver refuse a valid key while keys are blocked" | KILLED (2 failed, exit 1) | E-08 | PASS |
| R-28 | M41 | `const blocked = await apiKeyBlockReason(); if (blocked) {` → `await apiKeyBlockReason(); if (false) {` | `principal.ts:414` | same test | KILLED (2 failed, exit 1) | E-08 | PASS |
| R-29 | M49 | `emergency.source === 'unavailable' \|\|` is removed | `self-healing/index.ts:223` | "recovers nothing while the emergency state cannot be read" | KILLED (1 failed, exit 1) | E-08 | PASS |
| R-30 | M50 | `emergency.globalStop \|\|` is removed | `self-healing/index.ts:224` | "recovers nothing while a global stop is the only control engaged" | KILLED (1 failed, exit 1) | E-08 | PASS |

Which of the mutated files WP-1 changed (blob comparison with `f2ea8e3`):

| File | Blob in `f2ea8e3` | Working tree | Conclusion |
|---|---|---|---|
| `src/lib/governance/emergency-state.ts` | `26323c1ab6be` | `26323c1ab6be` | identical; M02, M04, M05, M06 mutate PR-head code |
| `src/lib/governance/emergency.ts` | `98f20a4e5a72` | `b42855b98f99` | WP-1 modified (+114/−32); M33b mutates the bulk-path check |
| `src/lib/job-queue.ts`, `src/lib/ai-router/router.ts`, `src/lib/api-gateway.ts`, `src/lib/platform/principal.ts`, `src/lib/self-healing/index.ts` | — | — | identical to `f2ea8e3` |

## 5. M06 equivalence

| ID | Variant | Substitution | Result | Evidence | Status |
|---|---|---|---|---|---|
| R-31a | M06a — as tabled ("never read") | `sessionsRevokedAt: readTimestamp(byKey.get(SESSION_REVOCATION_KEY)),` → `sessionsRevokedAt: null,` | KILLED by four tests in `emergency-controls.test.ts` (exit 1). The tabled mutation is not equivalent under the WP-1 suite. | E-08 | PASS |
| R-31b | M06b — shared-constant rename | `export const SESSION_REVOCATION_KEY = 'emergency_sessions_revoked_at';` → `'emergency_sessions_revoked_at_renamed';` | SURVIVED the regression suites (50/50) and the full suite (3,349 passed, 18 skipped, 0 failed; exit 0). Classified **EQUIVALENT** for a fresh database; not equivalent for a database that already holds a floor row under the old key, so a rename is a data migration. | E-08 | PASS |
| R-31c | M06c — reader-only rename | `byKey.get(SESSION_REVOCATION_KEY)` → `byKey.get('emergency_sessions_revoked_at_renamed')` | KILLED by the same four tests (exit 1). The shared constant, and only the shared constant, accounts for the equivalence. | E-08 | PASS |

## 6. WP-3 requirements

| ID | Review finding | Requirement | Implementation | Evidence | Status |
|---|---|---|---|---|---|
| R-40 | F-05 | `cross-spawn` is overridden to a patched version | `package.json` (`overrides`: `"cross-spawn": "^7.1.2"`), `bun.lock` (7.1.2) | E-09, E-10 | PASS |
| R-41 | F-05 | `bun audit` (bun 1.3.4, `bun.lock`) exits 0 | "No vulnerabilities found" | E-09 | PASS |
| R-42 | F-05 | `npm audit --json` reports no vulnerabilities for the installed tree | 0 of 918 dependencies (339 prod, 541 dev, 147 optional) | E-09 | PASS |
| R-43 | F-05 | The installed `cross-spawn` is the overridden 7.1.2 | `eslint@9.39.5 → cross-spawn@7.1.2 overridden` | E-09 | PASS |
| R-44 | F-14 | `package-lock.json` is not part of WP-3; it stays byte-identical to `main` and to the PR head | equal to `origin/main:package-lock.json` (`789fa8b06ca6`); unchanged by the patch on a clean export of `main` | E-10 | PASS |
| R-45 | — | WP-3 is an independent patch whose base is `main` `99bfaf5…`, with exact base SHA and application commands, and it applies cleanly to a clean export of that base | `artifacts/patches/wp-3-cross-spawn-dependency-fix.patch` (35 lines, 2 files, +4/−2), `artifacts/patches/README.md`; `git apply --check -p1` and `git apply -p1` both exit 0 on `git archive origin/main` | E-10 | PASS |
| R-46 | F-14 | Lockfile divergence is reported, not silently reconciled | `scripts/check-lockfiles.mjs` exit 0: 3 packages resolve only via bun; 6 version-set divergences, including `typescript: npm{5.9.3} bun{5.9.3,7.0.2}` | E-11 | PASS (reported); F-14 itself remains open |

## 7. Verification requirements

| ID | Requirement | Command (cwd `/home/user/alolabs_AI`) | Result | Evidence | Status |
|---|---|---|---|---|---|
| R-50 | Full test suite passes | `npm test` | exit 0; 304 files (302 passed, 2 skipped); 3,367 tests, 3,349 passed, 18 skipped, 0 failed; 372.37 s | E-12 | PASS |
| R-51 | Lint passes | `npm run lint` | exit 0; no findings | E-13 | PASS |
| R-52 | Type check passes | `npm run typecheck` | exit 0 | E-14 | PASS |
| R-53 | Test type check passes | `npm run typecheck:tests` | exit 0 | E-15 | PASS |
| R-54 | Production build is executed and its outcome recorded | `npm run build` | exit 0; typecheck, `next build` compile (50 s), `next build` generate (442 pages), standalone packaging, mini-services bundle, standalone verification (12,269 files) | E-16 | PASS |
| R-55 | WP-1 patch applies to a clean export of `f2ea8e3` and reproduces the working tree | `git apply --check -p1`; `git apply -p1`; per-file sha256 comparison | exit 0; 38 changed paths = 38 declared; all 38 match the working tree; WP-1 + WP-3 together match the working tree on 2,896 paths | E-17 | PASS |
| R-56 | The eleven survivor mutations and the three M06 variants are executed against the regression suites | `python3 /tmp/wp1-pass2-mut-runner.py` (cwd `/tmp/wp1-pass2`) | exit 0; 13 KILLED, 1 SURVIVED (M06b, then full suite exit 0); all targets restored | E-08 | PASS |

## 8. Artifact requirements

| ID | Required path | Content | Evidence | Status |
|---|---|---|---|---|
| R-60 | `artifacts/patches/wp-1-security-remediation.patch` | WP-1 against `f2ea8e3`; 3,946 lines; sha256 `1e35f1ee…d3d1` | E-17 | PASS |
| R-61 | `artifacts/patches/wp-3-cross-spawn-dependency-fix.patch` | WP-3 against `main` `99bfaf5`; 35 lines; sha256 `db560ea4…c4eaf` | E-10 | PASS |
| R-62 | `docs/reviews/pr108-wp1-wp3-requirement-traceability.md` | This matrix | — | PASS |
| R-63 | `docs/reviews/pr108-wp1-mutation-verification.md` | Mutation definitions, method, per-mutant results, M06 determination | E-08 | PASS |
| R-64 | `docs/reviews/pr108-wp1-wp3-final-implementation-report.md` | Three-pass report with final statuses | — | PASS |
| R-65 | `artifacts/verification/pr108-wp1-wp3/` | 63 files, 1.9 MB: `pass1/` (3), `pass2/` (38), `pass3/` (15), baseline `00-*` (7) | E-02 | PASS |

## 9. Release-gate conditions (PR #108)

The release gate is `BLOCKED` unless every condition is independently satisfied. These conditions are outside WP-1/WP-3 and are not changed by this task.

| ID | Condition | Why it is not satisfied | Status |
|---|---|---|---|
| G-01 | F-01, F-02, F-03 remediated and verified in production configuration | WP-1 is verified locally only; production and staging verification are not authorised | NOT_VERIFIED |
| G-02 | Dependency Audit green on the PR head | WP-3 is prepared as a patch and is not committed to the PR branch or to `main` | BLOCKED |
| G-03 | `main` protected with required checks and one reviewer (F-04) | Owner action on GitHub; not authorised here | BLOCKED |
| G-04 | Production read-only verification (review G.1–G.3) | Not authorised | NOT_VERIFIED |
| G-05 | Staging acceptance plan S01–S24 (review H) | Not authorised | NOT_VERIFIED |
| G-06 | Exposure incident decisions J1–J4 (review E; F-06–F-08, F-13, F-15) | Owner decisions pending | BLOCKED |
| G-07 | Dependabot, secret scanning and code scanning enabled | API returns 403 for this token | BLOCKED |
| G-08 | CI `Security Scan` step fails on a non-zero `bun audit` (`security-scan.yml:55` pipes into `tee` without `pipefail`) | Outside WP-1/WP-3 scope; left unchanged | BLOCKED |

**Release gate: `BLOCKED`.**

## 10. Evidence index

Every row is a command that was executed, the directory it ran in, its exit code and the artifact that holds its output. "E-01" has no command by nature.

| ID | Command | cwd | Exit | Artifact |
|---|---|---|---|---|
| E-01 | (no `ask_user` call was made) | — | — | — |
| E-02 | `git rev-parse HEAD`; `git status --short`; `git diff --cached --stat`; `git worktree list`; `git stash list`; `git branch --list`; `sha256sum` of deliverables; `find artifacts -type f` | `/home/user/alolabs_AI` | 0 | `artifacts/verification/pr108-wp1-wp3/pass3/11-final-state.log` (Pass 1 capture: `pass1/01-identity.txt`) |
| E-03 | `sha256sum` of the seven mutation targets (before); `bash /tmp/wp1-pass2-copy.sh`; `sha256sum -c` against the Pass 1 list (after Pass 2); runner assertion `ALL_TARGETS_PRISTINE=True` | `/home/user/alolabs_AI`, `/tmp/wp1-pass2/workspace` | 0 | `pass1/02-mutation-targets-sha256.txt`, `pass2/mutation-results.json`, `pass3/11-final-state.log` |
| E-04 | `grep -rnE "export (async )?(function\|const) <name>" src mini-services` and `git grep … f2ea8e3` for eight helpers; `grep -n "function assertOwner"`; `grep -c` over the WP-1 patch | `/home/user/alolabs_AI` | 0 | `pass3/12-architecture-check.txt` |
| E-05 | `python3 /tmp/wp1-pass2-mut-runner.py` (classification on real exit codes; a kill requires a failed assertion) | `/tmp/wp1-pass2` | 0 | `pass2/mutation-runner.py`, `pass2/runner.log`, `pass2/mutation-results.json` |
| E-06 | Release-gate table (§9) and the final report | — | — | `docs/reviews/pr108-wp1-wp3-final-implementation-report.md` |
| E-07 | `npm test` (per-suite lines extracted for the WP-1 and security suites) | `/home/user/alolabs_AI` | 0 | `pass3/01-vitest.log`, `pass3/13-security-suites.txt` |
| E-08 | `node node_modules/vitest/vitest.mjs run <3 regression suites> --reporter=default --reporter=json --outputFile.json=…` per mutant; `node node_modules/vitest/vitest.mjs run` for M06b | `/tmp/wp1-pass2/workspace` | 1 for each killed mutant; 0 for M06b (targeted and full) | `pass2/mutant-<ID>.log`, `pass2/mutant-<ID>.json`, `pass2/mutant-M06b-full.log`, `pass2/mutant-M06b-full.json`, `pass2/mutation-results.json`, `pass2/control.log` |
| E-09 | `/tmp/bunpkg/package/bin/bun audit`; `npm audit --json`; `npm ls cross-spawn` | `/home/user/alolabs_AI` | 0; 0; 0 | `pass3/06-bun-audit.log`, `pass3/07-npm-audit.log`, `pass3/08-npm-ls-cross-spawn.log` |
| E-10 | `git archive origin/main \| tar -x -C …`; `git apply --check -p1`; `git apply -p1`; tree comparison | `/home/user/alolabs_AI`, `/tmp/wp1-verify/wp3` | 0 | `pass3/10-patch-apply.log` |
| E-11 | `node scripts/check-lockfiles.mjs` | `/home/user/alolabs_AI` | 0 | `pass3/09-check-lockfiles.log` |
| E-12 | `npm test` | `/home/user/alolabs_AI` | 0 | `pass3/01-vitest.log` |
| E-13 | `npm run lint` | `/home/user/alolabs_AI` | 0 | `pass3/02-lint.log` |
| E-14 | `npm run typecheck` | `/home/user/alolabs_AI` | 0 | `pass3/03-typecheck.log` |
| E-15 | `npm run typecheck:tests` | `/home/user/alolabs_AI` | 0 | `pass3/04-typecheck-tests.log` |
| E-16 | `npm run build` | `/home/user/alolabs_AI` | 0 | `pass3/05-build.log` |
| E-17 | `git archive f2ea8e3 \| tar -x -C …`; `git apply --check -p1`; `git apply -p1`; per-file sha256 comparison against the working tree | `/home/user/alolabs_AI`, `/tmp/wp1-verify/wp1`, `/tmp/wp1-verify/both` | 0 | `pass3/10-patch-apply.log` |
