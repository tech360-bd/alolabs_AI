# PR #108 — WP-1 + WP-3 Final Implementation Report

**Date:** 2026-12-04 (UTC); **updated 2026-12-05** after the post-verification remediation — see §11. **Repository:** `tech360-bd/alolabs_AI`. **Working branch:** `arena/fe339399-alolabs-ai` at `2f724b1cd697072366ea77c8588a233380212e0a` (unchanged; nothing was committed, pushed or merged).

| Item | Value |
|---|---|
| WP-1 patch base | PR #108 head `f2ea8e31b068222e8ed0cdb64862dfb584991272` |
| WP-3 patch base | `main` `99bfaf53e254a51b75def9881f2c4e6d4c6455bd` |
| WP-1 verdict | **PASS** — a local, reviewable change: six review findings fixed, eleven of eleven Pass-2 survivor mutations killed, full suite / lint / type checks / production build exit 0. Not landed. |
| WP-3 verdict | **PASS** — an independent two-file patch on `main`; `bun audit`, `npm audit` and `npm ls cross-spawn` are green. Not landed. |
| Release gate for PR #108 | **BLOCKED** (§7) |
| Traceability | `docs/reviews/pr108-wp1-wp3-requirement-traceability.md` |
| Mutation verification | `docs/reviews/pr108-wp1-mutation-verification.md` |
| Post-remediation, 2026-12-05 (§11) | F-14 and G-08 fixed and unit-tested in the working tree (49 new tests); WP-3 dependency path verified on bun and npm; branch protection and J1–J10 assessed; full suite 3,398 passed / 18 skipped. Nothing landed. Release gate still **BLOCKED** |

## 1. Executive summary

The task was executed in three independent passes against the working tree of the session branch. No source file changed in any pass: the WP-1 implementation and its regression tests were already in the tree, and this work verified them by execution. (That statement describes the 2026-12-04 passes; the 2026-12-05 remediation in §11 did change files, listed in §11.2.)

| Result | Value |
|---|---|
| Pass-2 survivor mutations executed | 11 |
| … killed by the regression test written for them | 11 |
| M06 variants executed | 3 (as tabled: KILLED; shared-constant rename: EQUIVALENT for a fresh database; reader-only rename: KILLED) |
| Full test suite (Pass 3) | exit 0 — 304 files (302 passed, 2 skipped), 3,367 tests, 3,349 passed, 18 skipped, 0 failed |
| Lint / typecheck / typecheck:tests (Pass 3) | exit 0 / 0 / 0 |
| Production build (Pass 3) | exit 0 — compile, generate (442 pages), standalone packaging, mini-services, standalone verification |
| `bun audit` / `npm audit --json` / `npm ls cross-spawn` | exit 0 / 0 / 0 — "No vulnerabilities found"; 0 of 918 dependencies; `cross-spawn@7.1.2 overridden` |
| Patch application | WP-1 on `f2ea8e3`: exit 0, 38 changed paths = 38 declared. WP-3 on `main`: exit 0, 2 changed paths. Both together reproduce the working tree on 2,896 paths. |
| Repository state | HEAD `2f724b1`, index empty, one worktree, no stash, no new branch, no push |

## 2. Scope and bases

