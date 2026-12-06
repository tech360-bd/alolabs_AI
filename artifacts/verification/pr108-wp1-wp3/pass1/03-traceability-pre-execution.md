# PR #108 — WP-1 + WP-3 Requirement Traceability Matrix

**Document status:** Pass 1 output (pre-execution snapshot). Evidence and final statuses are written after Pass 2 and Pass 3; the snapshot of this file as it stood before any Pass 2 execution is preserved at `artifacts/verification/pr108-wp1-wp3/pass1/03-traceability-pre-execution.md`.

| Item | Value |
|---|---|
| Repository | `tech360-bd/alolabs_AI` |
| Working branch | `arena/fe339399-alolabs-ai` (HEAD `2f724b1cd697072366ea77c8588a233380212e0a`) |
| WP-1 patch base | PR #108 head `f2ea8e31b068222e8ed0cdb64862dfb584991272` |
| WP-3 patch base | `main` `99bfaf53e254a51b75def9881f2c4e6d4c6455bd` |
| Source review | `docs/reviews/2026-12-03-pr108-final-security-review.md` (675 lines, sections A–M) |
| Prior evidence | `docs/reviews/2026-12-04-pr108-wp1-wp3-evidence.md` |

## 0. Provenance and method

The requirements below are the master execution specification for this task as recorded for the session (Parts 0–18) together with the standing constraints. The verbatim specification text is not stored in the repository, so each requirement is stated in the words of the recorded requirement and no part numbers are invented. Where the recorded requirement is a summary, the summary is the requirement.

Three passes are executed and recorded independently:

| Pass | Purpose | May change source? | Output |
|---|---|---|---|
| 1 | Requirements, traceability, mutation definitions, pre-execution state | No | This document (snapshot) and `artifacts/verification/pr108-wp1-wp3/pass1/` |
| 2 | Regression coverage for the Pass-2 survivors, executed mutations, patch generation | Tests only, and only where a mutant survives | `docs/reviews/pr108-wp1-mutation-verification.md`, `artifacts/patches/`, `artifacts/verification/pr108-wp1-wp3/pass2/` |
| 3 | Independent verification of the final tree: tests, lint, type checks, production build, audits, patch application, artifact hashes | No | `docs/reviews/pr108-wp1-wp3-final-implementation-report.md`, `artifacts/verification/pr108-wp1-wp3/pass3/` |

Pass 3 re-runs every verification command from the final tree and does not reuse Pass 2 output.

## 1. Status vocabulary

Only these values are used.

| Kind | Values |
|---|---|
| Requirement | `PASS`, `BLOCKED`, `FAIL`, `NOT_VERIFIED` |
| Mutation | `KILLED`, `SURVIVED`, `EQUIVALENT`, `NOT_EXECUTED`, `BLOCKED` |
| Finding remediation | `FIXED_AND_VERIFIED`, `PARTIALLY_FIXED`, `BLOCKED` |
| Release gate | `BLOCKED` unless every condition is independently satisfied |

## 2. Operating constraints

| ID | Requirement | How it is honoured | Evidence | Status |
|---|---|---|---|---|
| R-01 | No questions during execution; blocked items are recorded as blocked, not fabricated | No `ask_user` call; blocked items are listed in §9 | E-01 | PASS |
| R-02 | No commit, push, branch, PR, merge, deploy, secret rotation or live-infrastructure change | Only working-tree files and patch files are produced | E-02 | PASS |
| R-03 | No deletion of untracked files, no `git clean`, `git reset --hard`, force-checkout, rebase or history rewrite | Mutants are applied in a disposable copy outside the repository | E-02, E-03 | PASS |
| R-04 | Existing architecture preserved: no duplicate authorization helpers or registries; `requireOwner()`, Super Admin separation, public WebChat separation, zero-spend/local-first routing, queue/worker contracts, audit and approval rules kept | WP-1 adds gates at existing enforcement points; no helper is duplicated | E-04 | PASS |
| R-05 | No `\|\| true`, no skipped failing tests, no weakened assertions, no mocked-away authorization logic | Every command's real exit code is recorded; the mutation runner classifies on the real exit code | E-05 | PASS |
| R-06 | Every claim carries a command, working directory, exit code and artifact path | §10 evidence index | — | PASS |
| R-07 | Statuses restricted to the enumerations in §1 | This document and the two reports | — | PASS |
| R-08 | The release gate stays `BLOCKED` unless every condition is independently satisfied | §9 | E-06 | PASS |

