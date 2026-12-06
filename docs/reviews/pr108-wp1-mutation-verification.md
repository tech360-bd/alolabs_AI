# PR #108 — WP-1 Mutation Verification (Pass-2 survivors and M06)

**Pass:** 2 of 3. **Date:** 2026-12-04 (UTC). **Working tree:** `/home/user/alolabs_AI`, branch `arena/fe339399-alolabs-ai`.

| Item | Value |
|---|---|
| Runner | `artifacts/verification/pr108-wp1-wp3/pass2/mutation-runner.py` (Python 3, no `\|\| true`, classification on the real vitest exit code) |
| Results | `artifacts/verification/pr108-wp1-wp3/pass2/mutation-results.json` |
| Raw vitest logs and JSON reports | `artifacts/verification/pr108-wp1-wp3/pass2/mutant-<ID>.log`, `mutant-<ID>.json`, `mutant-M06b-full.log`, `mutant-M06b-full.json` |
| Control run | `artifacts/verification/pr108-wp1-wp3/pass2/control.log`, `control.json` |
| Runner console log | `artifacts/verification/pr108-wp1-wp3/pass2/runner.log` |

## 1. Scope

The source review (`docs/reviews/2026-12-03-pr108-final-security-review.md`, F.5) executed 59 mutations against the PR head and recorded **47 killed, 11 survived, 1 equivalent**. The eleven survivors were unpinned behaviours, not defects: the check exists in the code, but no test would fail if it were removed. This pass executes those eleven mutations against the WP-1 tree and determines the status of M06 by execution.

| ID | Unpinned behaviour (review) | Check at (working tree) |
|---|---|---|
| M02 | a legacy `{active: true}` row is honoured | `emergency-state.ts:116` |
| M04 | state cache TTL is 5 s | `emergency-state.ts:30` |
| M05 | unavailable cache TTL is 1 s | `emergency-state.ts:31` |
| M23 | `processQueue` returns `[]` while queues are stopped | `job-queue.ts:504` |
| M25 | `processQueue` filters GPU-class jobs | `job-queue.ts:536` |
| M29 | router keeps the last posture when the state read returns nothing | `router.ts:268` |
| M33b | "stop all" refuses a lift without a reason | `emergency.ts:505–511` |
| M40 | API-key block in the gateway | `api-gateway.ts:83` |
| M41 | API-key block in principal resolution | `platform/principal.ts:414` |
| M49 | self-healing pauses when the state is unreadable | `self-healing/index.ts:223` |
| M50 | self-healing pauses on global stop | `self-healing/index.ts:224` |
| M06 | revocation-floor key | `emergency-state.ts:48,199` |

## 2. Method

1. **Disposable copy.** The working tree was copied to `/tmp/wp1-pass2/workspace` (source tree by `tar`, `node_modules` by `cp -a`; `.git`, `artifacts` and `.arena-tmp` excluded). The seven mutation targets in the copy have the same sha256 as in the working tree (`artifacts/verification/pr108-wp1-wp3/pass1/02-mutation-targets-sha256.txt`). Nothing under `/home/user/alolabs_AI` is written by a mutation run except the evidence files.
2. **Control run.** The three regression suites were run unmutated in the copy: exit 0, 3 files, 50 tests, 50 passed (`control.log`).
3. **One substitution per mutant.** The runner asserts that the pattern occurs exactly once in the target file, writes the mutated file, runs vitest, then restores the original bytes and asserts sha256 equality with a pristine copy taken before the first mutant. A pattern that does not occur exactly once is `NOT_EXECUTED` (none occurred).
4. **Real exit codes.** Targeted command: `node node_modules/vitest/vitest.mjs run __tests__/security/emergency-state-loader.test.ts __tests__/security/emergency-enforcement.test.ts __tests__/security/emergency-controls.test.ts --reporter=default --reporter=json --outputFile.json=<report>` in `/tmp/wp1-pass2/workspace`. `KILLED` requires a non-zero exit **and** at least one failed assertion in the JSON report; a non-zero exit without a failed assertion is `BLOCKED`, not a kill.
5. **Survivors face the whole suite.** A mutant that passes the regression suites is then run against the full suite (`node node_modules/vitest/vitest.mjs run`, 304 files) before it is recorded as `SURVIVED`.
6. **No assertion was weakened and no test was skipped** to obtain a kill. No test file changed during this pass: the regression tests were already in the working tree, and every mutant was killed by the test that was written for it.

## 3. Mutants and results

Targeted run: 50 tests in 3 files. Durations are wall-clock seconds for the vitest process.