- **WP-1** (PR #108 blockers): F-01, F-02, F-03, F-09, F-10, F-11 from `docs/reviews/2026-12-03-pr108-final-security-review.md`, plus typed API-auth errors and the audit client. Delivered as a patch against the PR head `f2ea8e3`, because it is a change to the PR's own code.
- **WP-3** (Dependency Audit on `main`): F-05. Delivered as an independent patch against `main` `99bfaf5`, so it can land first and is not coupled to the PR branch. `main` and the PR head have identical `package.json`, `bun.lock` and `package-lock.json`, so the same two-file change applies to either base.
- Out of scope and untouched: WP-2 (exposure incident), WP-4 (backlog), WP-5 (production readiness), and — in the 2026-12-04 passes — the `security-scan.yml` `tee`/`pipefail` defect (G-08). G-08 was addressed in the 2026-12-05 post-verification remediation (§11.4); WP-2, WP-4 and WP-5 remain untouched.

## 3. Pass 1 — requirements and traceability

Pass 1 read the recorded specification and the review, fixed the requirement list (52 rows: R-01–R-08, R-10–R-19, R-20–R-30, R-31a–c, R-40–R-46, R-50–R-56, R-60–R-65), defined each mutation as an exact textual substitution with its target line and the regression test expected to fail, and captured the pre-execution state. It wrote no source.

| Artifact | Content |
|---|---|
| `artifacts/verification/pr108-wp1-wp3/pass1/01-identity.txt` | branch, HEAD, refs, status counts, index, worktree, tool versions (Node v22.22.3, npm 10.9.8, bun 1.3.4, `packageManager bun@1.3.4`) |
| `artifacts/verification/pr108-wp1-wp3/pass1/02-mutation-targets-sha256.txt` | sha256 of the seven mutation targets and the three regression suites, before any execution |
| `artifacts/verification/pr108-wp1-wp3/pass1/03-traceability-pre-execution.md` | the traceability matrix as it stood before Pass 2 (Evidence and Status columns pending) |

## 4. Pass 2 — regression coverage, mutation execution, patches

### 4.1 Regression tests

The regression tests for the eleven survivors were already in the working tree from the WP-1 work; this pass verified them by execution rather than by inspection. They live in three suites (50 tests):

| Suite | Tests | Survivors covered |
|---|---|---|
| `__tests__/security/emergency-state-loader.test.ts` | 10 | M02, M04, M05 |
| `__tests__/security/emergency-enforcement.test.ts` | 20 | M23, M25, M29, M40, M41, M49, M50 |
| `__tests__/security/emergency-controls.test.ts` | 20 | M33b, M06 |

No test was added, changed, skipped or weakened during this pass, because no mutant survived.

### 4.2 Mutation results

Each mutant is one substitution in one file, applied in a disposable copy of the tree (`/tmp/wp1-pass2/workspace`) and restored afterwards with a sha256 assertion. A kill requires a non-zero vitest exit **and** a failed assertion.

| ID | Mutation | Targeted exit | Failed tests | Result |
|---|---|---|---|---|
| M02 | legacy `{active}` row ignored | 1 | 3 | KILLED |
| M04 | state cache TTL 5 s → 10 min | 1 | 1 | KILLED |
| M05 | unavailable cache TTL 1 s → 10 min | 1 | 1 | KILLED |
| M23 | `processQueue` ignores the queue stop | 1 | 2 | KILLED |
| M25 | `processQueue` GPU filter removed | 1 | 1 | KILLED |
| M29 | router treats an unknown state as all clear | 1 | 1 | KILLED |
| M33b | "stop all" accepts a lift without a reason | 1 | 1 | KILLED |
| M40 | gateway ignores the API-key block | 1 | 2 | KILLED |
| M41 | principal resolver ignores the API-key block | 1 | 2 | KILLED |
| M49 | self-healing ignores an unreadable state | 1 | 1 | KILLED |
| M50 | self-healing ignores a global stop | 1 | 1 | KILLED |
| M06a | revocation-floor key never read (as tabled) | 1 | 4 | KILLED |
| M06b | revocation-floor key renamed through the shared constant | 0 | 0 | SURVIVED → **EQUIVALENT** (fresh database) |
| M06c | revocation-floor key renamed on the reader side only | 1 | 4 | KILLED |

M06b also passed the full suite in the copy: 304 files, 3,367 tests, 3,349 passed, 18 skipped, 0 failed, exit 0.

**M06 determination.** The tabled mutation is no longer equivalent: four tests in `emergency-controls.test.ts` fail when the reader stops reading the floor. What is equivalent is a rename through the shared constant `SESSION_REVOCATION_KEY`, which moves writer and reader together; a reader-only rename is killed. The equivalence holds only for a database that has never held a floor row under the old key. In a database that has, a rename would hide the floor from `auth.ts`, so a rename is a data migration, and no test can detect a both-sides rename. The suite was left unchanged; pinning the literal would convert the equivalence into a kill at the price of asserting a storage detail.

### 4.3 Patches

| Patch | Base | Files | Lines | sha256 |
|---|---|---|---|---|
| `artifacts/patches/wp-1-security-remediation.patch` | `f2ea8e3` | 38 (31 modified, 7 new) | 3,946 (+3,125 / −51) | `1e35f1ee436ae7c15cba0ba132d2b9c6445844549ee081559e511be449f4d3d1` |
| `artifacts/patches/wp-3-cross-spawn-dependency-fix.patch` | `main` `99bfaf5` | 2 | 35 (+4 / −2) | `db560ea4d887a4f13e0e5beabc5d761a921856d5570813c91c9c5f62c35c4eaf` |

Both were generated with a throwaway index and object store, so neither the repository index nor `.git/objects` was written. Both are byte-identical to the copies in `docs/reviews/` from the previous session, which is independent confirmation that no file in the 38-path set changed during this work. Base SHAs and application commands are in `artifacts/patches/README.md`.

## 5. Pass 3 — independent verification

Pass 3 re-ran every verification command from the final working tree. It did not reuse any Pass 2 output; the full suite was run again in the repository, separately from the M06b full-suite run in the copy.

| Step | Command (cwd `/home/user/alolabs_AI`) | Exit | Duration | Result |
|---|---|---|---|---|
| 01 | `npm test` | 0 | 374 s | 304 files (302 passed, 2 skipped); 3,367 tests, 3,349 passed, 18 skipped, 0 failed; vitest 372.37 s |
| 02 | `npm run lint` | 0 | 86 s | no findings |
| 03 | `npm run typecheck` | 0 | 42 s | route types generated; type check clean |
| 04 | `npm run typecheck:tests` | 0 | 33 s | clean |
| 05 | `npm run build` | 0 | 116 s | see §5.1 |
| 06 | `/tmp/bunpkg/package/bin/bun audit` | 0 | < 1 s | bun 1.3.4: "No vulnerabilities found" |
| 07 | `npm audit --json` | 0 | 1 s | 0 vulnerabilities; 918 dependencies (339 prod, 541 dev, 147 optional) |
| 08 | `npm ls cross-spawn` | 0 | 1 s | `eslint@9.39.5 → cross-spawn@7.1.2 overridden` |
| 09 | `node scripts/check-lockfiles.mjs` | 0 | < 1 s | 3 packages resolve only via bun; 6 version-set divergences; 91 declared dependencies resolve in both lockfiles |
| 10 | `bash /tmp/wp1-pass3-patches.sh` | 0 | 3 s | see §5.2 |
| 11 | `bash /tmp/wp1-pass3-final-state.sh` | 0 | < 1 s | see §5.3 |

Two further read-only checks were recorded: `pass3/12-architecture-check.txt` (authorization helpers, new files, untouched areas) and `pass3/13-security-suites.txt` (27 security and WP-1 suites inside the full run, all passed, including the twelve WP-1 suites with 185 tests).

### 5.1 Production build

`npm run build` runs `npm run typecheck && next build --experimental-build-mode compile && next build --experimental-build-mode generate && node scripts/package-standalone.mjs && npm run build:services && node scripts/verify-standalone.mjs`. All six stages completed:

- type check: clean;
- compile: "Compiled successfully in 50s";
- generate: 442 static pages;
- standalone packaging: complete;
- mini-services: `queue-service.cjs` 1.1 MB, `realtime-service.cjs` 1.3 MB;
- standalone verification: "Verified standalone entrypoints and 12269 files; no local data or private-key signatures found."

Two observations, neither a failure:

- One Turbopack warning, in `src/app/api/ecosystem/[slug]/route.ts:40` ("Dynamic filesystem access causes tracing of the whole project"). That file is not in WP-1 or WP-3 scope.
- 62 lines of the form `[SiteContent] read failed, serving default: Refusing to start: DATABASE_URL is not set`. The build environment has no production database URL, which is correct for this sandbox; the site-content loader falls back to defaults and the build completes. The built artefact is therefore a build of the code, not a verification of production data paths.

The build wrote only `.next/` and `next-env.d.ts`, both ignored by `.gitignore`.

### 5.2 Patch application

| Check | Result |
|---|---|
| `git apply --check -p1` / `git apply -p1` of WP-1 on `git archive f2ea8e3` | exit 0 / exit 0 |
| Paths changed by WP-1 | 38, equal to the 38 declared; every one matches the working tree byte for byte |
| `git apply --check -p1` / `git apply -p1` of WP-3 on `git archive origin/main` | exit 0 / exit 0 |
| Paths changed by WP-3 | `bun.lock`, `package.json`; both match the working tree; `package-lock.json` untouched and equal to `main` |
| WP-1 then WP-3 on `f2ea8e3` | matches the working tree on 2,896 paths (2,889 in the base tree + 7 new WP-1 files) |

### 5.3 Final state

HEAD is `2f724b1` ("Merge pull request #105"); the index is empty; there is one worktree and no stash; the only branches are the session branch and the clone's `main`; `origin/main` is `99bfaf5` and the PR head is `f2ea8e3`. Compared with the baseline capture `00-git-status-short.txt` (114 modified, 37 untracked), `git status --short` now shows the same 114 modified entries and 40 untracked entries: the three additions are the three reports this task wrote to `docs/reviews/`. Nothing else differs, and the untracked files that existed before the task are present (`pass3/14-post-report-state.txt`).

The seven mutation targets have the sha256 recorded in Pass 1.

## 6. Finding-by-finding status

| ID | Finding | Work package | Status | Basis |
|---|---|---|---|---|
| F-01 | Global stop / read-only enforced on 41 of 526 mutating methods | WP-1 | FIXED_AND_VERIFIED | proxy gate on mutating `/api/**`; 15 tests; full suite |
| F-02 | Communication stop bypassed on five routes and three libraries | WP-1 | FIXED_AND_VERIFIED | nine outbound paths gated; 26 + 7 + 9 tests |
| F-03 | Queue-service socket enqueue bypasses the queue stop | WP-1 | FIXED_AND_VERIFIED | `assertDispatchAllowed` before `db.queueItem.create`; socket tests |
| F-04 | `main` is unprotected; PR #108 has no review | — | BLOCKED | owner action on GitHub |
| F-05 | Dependency Audit fails on `main` and on PR #108 | WP-3 | PARTIALLY_FIXED | patch prepared and verified; not landed on either branch |
| F-06 | Production origin address disclosed | WP-2 | BLOCKED | owner decision |
| F-07 | Source archives tracked and mirrored in a public fork | WP-2 | BLOCKED | owner decision (J1) |
| F-08 | Probable personal data in `audit/alo-labs` | WP-2 | BLOCKED | owner review |
| F-09 | `setAllEmergencyControls` is non-transactional | WP-1 | FIXED_AND_VERIFIED | one transaction, rollback tests |
| F-10 | Session floor compares application time with database time | WP-1 | FIXED_AND_VERIFIED | `databaseNowMs` on both sides; 17 + 3 tests |
| F-11 | Cron pause stops maintenance jobs and reports no alert | WP-1 | FIXED_AND_VERIFIED | maintenance allowlist and `emergency.cron_skipped` audit; 34 tests |
| F-12 | GPU stop has no preemption | — | BLOCKED | documented limitation (review C.4.7); not in WP-1/WP-3 scope |
| F-13 | Production paths and database names in deploy scripts and docs | WP-2 | BLOCKED | owner decision |
| F-14 | Lockfile drift | WP-3 (partial) | FIXED_AND_VERIFIED (2026-12-05, §11.3) | the six "divergences" were artifacts of the checker: both lockfiles carry TypeScript 5.9.3 at the root and 7.0.2 for `scripts/typecheck`. The checker now reports 0 version-set divergences and 5 platform-excluded differences; 16 tests |
| F-15 | 252 evidence artifacts downloadable | WP-2 | BLOCKED | owner decision |

"FIXED_AND_VERIFIED" means fixed in the working tree and verified by the local commands in §5. It does not mean verified in staging or production.

## 7. Release gate

| ID | Condition | Status |
|---|---|---|
| G-01 | F-01, F-02, F-03 verified in production configuration | NOT_VERIFIED — production and staging verification are not authorised |
| G-02 | Dependency Audit green on the PR head | BLOCKED — WP-3 is a patch; nothing is committed |
| G-03 | `main` protected with required checks and one reviewer | BLOCKED — owner action |
| G-04 | Production read-only verification | NOT_VERIFIED — not authorised |
| G-05 | Staging acceptance plan S01–S24 | NOT_VERIFIED — not authorised |
| G-06 | Exposure incident decisions J1–J4 | BLOCKED — owner decisions pending |
| G-07 | Dependabot, secret scanning, code scanning | BLOCKED — API returns 403 |
| G-08 | CI `Security Scan (Weekly Deep Audit)` could not fail on a non-zero `bun audit` (`security-scan.yml:55`, `\| tee`) | FIXED_AND_VERIFIED locally (§11.4) — `scripts/ci-bun-audit.sh`, Rule 5 in `validate-workflows.mjs`, 33 tests. Not landed: the weekly workflow on `main` is unchanged |

**Release gate: BLOCKED.** The review's recommendation (C) is unchanged.

## 8. Not verified, blocked, or out of scope

- Production and staging behaviour of every WP-1 gate. The proxy gate, the outbound gates and the queue-socket gate are verified against a real SQLite database in tests, not against the production MySQL topology or a multi-process deployment.
- Multi-process cache propagation: each process keeps its own 5 s cache; `resetGovernanceStateCache()` affects only the calling process (review C.4.8). M04 pins the 5 s bound; it does not make propagation instantaneous.
- The Dependency Audit gate in CI: the patch is verified locally with bun 1.3.4 and npm 10.9.8; the CI workflow has not run it. The weekly workflow's `tee` pipe, which would have masked a non-zero exit, is fixed in the working tree (§11.4) but not on `main`; `security.yml`, which runs on every PR, was never piped.
- The `dependency-audit` CI artifacts from the PR head could not be downloaded in the previous session and were not retried.
- F-12 (no GPU preemption) and every WP-2 item.
- Advisory bodies for the two `cross-spawn` advisories were not retrieved; the fix is verified by the audit tools, not by reading the advisories.
- Added 2026-12-05: the scripts-enabled `npm ci` of `Dockerfile:10` cannot complete in this sandbox (prebuilt-binary download and node-gyp header download are blocked); see §11.5.
- Added 2026-12-05: `npm audit --json` now reports one low-severity development advisory (`minimatch`, GHSA-3924-r96c-gp9w) that did not exist when the 2026-12-04 passes ran; no gate uses that command, and the production gate `npm audit --omit=dev --audit-level=moderate` is green. See §11.5 and §11.8.
- Added 2026-12-05: the detailed branch-protection object (`GET /branches/main/protection`) returns 403 for this session's credential; `main` is unprotected by the branch object and the empty ruleset listings. See §11.6.

## 9. How to land the work (not executed)

Nothing below was run. It is the owner's decision, and the order matters only in that WP-3 is independent of the PR.

```
# WP-3 on main (base 99bfaf53e254a51b75def9881f2c4e6d4c6455bd)
git switch main && git pull --ff-only            # must be at 99bfaf5 or a descendant with identical lockfiles
git apply --check -p1 artifacts/patches/wp-3-cross-spawn-dependency-fix.patch
git apply -p1 artifacts/patches/wp-3-cross-spawn-dependency-fix.patch
bun install && bun audit && npm audit
# commit, push, open a PR into main

# WP-1 on PR #108 (base f2ea8e31b068222e8ed0cdb64862dfb584991272)
git switch <pr-108-branch> && git checkout f2ea8e3   # or a descendant whose 38 paths are unchanged
git apply --check -p1 artifacts/patches/wp-1-security-remediation.patch
git apply -p1 artifacts/patches/wp-1-security-remediation.patch
npm ci && npm test && npm run lint && npm run typecheck && npm run typecheck:tests && npm run build
# commit, push
```

If the PR branch has moved since `f2ea8e3`, regenerate the patch against the new head rather than applying it with a three-way merge; the 38-path list is in `artifacts/verification/pr108-wp1-wp3/pass2/wp1-paths.txt`.

## 10. Artifacts

| Path | Content |
|---|---|
| `artifacts/patches/wp-1-security-remediation.patch` | WP-1 against `f2ea8e3` |
| `artifacts/patches/wp-3-cross-spawn-dependency-fix.patch` | WP-3 against `main` `99bfaf5` |
| `artifacts/patches/README.md` | base SHAs, hashes, application commands |
| `docs/reviews/pr108-wp1-wp3-requirement-traceability.md` | 52 requirements with evidence and status |
| `docs/reviews/pr108-wp1-mutation-verification.md` | mutation definitions, method, per-mutant results, M06 determination |
| `docs/reviews/pr108-wp1-wp3-final-implementation-report.md` | this report |
| `artifacts/verification/pr108-wp1-wp3/pass1/` | identity, target hashes, pre-execution matrix |
| `artifacts/verification/pr108-wp1-wp3/pass2/` | runner, console log, results JSON, control run, 14 mutant logs and JSON reports, patch-generation script, WP-1 path list |
| `artifacts/verification/pr108-wp1-wp3/pass3/` | `00-summary.txt` and one log per verification step, the architecture and security-suite extracts, and `14-post-report-state.txt` |

The repository's `.gitignore` ignores `*.log`, so the raw vitest and build logs under `artifacts/` would not be added by `git add artifacts/`; add them with `git add -f` if they are to be preserved in the repository. The 2026-12-05 artifacts therefore use `.txt`.

### 10.1 Post-remediation artifacts (2026-12-05)

| Path | Content |
|---|---|
| `artifacts/verification/pr108-post-remediation/pass1/` | `00-summary.txt`; `01-f14-before.txt` and `07-f14-after.txt` (symmetric before/after evidence for F-14); `02-changed-files.txt`; `03-targeted-tests.txt`; `04-validators.txt`; `05-preservation.txt`; `06-typechecks.txt`; `08-exposure-state.txt` |
| `artifacts/verification/pr108-post-remediation/pass2/` | `00-summary.txt` and `01`–`09`: the WP-3 dependency path on npm and bun, the native rebuild, the installed-tree comparison, the lock-only experiment, the frozen bun install, the in-place audit commands |
| `artifacts/verification/pr108-post-remediation/pass3/` | `00-summary.txt` and `01`–`11`: identity, full suite, lint, both typechecks, build, standalone-bundle inspection, validators, audits, patch application, final state |
| `artifacts/verification/pr108-post-remediation/00-git-status-short.txt` | `git status --short` at the end of Pass 3 (164 lines) — the baseline for any later session |
| `artifacts/branch-protection/` | read-only `gh api` output: branch object and rulesets, check runs and PR state, check-run app ids |
| `docs/reviews/pr108-branch-protection-assessment.md` | F-04 / G-03 / J5: state, the six required-check names, preconditions, JSON payload (not executed) |
| `docs/reviews/pr108-owner-decisions-assessment.md` | J1–J10: verified state, what local work changes, recommendation; includes the missing J8 runbook text |

## 11. Post-verification remediation (2026-12-05)

### 11.1 Scope

After the three passes above, a remediation task closed the two items that were inside the report's own scope and still open — F-14 (the lockfile checker) and G-08 (the weekly audit could not fail) — verified the WP-3 dependency path on both package managers, assessed branch protection and the ten owner decisions, corrected two statements in the earlier evidence, and re-ran the full regression in three new passes. Everything is in the working tree of the session branch; **nothing was committed, pushed, merged or deployed, and no GitHub setting was changed.**

### 11.2 Files changed

| File | Change | Lines | sha256 |
|---|---|---|---|
| `scripts/check-lockfiles.mjs` | modified | +237 / −32 | `1903f67ce48c1acc4893c0f4e53c1bcd8abfe630b382ead6c242609b8ba86896` |
| `scripts/validate-workflows.mjs` | modified | +212 / −0 | `c95675fa8152cbaa0375ee855e981bfed49de92348b7eb7e18a479422b7d4788` |
| `.github/workflows/security-scan.yml` | modified | +9 / −2 | `8dc5864c43176c7e307fd7f4f337cd30838035b2280777cf38827475eeb1ede2` |
| `.gitignore` | modified | +4 / −0 | `9e166a19738bdee16959b16342dae023675df4b928bd298e6983c2883bb3d9d5` |
| `scripts/ci-bun-audit.sh` | new | 76 | `300ed1f77e5b0b202fbc73ebd079b2da60e497470fbfc028f4a73e9a659b21dc` |
| `__tests__/unit/scripts/check-lockfiles.test.ts` | new | 350 (16 tests) | `9727af19594dd3637a778753512b355e03410754ba6395949dc499507ab50d1c` |
| `__tests__/unit/scripts/ci-bun-audit.test.ts` | new | 303 (17 tests) | `04c59e6fed1cc8f80e96038f6500c382a2a7a191a49865dc86830d5d4bd82566` |
| `__tests__/unit/scripts/workflow-audit-exit-status.test.ts` | new | 226 (16 tests) | `c69b67cdd3736b74ed9e4e3168033285a9605eda5156bfef69f56eedd6ef145b` |
| `docs/reviews/pr108-wp1-mutation-verification.md` | corrected | 1 line (§11.8) | — |
| `docs/reviews/pr108-branch-protection-assessment.md` | new | — | `d90823003a0a7d3081a32dbace9e6a9110643a93729b2146ae4764649e2f97f7` |
| `docs/reviews/pr108-owner-decisions-assessment.md` | new | — | `69b79bf84a57daab094a65f4f556ee9b8277762a9458fcd8f4aefaf80094ab61` |

`package.json`, `bun.lock` and `package-lock.json` are byte-identical to their state before this task (`pass1/07-f14-after.txt`): the remediation touched no dependency file. The 38 WP-1 paths and the 3 WP-3 paths are unchanged (`pass3/10-patches.txt`).

`.gitignore` gained one anchored entry, `/audit-results.txt`, for the report that `scripts/ci-bun-audit.sh` writes when it is run locally; CI uploads that file as the `dependency-audit` artifact.

The sha256 values above are the files as they stand at the end of the task. `pass3/11-final-state.txt` records the hash of `pr108-branch-protection-assessment.md` as captured at 06:13Z; two sentences in its §3.4–3.5 (the effect of `strict: false` and of `enforce_admins: false`) were corrected afterwards, and the table shows the corrected file.

### 11.3 F-14 — lockfile drift: closed

| | Before (`pass1/01-f14-before.txt`) | After (`pass1/07-f14-after.txt`) |
|---|---|---|
| Workspace packages "resolve only via bun" | 3 (`@alolabs/build-typecheck`, `alo-queue-service`, `alolabs-realtime-service`) | 0 |
| Version-set divergences | 6 | **0** |
| Platform-excluded differences | not classified | 5, reported as NOTE |
| Exit | 0 | 0 |

The review's F-14 rested on the checker's output: "`typescript@7.0.2` for `scripts/typecheck` in `bun.lock` versus 5.9.3 in `package-lock.json`". That was an artifact of the comparison, not a drift. `package-lock.json` carries `node_modules/typescript → 5.9.3` **and** `scripts/typecheck/node_modules/typescript → 7.0.2`; `bun.lock` carries `typescript → typescript@5.9.3` and `@alolabs/build-typecheck/typescript → typescript@7.0.2`. The old checker compared only the top-level key of each lockfile and did not know that npm records workspace members as `link: true` packages, so it reported the three workspaces as bun-only and the nested 7.0.2 as a divergence.

The new checker walks every `node_modules` path in both lockfiles, treats npm workspace links as present, and classifies a difference as platform-excluded when every copy that differs is nested under a package whose `os`/`cpu` excludes the target platforms. The five remaining differences are the `@emnapi/*`, `@napi-rs/wasm-runtime` and `@tybys/wasm-util` copies nested under `@tailwindcss/oxide-wasm32-wasi` (`cpu: wasm32`); they are not installable on linux-x64 or linux-arm64, so they are in neither the tested tree nor the shipped image. This matches the installed-tree comparison in §11.5.

Tests: `__tests__/unit/scripts/check-lockfiles.test.ts`, 16 tests — synthetic lockfiles for each classification (a workspace that pins its own version, a nested copy under an unconstrained or linux-only package, platform-excluded copies under wasm32-only, os-negated and bun `cpu: none` packages), hard failures for a dependency or a workspace missing from either lockfile and for a different root package, and the real repository pair.

### 11.4 G-08 — the weekly audit could not fail: closed

`security-scan.yml` ran `bun audit --audit-level=critical 2>&1 | tee audit-results.txt`. A pipeline's status is its last command's, so `tee` reported success even when `bun audit` exited 1 on a critical advisory: the step, the job and the weekly workflow stayed green. The review recorded the same form as passing on every weekly run from 2026-10-26 to 2026-11-30.

| Element | What it does |
|---|---|
| `scripts/ci-bun-audit.sh` (new) | Runs from the repository root that contains the script, refuses to start when `bun.lock` is missing, empty or not a bun lockfile, or when `bun` is not on PATH; runs `bun audit --audit-level=${BUN_AUDIT_LEVEL:-critical}` with no pipeline and exits with bun's status. The report is written to `${BUN_AUDIT_RESULTS:-audit-results.txt}` and printed to the step log. It exits 2 when the result cannot be trusted: an empty report, or one without the `bun audit` banner, is a failed audit, never a clean one |
| `.github/workflows/security-scan.yml` | The step is now `run: bash scripts/ci-bun-audit.sh`; the upload step is unchanged (`if: always()`, `if-no-files-found: warn`) |
| `scripts/validate-workflows.mjs`, Rule 5 (new) | Rejects any workflow step that invokes a dependency audit in a way that can lose its status: a pipe without `pipefail` in the same step, `\|\|`, a trailing command after the audit, backgrounding, an inverted or unsafe condition, and `continue-on-error` on the step or the job. The rule tokenises the shell line instead of matching a regular expression |
| `__tests__/unit/scripts/ci-bun-audit.test.ts` (17 tests) | Executes the script with a stub `bun` on PATH: exit 0, exit 1 (status preserved, report kept), exit 2 for each untrusted case, the level and report-path environment variables, and the workflow wiring |
| `__tests__/unit/scripts/workflow-audit-exit-status.test.ts` (16 tests) | Mutation tests against the real validator and the real workflows: each unsafe form above must be rejected, the safe forms and all 14 real workflows must pass |

One of the 17 tests is the direct proof of the defect: with a stub `bun` that exits 1, the old `bun audit … | tee audit-results.txt` form reports 0 and the script reports 1. `security.yml`, which runs on every push and pull request, was never piped; it is unchanged. All 14 workflows validate; `validate-workflow-security.mjs` reports 51 pinned action references and 8 documented secrets.

### 11.5 WP-3 dependency path (Pass 2)

Question: does the WP-3 state — `cross-spawn: ^7.1.2` in `package.json` `overrides`, regenerated `bun.lock`, unchanged `package-lock.json` — install and audit cleanly on the bun path (CI) and the npm path (`Dockerfile:10`)?

| Check | Result |
|---|---|
| `bun install --frozen-lockfile` in an isolated directory | exit 0 — 780 packages; `bun audit` exit 0; `cross-spawn@7.1.2`, root TypeScript 5.9.3, workspace TypeScript 7.0.2; workspace links correct |
| `bun install --frozen-lockfile --dry-run` in the repository | exit 0 — `bun.lock` is consistent with `package.json` |
| `npm ci --no-audit --no-fund` (scripts enabled, the Dockerfile command) | **exit 1 — NOT VERIFIED.** `prebuild-install` cannot verify the first certificate and node-gyp cannot download the Node headers (ECONNRESET from nodejs.org). Sandbox network, not the lockfile |
| `npm ci --ignore-scripts` | exit 0 — 790 packages; workspace links correct; `cross-spawn@7.1.2 overridden` |
| Native modules | `better-sqlite3` rebuilt from source with local headers (`npm_config_nodedir=/usr/local`): "rebuilt dependencies successfully", in-memory query `{"x":2}`. `bcrypt` hash length 60. The Pass-3 identity step repeats both against the final tree |
| Prisma client | `scripts/dev-generate-client.sh` exit 0 (engine-less client, `engineType=client`) |
| Installed trees, npm vs bun (linux-x64, nested and workspace `node_modules` included) | 0 packages with a different version set. npm-only: `@emnapi/runtime@1.11.3` and `@img/sharp-wasm32@0.35.5`, both `extraneous` — hoisted dependencies of the freebsd/webcontainers wasm32 `sharp` variants, whose parents are not installed on linux-x64 and which declare no `os`/`cpu` constraint. 9 packages at a different nesting depth with identical versions |
| `npm install --package-lock-only` in a throwaway copy | exit 0, 0 changed lines. npm writes no `overrides` record into `package-lock.json`; the override is applied from `package.json` at resolution time, and the lockfile already pinned 7.1.2 |
| `npm audit --omit=dev --audit-level=moderate` (`ci.yml:89`, `deploy.yml:63`) | exit 0 — "found 0 vulnerabilities" |
| `bun audit --audit-level=critical` (`security.yml`) | exit 0 |
| `npm audit --json` | exit 1 — 1 low / 0 moderate / 0 high / 0 critical; 918 dependencies (339 prod, 541 dev, 147 optional) |
| Shipped bundle | `.next/standalone/node_modules` holds 82 packages; none is `minimatch`, `cross-spawn`, `typescript` or `@typescript-eslint` |

**New finding (non-blocking).** The single `npm audit` finding is `minimatch@11.0.9` under the dev dependency `@typescript-eslint/typescript-estree`: GHSA-3924-r96c-gp9w, severity low, CVSS 3.7, CWE-1321, range `>=11.0.6 <=11.0.9`, `fixAvailable: true`. The advisory was published 2026-12-04T21:52:16Z. It is a development dependency, it is not in the standalone bundle, and no gate in the repository runs `npm audit` without `--omit=dev`. Recommendation: bump it in an ordinary dependency PR; do not fold it into WP-3, whose patch is verified against a fixed `package-lock.json`.

### 11.6 Branch protection and owner decisions

- `docs/reviews/pr108-branch-protection-assessment.md` (F-04, G-03, J5): `main` is unprotected, there are no rulesets, PR #108 has no review. The document lists the six check names that run on every pull request into `main` and can therefore be required, the thirteen that must not be required (path-filtered, scheduled, deployment, matrix-named, or produced by another app), the preconditions (WP-3 must land first), and a JSON payload for `PUT /branches/main/protection` that was **not** sent.
- `docs/reviews/pr108-owner-decisions-assessment.md` (J1–J10): the verified state of each decision, what the local work changes, and a recommendation. J1–J4, J9 and J10 are unchanged and need owner action; J5 has a payload, J6 and J7 have verified patches, J8 has the missing runbook paragraph.

### 11.7 Pass 3 — full regression from the final tree

| Step | Command | Exit | Duration | Result |
|---|---|---|---|---|
| 01 | identity | 0 | 1 s | HEAD `2f724b1`, index empty, better-sqlite3 in-memory query `{"x":2}`, bcrypt hash length 60 |
| 02 | `npm test` | 0 | 359 s | 307 files (305 passed, 2 skipped); 3,416 tests: **3,398 passed, 18 skipped, 0 failed** |
| 03 | `npm run lint` | 0 | 80 s | no findings |
| 04 | `npm run typecheck` | 0 | 40 s | clean |
| 05 | `npm run typecheck:tests` | 0 | 31 s | clean |
| 06 | `npm run build` | 0 | 105 s | compiled in 44 s; 442 static pages; standalone packaging; `queue-service.cjs` 1.1 MB, `realtime-service.cjs` 1.3 MB; "Verified standalone entrypoints and 12270 files" |
| 07 | standalone inspection | 0 | < 1 s | 82 packages; no `minimatch` in the vulnerable range |
| 08 | validators | 0 | < 1 s | checker 0 divergences; 14 workflows valid; 51 pinned refs; `bash -n`; real `ci-bun-audit.sh` exit 0 |
| 09 | audits | 0 | 3 s | `bun audit --audit-level=critical` 0; production npm gate 0; `npm audit --json` 1 (low, dev) as in §11.5; `npm ls cross-spawn` 0 |
| 10 | patch application | 0 | 1 s | WP-1 on `f2ea8e3`: applies, 38 declared paths = 38 reproduced byte for byte. WP-3 on `origin/main`: applies, `package.json`, `bun.lock`, `package-lock.json` identical to the working tree. No overlap with the files this task changed |
| 11 | final state | 0 | < 1 s | HEAD `2f724b1`, index empty, one worktree, no stash; 118 modified, 46 untracked |

The suite grew by exactly the three new files: 304 → 307 files and 3,349 → 3,398 passing tests (49 new), with the same 18 skips. The one Turbopack warning (`src/app/api/ecosystem/[slug]/route.ts:40`, dynamic filesystem access) is the same as in §5.1 and is outside this scope.

Step 10 was run twice. The first run's last check compared the patched paths with every working-tree modification, which by design includes the 38 uncommitted WP-1 paths; the check was corrected to compare with this task's file list and the step was re-run. The patch results were identical in both runs; `pass3/00-summary.txt` records both.

### 11.8 Corrections to earlier statements

1. **Mutation report §5.** "Five of the seven target files are byte-identical to the PR head `f2ea8e3`" is wrong; the number is **six**. Only `emergency.ts` is WP-1 modified (+114 / −32, blob `98f20a4e5a72` → `b42855b98f99`). `git diff f2ea8e3 -- src/lib/governance/emergency.ts` shows the file as deleted because it is untracked at the branch base `2f724b1`; the per-file blob comparison is authoritative. Corrected in `docs/reviews/pr108-wp1-mutation-verification.md`.
2. **`pass2` STEP 05, "native module better-sqlite3: loads".** A false positive of the inspect step, which only resolved the module. After `npm ci --ignore-scripts` there is no `better_sqlite3.node` and `new Database(':memory:')` throws "Could not locate the bindings file". The binding was built afterwards from source; a correction is appended to `artifacts/verification/pr108-post-remediation/pass2/03-npm-tree-and-audit.txt`. The line must not be cited as evidence.
3. **§5 step 09.** "3 packages resolve only via bun; 6 version-set divergences" was the old checker's output; see §11.3.
4. **`npm audit --json` (2026-12-04, exit 0, 0 vulnerabilities).** The same command on the same lockfile now exits 1 with one low finding (§11.5). The advisory was published at 2026-12-04T21:52:16Z, before the Pass-3 run at 22:24Z; whether the difference is registry cache propagation or timing was not verified.

### 11.9 Status after the remediation

| Item | Before | After |
|---|---|---|
| F-14 (lockfile drift) | PARTIALLY_FIXED | FIXED_AND_VERIFIED, local |
| G-08 (weekly audit could not fail) | BLOCKED | FIXED_AND_VERIFIED, local; not landed |
| F-05 / G-02 (Dependency Audit on `main` and on the PR) | BLOCKED | unchanged — WP-3 is still a patch |
| F-04 / G-03 (branch protection) | BLOCKED | unchanged — assessed, payload prepared, not executed |
| G-01, G-04, G-05 (production, staging) | NOT_VERIFIED | unchanged — not authorised |
| G-06 (J1–J4) | BLOCKED | unchanged — assessed |
| G-07 (Dependabot, secret scanning, code scanning) | BLOCKED | unchanged — API 403 |
| New | — | one low dev advisory (`minimatch`); no gate affected |

**Release gate: BLOCKED.** Recommendation (C) from the review is unchanged: hold the merge, land WP-3 on `main`, apply WP-1 and WP-3 to the PR branch, enable branch protection, run the staging acceptance plan, then merge and deploy.