## 3. WP-1 functional requirements

| ID | Review finding | Requirement | Implementation (working tree) | Tests | Evidence | Status |
|---|---|---|---|---|---|---|
| R-10 | F-01 | A global stop, read-only mode and an unreadable state refuse mutating `/api/**` requests before the handler runs; reads are still served | `src/proxy.ts` (`isEmergencyExemptApiRoute`), `src/lib/governance/http.ts` (`evaluateHttpEmergency`, `emergencyHttpResponse`) | `__tests__/security/emergency-proxy-gate.test.ts` | E-07 | NOT_VERIFIED (Pass 3) |
| R-11 | F-02 | The communication stop cannot be bypassed by authenticated callers on the nine outbound paths (WhatsApp reply, both dial routes, contact form, password reset, webhook dispatcher, operator notifier, httpSMS, `startCall`) | `src/app/api/whatsapp/inbox/[id]/route.ts`, `src/app/api/voice/calls/route.ts`, `src/app/api/v1/voice/calls/route.ts`, `src/app/api/public/contact/route.ts`, `src/app/api/auth/password-reset/route.ts`, `src/lib/webhooks/dispatcher.ts`, `src/lib/notifications/operator.ts`, `src/lib/integrations/connectors/messaging/httpsms.ts`, `src/lib/voice/call-service.ts`, `src/lib/voice/api-helpers.ts`, `src/lib/v1.ts` | `__tests__/security/emergency-communication-stop.test.ts`, `__tests__/security/emergency-campaigns.test.ts`, `__tests__/integration/voice-campaigns.test.ts` | E-07 | NOT_VERIFIED (Pass 3) |
| R-12 | F-03 | The queue-service socket cannot enqueue while queues (or GPU jobs) are stopped | `mini-services/queue-service/index.ts` (`assertDispatchAllowed(jobType.trim())` before `db.queueItem.create`; `job:error` with `QUEUE_STOPPED`) | `__tests__/security/emergency-communication-stop.test.ts` (socket enqueue) | E-07 | NOT_VERIFIED (Pass 3) |
| R-13 | F-09 | "Stop all" and single-control changes are transactional; a failure leaves no mixed state | `src/lib/governance/emergency.ts` (`applyEmergencyControl`, `db.$transaction` with `maxWait` 10 s / `timeout` 30 s, cache reset after commit) | `__tests__/security/emergency-controls.test.ts` ("stop all is one transaction") | E-07 | NOT_VERIFIED (Pass 3) |
| R-14 | F-10 | The session revocation floor uses the database clock on both sides | `src/lib/governance/database-time.ts` (new), `src/lib/auth.ts` (`createSessionToken` stamps `createdAt` from `databaseNowMs()`; floor checks for JWT and legacy sessions) | `__tests__/unit/lib/governance/database-time.test.ts`, `__tests__/security/emergency-controls.test.ts` ("the revocation floor uses the database clock"), session suites | E-07 | NOT_VERIFIED (Pass 3) |
| R-15 | F-11 | A stop pauses only non-maintenance cron jobs and records an audit event per skip | `src/lib/cron-jobs.ts` (`MAINTENANCE_JOB_NAMES`, `isMaintenanceJob`, `emergencyPauseReason`, `auditEmergencySkip`) | `src/__tests__/lib/cron-jobs.test.ts` | E-07 | NOT_VERIFIED (Pass 3) |
| R-16 | — | API authentication failures are typed and mapped to canonical responses | `src/lib/api-auth.ts` (`ApiAuthError`, `apiAuthErrorResponse`) | `__tests__/unit/lib/api-auth-typed-errors.test.ts` | E-07 | NOT_VERIFIED (Pass 3) |
| R-17 | — | Audit writes use the caller's transaction client when one is supplied | `src/lib/audit-events.ts` (`input.client ?? db`) | `__tests__/unit/lib/audit-events-client.test.ts` | E-07 | NOT_VERIFIED (Pass 3) |
| R-18 | — | Regression tests exist for the eleven Pass-2 mutation survivors and the mutations are executed | §4 | E-08 | NOT_VERIFIED (Pass 2) |
| R-19 | — | M06 equivalence is determined by execution and argument, not by assertion | §5 | E-08 | NOT_VERIFIED (Pass 2) |

## 4. Pass-2 survivor regression requirements

Each mutant is one textual substitution in one source file of the working tree. "Target" is the line in the working tree. "Regression test" is the test that is expected to fail when the mutant is applied; Pass 2 records what actually failed.