| ID | Substitution (old → new) | File | Targeted exit | Failed | Runner result | Classification | Killed by (first failure) |
|---|---|---|---|---|---|---|---|
| M02 | `return record.enabled === true \|\| record.active === true;` → `return record.enabled === true;` | `emergency-state.ts` | 1 | 3 | KILLED | **KILLED** | `emergency-state-loader.test.ts` → "honours a legacy {active: true} row written by the older console" (`expected false to be true`, line 63) |
| M04 | `const STATE_CACHE_TTL_MS = 5_000;` → `= 600_000;` | `emergency-state.ts` | 1 | 1 | KILLED | **KILLED** | `emergency-state-loader.test.ts` → "trusts a successful read for 5 seconds, then reads again" (`expected { globalStop: false, … } to be null`, line 175) |
| M05 | `const UNAVAILABLE_CACHE_TTL_MS = 1_000;` → `= 600_000;` | `emergency-state.ts` | 1 | 1 | KILLED | **KILLED** | `emergency-state-loader.test.ts` → "retries an unreadable state after 1 second instead of caching the failure" (`expected "Mock" to be called 2 times, but got 1`, line 192) |
| M23 | `if (!gate.open) return [];` → `if (false) return [];` | `job-queue.ts` | 1 | 2 | KILLED | **KILLED** | `emergency-enforcement.test.ts` → "claims nothing while queues are stopped, and runs the same row once the stop is lifted" (`expected [ { …(3) } ] to deeply equal []`, line 590) |
| M25 | `const jobs = gate.gpuOpen ? candidates : candidates.filter((job) => !isGpuJobType(job.jobType));` → `const jobs = candidates;` | `job-queue.ts` | 1 | 1 | KILLED | **KILLED** | `emergency-enforcement.test.ts` → "leaves GPU-class work queued while GPU jobs are stopped and runs ordinary work" (`expected [ 'gpu.render', 'agentos.run' ] to deeply equal [ 'agentos.run' ]`, line 640) |
| M29 | `if (!state) return;` → `if (!state) { this.emergencyPaidCeiling = false; this.emergencyGlobalStop = false; return; }` | `router.ts` | 1 | 1 | KILLED | **KILLED** | `emergency-enforcement.test.ts` → "keeps the paid ceiling closed and the last stop posture until a read succeeds" (`expected function to throw an error, but it didn't`, line 665) |
| M33b | the bulk-path check `if (!enabled && reason.length < MIN_LIFT_REASON_LENGTH) { throw new EmergencyControlError(400, 'REASON_REQUIRED', 'Lifting emergency controls requires a reason …') }` is removed | `emergency.ts` | 1 | 1 | KILLED | **KILLED** | `emergency-controls.test.ts` → "refuses to lift every control without a reason, and writes nothing" (rejection is the single-control error instead of the bulk 400) |
| M40 | `if (await apiKeyBlockReason()) { return null; }` is removed | `api-gateway.ts` | 1 | 2 | KILLED | **KILLED** | `emergency-enforcement.test.ts` → "the gateway and the principal resolver refuse a valid key while keys are blocked" (`expected { …(6) } to be null`, line 751) |
| M41 | `const blocked = await apiKeyBlockReason(); if (blocked) {` → `await apiKeyBlockReason(); if (false) {` | `principal.ts` | 1 | 2 | KILLED | **KILLED** | `emergency-enforcement.test.ts` → "the gateway and the principal resolver refuse a valid key while keys are blocked" (`expected { kind: 'api-key', … } to be null`, line 752) |
| M49 | `emergency.source === 'unavailable' \|\|` is removed | `self-healing/index.ts` | 1 | 1 | KILLED | **KILLED** | `emergency-enforcement.test.ts` → "recovers nothing while the emergency state cannot be read" (`expected [ { …(11) } ] to deeply equal []`, line 811) |
| M50 | `emergency.globalStop \|\|` is removed | `self-healing/index.ts` | 1 | 1 | KILLED | **KILLED** | `emergency-enforcement.test.ts` → "recovers nothing while a global stop is the only control engaged" (`expected [ { …(11) } ] to deeply equal []`, line 827) |

**Eleven of eleven survivors are KILLED**, each by the regression test written for it (`expected_test_failed = true` for all eleven in `mutation-results.json`). Every kill is an assertion failure in a test, not a load error.

Second kills, where they occurred, are the neighbouring tests that cover the same gate: M02 also fails "honours every legacy key the older console writes" and the `readEnabled` unit assertions; M23 also fails "claims nothing while the emergency state cannot be read"; M40 and M41 also fail "the gateway and the principal resolver refuse every key while the emergency state cannot be read".

## 4. M06: equivalence determined by execution

The review recorded M06 ("revocation-floor key never read") as equivalent under the Pass-2 suite because the writer (`emergency.ts`) and the reader (`emergency-state.ts`) share one exported constant, `SESSION_REVOCATION_KEY`. Three variants were executed so that the classification rests on evidence.

| Variant | Substitution | Targeted exit | Full-suite exit | Runner result | Classification |
|---|---|---|---|---|---|
| M06a — as tabled | `sessionsRevokedAt: readTimestamp(byKey.get(SESSION_REVOCATION_KEY)),` → `sessionsRevokedAt: null,` | 1 (4 failed) | — | KILLED | **KILLED** |
| M06b — shared-constant rename | `export const SESSION_REVOCATION_KEY = 'emergency_sessions_revoked_at';` → `'emergency_sessions_revoked_at_renamed';` | 0 (50 passed) | 0 (3,349 passed, 18 skipped, 0 failed; 304 files) | SURVIVED | **EQUIVALENT** (fresh database; see the limit below) |
| M06c — reader-only rename | `byKey.get(SESSION_REVOCATION_KEY)` → `byKey.get('emergency_sessions_revoked_at_renamed')` | 1 (4 failed) | — | KILLED | **KILLED** |