| ID | Mutant | Substitution | Target | Regression test | Evidence | Status |
|---|---|---|---|---|---|---|
| R-20 | M02 | `return record.enabled === true \|\| record.active === true;` → `return record.enabled === true;` | `src/lib/governance/emergency-state.ts:116` | `emergency-state-loader.test.ts` → "honours a legacy {active: true} row written by the older console" | E-08 | NOT_VERIFIED (Pass 2) |
| R-21 | M04 | `const STATE_CACHE_TTL_MS = 5_000;` → `const STATE_CACHE_TTL_MS = 600_000;` | `src/lib/governance/emergency-state.ts:30` | `emergency-state-loader.test.ts` → "trusts a successful read for 5 seconds, then reads again" | E-08 | NOT_VERIFIED (Pass 2) |
| R-22 | M05 | `const UNAVAILABLE_CACHE_TTL_MS = 1_000;` → `const UNAVAILABLE_CACHE_TTL_MS = 600_000;` | `src/lib/governance/emergency-state.ts:31` | `emergency-state-loader.test.ts` → "retries an unreadable state after 1 second instead of caching the failure" | E-08 | NOT_VERIFIED (Pass 2) |
| R-23 | M23 | `if (!gate.open) return [];` → `if (false) return [];` | `src/lib/job-queue.ts:504` | `emergency-enforcement.test.ts` → "claims nothing while queues are stopped, and runs the same row once the stop is lifted" | E-08 | NOT_VERIFIED (Pass 2) |
| R-24 | M25 | `const jobs = gate.gpuOpen ? candidates : candidates.filter((job) => !isGpuJobType(job.jobType));` → `const jobs = candidates;` | `src/lib/job-queue.ts:536` | `emergency-enforcement.test.ts` → "leaves GPU-class work queued while GPU jobs are stopped and runs ordinary work" | E-08 | NOT_VERIFIED (Pass 2) |
| R-25 | M29 | `if (!state) return;` → `if (!state) { this.emergencyPaidCeiling = false; this.emergencyGlobalStop = false; return; }` | `src/lib/ai-router/router.ts:268` | `emergency-enforcement.test.ts` → "keeps the paid ceiling closed and the last stop posture until a read succeeds" | E-08 | NOT_VERIFIED (Pass 2) |
| R-26 | M33b | the bulk lift-reason check (`if (!enabled && reason.length < MIN_LIFT_REASON_LENGTH) { throw … 'Lifting emergency controls requires a reason …' }`) is removed from `setAllEmergencyControls` | `src/lib/governance/emergency.ts:505–511` | `emergency-controls.test.ts` → "refuses to lift every control without a reason, and writes nothing" | E-08 | NOT_VERIFIED (Pass 2) |
| R-27 | M40 | `if (await apiKeyBlockReason()) { return null; }` → removed | `src/lib/api-gateway.ts:83` | `emergency-enforcement.test.ts` → "the gateway and the principal resolver refuse a valid key while keys are blocked" | E-08 | NOT_VERIFIED (Pass 2) |
| R-28 | M41 | `const blocked = await apiKeyBlockReason(); if (blocked) { … }` → `await apiKeyBlockReason(); if (false) { … }` | `src/lib/platform/principal.ts:414` | `emergency-enforcement.test.ts` → "the gateway and the principal resolver refuse a valid key while keys are blocked" | E-08 | NOT_VERIFIED (Pass 2) |
| R-29 | M49 | `emergency.source === 'unavailable' \|\|` → removed | `src/lib/self-healing/index.ts:223` | `emergency-enforcement.test.ts` → "recovers nothing while the emergency state cannot be read" | E-08 | NOT_VERIFIED (Pass 2) |
| R-30 | M50 | `emergency.globalStop \|\|` → removed | `src/lib/self-healing/index.ts:224` | `emergency-enforcement.test.ts` → "recovers nothing while a global stop is the only control engaged" | E-08 | NOT_VERIFIED (Pass 2) |

Which of the mutated files WP-1 changed (blob comparison with `f2ea8e3`):

| File | Blob in `f2ea8e3` | Working tree | Conclusion |
|---|---|---|---|
| `src/lib/governance/emergency-state.ts` | `26323c1ab6be` | `26323c1ab6be` | identical; M02, M04, M05, M06 mutate PR-head code |
| `src/lib/governance/emergency.ts` | `98f20a4e5a72` | `b42855b98f99` | WP-1 modified (+114/−32); M33b mutates the bulk-path check |
| `src/lib/job-queue.ts` | — | — | identical to `f2ea8e3` |
| `src/lib/ai-router/router.ts` | — | — | identical to `f2ea8e3` |
| `src/lib/api-gateway.ts` | — | — | identical to `f2ea8e3` |
| `src/lib/platform/principal.ts` | — | — | identical to `f2ea8e3` |
| `src/lib/self-healing/index.ts` | — | — | identical to `f2ea8e3` |

## 5. M06 equivalence

The review recorded M06 ("revocation-floor key never read", `emergency-state.ts:199`) as equivalent under the Pass-2 suite, on the ground that the writer (`emergency.ts`) and the reader (`emergency-state.ts`) share one exported constant (`SESSION_REVOCATION_KEY`), so a rename is not observable in a fresh database.

Pass 2 executes three variants so the classification rests on execution rather than assertion:

| ID | Variant | Substitution | Question it answers | Evidence | Status |
|---|---|---|---|---|---|
| R-31a | M06a — as tabled | `sessionsRevokedAt: readTimestamp(byKey.get(SESSION_REVOCATION_KEY)),` → `sessionsRevokedAt: null,` | Is "the reader never reads the floor" still unobservable under the WP-1 suite? Pass-1 prediction: no — `emergency-controls.test.ts` asserts `state.sessionsRevokedAt` through the loader (lines 207, 382, 564) and "the revocation floor refuses a session that survived the row update" depends on the floor | E-08 | NOT_VERIFIED (Pass 2) |
| R-31b | M06b — shared-constant rename | `export const SESSION_REVOCATION_KEY = 'emergency_sessions_revoked_at';` → `'emergency_sessions_revoked_at_renamed';` | Is the review's equivalence argument true for the whole suite? One substitution renames the key for writer and reader together | E-08 | NOT_VERIFIED (Pass 2) |
| R-31c | M06c — reader-only rename | `byKey.get(SESSION_REVOCATION_KEY)` → `byKey.get('emergency_sessions_revoked_at_renamed')` | Does the shared constant, and only the shared constant, account for the equivalence? | E-08 | NOT_VERIFIED (Pass 2) |

## 6. WP-3 requirements

| ID | Review finding | Requirement | Implementation (working tree) | Evidence | Status |
|---|---|---|---|---|---|
| R-40 | F-05 | `cross-spawn` is overridden to a patched version so the Dependency Audit gate is green | `package.json` (`overrides`: `"cross-spawn": "^7.1.2"`), `bun.lock` regenerated with bun 1.3.4 | E-09 | NOT_VERIFIED (Pass 3) |
| R-41 | F-05 | `bun audit` (bun 1.3.4, `bun.lock`) exits 0 | — | E-09 | NOT_VERIFIED (Pass 3) |
| R-42 | F-05 | `npm audit --json` reports no vulnerabilities for the installed tree | — | E-09 | NOT_VERIFIED (Pass 3) |
| R-43 | F-05 | The installed `cross-spawn` is the overridden 7.1.2 | — | E-09 | NOT_VERIFIED (Pass 3) |
| R-44 | F-14 | `package-lock.json` is not part of WP-3; it stays byte-identical to `main` and to the PR head | — | E-09 | NOT_VERIFIED (Pass 3) |
| R-45 | — | WP-3 is delivered as an independent patch whose base is `main` `99bfaf5…`, with exact base SHA and application commands, and it applies cleanly to a clean export of that base | `artifacts/patches/wp-3-cross-spawn-dependency-fix.patch` | E-10 | NOT_VERIFIED (Pass 3) |
| R-46 | F-14 | Lockfile divergence is reported, not silently reconciled (the `scripts/typecheck` TypeScript version is outside WP-1/WP-3 scope) | `scripts/check-lockfiles.mjs` | E-11 | NOT_VERIFIED (Pass 3) |

## 7. Verification requirements

| ID | Requirement | Command (cwd `/home/user/alolabs_AI`) | Evidence | Status |
|---|---|---|---|---|
| R-50 | Full test suite passes | `npm test` (`vitest run`) | E-12 | NOT_VERIFIED (Pass 3) |
| R-51 | Lint passes | `npm run lint` | E-13 | NOT_VERIFIED (Pass 3) |
| R-52 | Type check passes | `npm run typecheck` | E-14 | NOT_VERIFIED (Pass 3) |
| R-53 | Test type check passes | `npm run typecheck:tests` | E-15 | NOT_VERIFIED (Pass 3) |
| R-54 | Production build is executed and its outcome recorded | `npm run build` | E-16 | NOT_VERIFIED (Pass 3) |
| R-55 | WP-1 patch applies to a clean export of `f2ea8e3` and reproduces the working tree | `git apply --check` / `git apply` on `git archive f2ea8e3` | E-17 | NOT_VERIFIED (Pass 3) |
| R-56 | The eleven survivor mutations and the three M06 variants are executed against the regression suites | mutation runner (Pass 2) | E-08 | NOT_VERIFIED (Pass 2) |