Findings:

1. **The tabled mutation is no longer equivalent.** Under the WP-1 suite, "the reader never reads the floor" is killed by four tests in `emergency-controls.test.ts`: "revoke_sessions invalidates database and legacy sessions and sets the floor" (`expected null to deeply equal Any<String>`, line 207), "the revocation floor refuses a session that survived the row update", "writes the floor from the database clock, so a drifted host neither locks the owner out nor spares a session", and "engages every control in one call and audits each change". The Pass-2 label "equivalent" was a property of the Pass-2 suite, which never asserted the floor through the loader.
2. **The review's equivalence argument is confirmed, and it is the shared constant that makes it true.** Renaming the key through the constant renames it for writer and reader together; the whole suite (3,367 tests) passes. Renaming it on the reader side only (M06c) is killed by the same four tests. The equivalence therefore depends on exactly one thing: both sides importing the same exported constant.
3. **Limit of the equivalence.** M06b is equivalent only for a database that has never held a floor row under the old key. In a database that already contains `emergency_sessions_revoked_at`, a rename would make the reader miss the floor, `sessionsRevokedAt` would be `null`, and sessions issued before the last revocation would no longer be refused by the floor check in `auth.ts`. A rename is therefore a data migration, not a refactor, and no test in the suite can detect a both-sides rename. Pinning the literal in a test would convert M06b into a kill; that was not done, because the specification treats M06 as an equivalence and a literal pin would assert a storage detail rather than behaviour.

## 5. What this pass does not establish

- It does not re-run the 68 WP-1 mutations (P01–P16, C01–C19, Q01–Q03, E01–E06, D01–D06, K01–K11, A01–A07) recorded in `docs/reviews/2026-12-04-pr108-wp1-wp3-evidence.md`; those were executed on the same source tree, whose seven mutation targets have unchanged sha256 (`02-mutation-targets-sha256.txt`).
- A kill shows that the suite detects the removal of a check. It does not show that the check is correct in production configuration; that is the staging plan (review H) and is not authorised here.
- The mutations were applied to the WP-1 working tree. Six of the seven target files are byte-identical to the PR head `f2ea8e3`, including `emergency-state.ts` (blob `26323c1ab6be`); only `emergency.ts` is WP-1 modified (+114/−32 against `f2ea8e3`, blob `98f20a4e5a72` → `b42855b98f99`). The per-file blob comparison is authoritative: `git diff f2ea8e3 -- src/lib/governance/emergency.ts` reports the file as deleted because it is untracked at the branch base `2f724b1`, not because the working tree lost it.

## 6. Reproduction

```
# disposable copy (nothing in the repository is written)
bash /tmp/wp1-pass2-copy.sh
# control run
bash /tmp/wp1-pass2-control.sh
# all mutants (or a subset: python3 /tmp/wp1-pass2-mut-runner.py M02 M23)
python3 /tmp/wp1-pass2-mut-runner.py
```

The runner script is preserved at `artifacts/verification/pr108-wp1-wp3/pass2/mutation-runner.py`; the two shell scripts are reproduced from the commands in §2. The copy and its logs live in `/tmp` and are not part of the repository.

## 7. Evidence index

| ID | Command | cwd | Exit | Artifact |
|---|---|---|---|---|
| M-E01 | `bash /tmp/wp1-pass2-copy.sh` | `/home/user/alolabs_AI` | 0 | copy script; sha256 of the seven targets in the copy printed by the script |
| M-E02 | `node node_modules/vitest/vitest.mjs run __tests__/security/emergency-state-loader.test.ts __tests__/security/emergency-enforcement.test.ts __tests__/security/emergency-controls.test.ts --reporter=default --reporter=json --outputFile.json=/tmp/wp1-pass2/control.json` | `/tmp/wp1-pass2/workspace` | 0 | `pass2/control.log`, `pass2/control.json` |
| M-E03 | `python3 /tmp/wp1-pass2-mut-runner.py` | `/tmp/wp1-pass2` | 0 | `pass2/runner.log`, `pass2/mutation-results.json`, `pass2/mutant-*.log`, `pass2/mutant-*.json` |
| M-E04 | `node node_modules/vitest/vitest.mjs run --reporter=default --reporter=json --outputFile.json=/tmp/wp1-pass2/mutant-M06b-full.json` (M06b applied) | `/tmp/wp1-pass2/workspace` | 0 | `pass2/mutant-M06b-full.log`, `pass2/mutant-M06b-full.json` |
| M-E05 | `sha256sum -c` against `pass1/02-mutation-targets-sha256.txt` (seven targets, after the run) | `/home/user/alolabs_AI` | 0 | all seven `OK` |
| M-E06 | `ALL_TARGETS_PRISTINE=True` (runner's final assertion over the copy) | `/tmp/wp1-pass2/workspace` | 0 | `pass2/mutation-results.json` → `all_targets_pristine` |