## 8. Artifact requirements

| ID | Required path | Content | Evidence | Status |
|---|---|---|---|---|
| R-60 | `artifacts/patches/wp-1-security-remediation.patch` | WP-1 against `f2ea8e3` | E-17 | NOT_VERIFIED (Pass 2) |
| R-61 | `artifacts/patches/wp-3-cross-spawn-dependency-fix.patch` | WP-3 against `main` `99bfaf5` | E-10 | NOT_VERIFIED (Pass 2) |
| R-62 | `docs/reviews/pr108-wp1-wp3-requirement-traceability.md` | This matrix | — | PASS (Pass 1) |
| R-63 | `docs/reviews/pr108-wp1-mutation-verification.md` | Mutation definitions, method, per-mutant results | E-08 | NOT_VERIFIED (Pass 2) |
| R-64 | `docs/reviews/pr108-wp1-wp3-final-implementation-report.md` | Three-pass report with final statuses | — | NOT_VERIFIED (Pass 3) |
| R-65 | `artifacts/verification/pr108-wp1-wp3/` | Per-pass evidence (commands, exit codes, logs, hashes) | — | NOT_VERIFIED (Pass 3) |

## 9. Release-gate conditions (PR #108)

The release gate is `BLOCKED` unless every condition is independently satisfied. These conditions are outside WP-1/WP-3 and are not changed by this task.

| ID | Condition | Why it is not satisfied here | Status |
|---|---|---|---|
| G-01 | F-01, F-02, F-03 remediated and verified in production configuration | WP-1 is verified locally only; production and staging verification are not authorised | NOT_VERIFIED |
| G-02 | Dependency Audit green on the PR head | WP-3 is prepared as a patch and is not committed to the PR branch | BLOCKED |
| G-03 | `main` protected with required checks and one reviewer (F-04) | Owner action on GitHub; not authorised here | BLOCKED |
| G-04 | Production read-only verification (G.1–G.3) | Not authorised | NOT_VERIFIED |
| G-05 | Staging acceptance plan S01–S24 (H) | Not authorised | NOT_VERIFIED |
| G-06 | Exposure incident decisions J1–J4 (E, F-06–F-08, F-13, F-15) | Owner decisions pending | BLOCKED |
| G-07 | Dependabot, secret scanning and code scanning enabled | API returns 403 for this token | BLOCKED |
| G-08 | CI `Security Scan` step fails on a non-zero `bun audit` (`security-scan.yml:55` pipes into `tee` without `pipefail`) | Outside WP-1/WP-3 scope; left unchanged | BLOCKED |

## 10. Evidence index

Filled after Pass 2 and Pass 3. Each row: command, working directory, exit code, artifact path.

| ID | Command | cwd | Exit | Artifact | Pass |
|---|---|---|---|---|---|
| E-01 | (no `ask_user` call was made) | — | — | — | 1 |
| E-02 | `git rev-parse HEAD`; `git status --short`; `git diff --cached --stat`; `git worktree list` | `/home/user/alolabs_AI` | 0 | `artifacts/verification/pr108-wp1-wp3/pass1/01-identity.txt` | 1 |
| E-03 | `sha256sum` of the seven mutation targets before and after Pass 2 | `/home/user/alolabs_AI` | pending | `artifacts/verification/pr108-wp1-wp3/pass1/02-mutation-targets-sha256.txt` | 1 |
| E-04 | pending | | | | 3 |
| E-05 | pending | | | | 2 |
| E-06 | pending | | | | 3 |
| E-07 | pending | | | | 3 |
| E-08 | pending | | | | 2 |
| E-09 | pending | | | | 3 |
| E-10 | pending | | | | 3 |
| E-11 | pending | | | | 3 |
| E-12 | pending | | | | 3 |
| E-13 | pending | | | | 3 |
| E-14 | pending | | | | 3 |
| E-15 | pending | | | | 3 |
| E-16 | pending | | | | 3 |
| E-17 | pending | | | | 3 |
