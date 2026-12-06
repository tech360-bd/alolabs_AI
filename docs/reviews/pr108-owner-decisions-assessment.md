# PR #108 — Owner decisions J1–J10: current state and recommendation

**Date:** 2026-12-05 (UTC). **Repository:** `tech360-bd/alolabs_AI`. **Working branch:** `arena/fe339399-alolabs-ai` at `2f724b1cd697072366ea77c8588a233380212e0a`.
**Scope:** assessment only. **No remote setting, no repository visibility, no history, no file in `main` or in PR #108 was changed.** The decisions themselves are the owner's; this document records what is true now, what this session's local work changes about each decision, and what I recommend.

Source of the decisions: `docs/reviews/2026-12-03-pr108-final-security-review.md` §J (and §E for J1–J4, §G.3 for J10, §B.1 for J5, §F.2 for J6, §C.4.2 for J7, §I G5 for J8, §E.5 for J9).

| # | Decision | Status after this session | Owner action still required |
|---|---|---|---|
| J1 | History rewrite for the archives and `audit/alo-labs` | **Unchanged** — items still in `main`, in the PR head and in the working tree | Decide keep / rewrite |
| J2 | Repository visibility | **Unchanged** — public | Decide public / private |
| J3 | Origin address | **Unchanged** — 10 occurrences in 4 tracked files | Remove from docs; restrict origin access |
| J4 | Personal data in `audit/alo-labs` | **Unchanged** — 36 tracked entries | Review, then remove or redact |
| J5 | Branch protection on `main` | **Assessed** — `main` unprotected; proposal written | Enable (after WP-3 lands) |
| J6 | Dependency fix on `main` | **Verified locally, not landed** — new evidence added | Land WP-3 on `main`, then on the PR branch |
| J7 | Outbound bypasses (F-02) | **Fixed locally, not landed** (WP-1) | Land WP-1; do not accept the gap |
| J8 | "Stop all" revokes the owner's session | **Behaviour kept; documentation missing** — text supplied below | Add the text to the runbook |
| J9 | Artifact retention | **Unchanged** — 252 browser-evidence artifacts, 206.7 MB, 14-day retention | Shorten or stop uploading |
| J10 | Production verification window | **Not authorised** — no production access in this session | Authorise the read-only commands (review G.3) |

Evidence: `artifacts/verification/pr108-post-remediation/pass1/08-exposure-state.txt` (local, read-only; counts only), `artifacts/branch-protection/*.txt` (read-only `gh api`), `artifacts/verification/pr108-post-remediation/pass2/*` (dependency path), `docs/reviews/pr108-branch-protection-assessment.md` (J5).

## J1 — History rewrite for the archives and `audit/alo-labs`

**State (VERIFIED 2026-12-05, local):** `download/alolabs-aismh-full-project.zip` (blob `753f520d4aba`), `download/alolabs-agent-hub-2000-agents-production.tar.gz` (blob `87a1962046ad`) and `audit/alo-labs` (36 tracked entries, including `.env.example` blob `26e173b42205`) are present at the branch base `2f724b1`, on `origin/main` `99bfaf5`, on the PR head `f2ea8e3` and in the working tree, with identical blob ids on all three refs. Nothing has been removed since the review.

**What a rewrite does and does not do (from review E.7):** it requires a force-push to every ref, is irreversible for other clones, does not remove the copy in the public fork, and does not remove objects already cached or cloned. The fork's copy is the reason a rewrite alone cannot close the exposure.

**Recommendation:** separate the two questions.
1. *Remove from HEAD in a normal commit — now, independent of the rewrite decision.* It is reversible, reviewable, and stops the files from being served at the current ref. It is the only step that can be verified by this kind of review.
2. *Then decide on the rewrite.* My view is unchanged: a rewrite is worth doing only if the material is judged to require it (J4), and it must be accompanied by the fork takedown or contact in J4, because the rewrite does not reach the fork.

**Not done here:** no file was deleted, and no history was rewritten.

## J2 — Repository visibility

**State (VERIFIED 2026-12-05, read-only API):** `visibility: "public"`, owner `tech360-bd` is a user account, default branch `main`, not archived, not a fork.

**Recommendation:** make the repository private unless it is intended to be open source. Private removes all future exposure (new commits, issues, artifacts, the Actions log) and makes the remaining history less discoverable, at the cost of making the fork's divergence irrelevant to this repository's access control. It does **not** remove the public fork or any cached copy. This is a one-setting change with no code impact; it should be done before J1's removal commit only if the owner wants the removal to be invisible.

## J3 — Origin address

**State (VERIFIED 2026-12-05, counts only):** the production origin address still occurs 10 times in 4 tracked files at HEAD — `DEPLOY_AUTOLIVE_VERIFICATION.md` (2), `audit/alo-labs/.env.example` (4), `audit/alo-labs/DEPLOYMENT.md` (3), `audit/alo-labs/docker-compose.yml` (1). No value is printed in this document or in any artifact.

**Recommendation:** remove the address from `DEPLOY_AUTOLIVE_VERIFICATION.md` (replace with a placeholder such as `<PRODUCTION_HOST>`) and delete `audit/alo-labs` under J4, which removes the other three files in one step. Restricting direct access to the origin (so that only Cloudflare can reach it) is an owner action on the host and the edge, outside this repository; until it is done, the address remains useful to an attacker even after the docs are cleaned.

## J4 — Personal data in `audit/alo-labs`

**State (VERIFIED 2026-12-05, local):** the directory is unchanged: 36 tracked entries at HEAD, present on `main` and on the PR head. The review's content assessment (E.3) stands: consumer email addresses in `server.ts`, `data.ts` and the CRM template; five public IP literals; the origin address.

**Recommendation:** the owner should review the addresses and then remove the directory in a normal commit (same commit as J3's doc cleanup). Removal from HEAD does not remove them from history or from the fork; for the fork, contact the fork owner or use GitHub's takedown process for personal data. Note that the fork's owner is a write collaborator on this repository (review E.6; not re-verified in this session), which makes a direct request the fastest route.

## J5 — Branch protection on `main`

**State (VERIFIED 2026-12-05, read-only API):** `main` is unprotected; no required checks, no rulesets, PR #108 has no review. Full assessment, the exact six check names, the preconditions and the JSON payload: `docs/reviews/pr108-branch-protection-assessment.md`.

**Recommendation:** enable protection with the six required checks, one approving review, no force pushes and no deletions — after WP-3 has landed, so the first protected state is green. `Dependency Audit` is one of the six and is red until WP-3 is on both `main` and the PR branch.

## J6 — Dependency fix on `main`

**State:** WP-3 (`artifacts/patches/wp-3-cross-spawn-dependency-fix.patch`, base `99bfaf5`, 2 files, +4/−2) is prepared and verified; it is **not landed**. This session added the following evidence (`artifacts/verification/pr108-post-remediation/pass2/`):

| Check | Result |
|---|---|
| `bun install --frozen-lockfile` in an isolated directory from the patched `bun.lock` | exit 0 — 780 packages; `bun audit` 0 findings; `cross-spawn@7.1.2`, root TypeScript 5.9.3, workspace TypeScript 7.0.2, workspace symlinks correct |
| `npm ci --ignore-scripts` from the unchanged `package-lock.json` | exit 0 — 790 packages added; workspace links `alo-queue-service`, `alolabs-realtime-service`, `@alolabs/build-typecheck` correct; `cross-spawn@7.1.2 overridden` under `eslint@9.39.5` |
| `npm install --package-lock-only` in a throwaway copy | exit 0, **0 changed lines** — npm writes no `overrides` record into `package-lock.json`; the override lives in `package.json` and npm applies it at resolution time (`npm ls` reports `overridden`). `package-lock.json` already pinned 7.1.2, so no lockfile change is needed on the npm side |
| Installed-tree comparison, npm tree vs bun tree (linux-x64) | 0 packages with a different version set; npm-only `@emnapi/runtime@1.11.3` and `@img/sharp-wasm32@0.35.5`, which `npm ls` reports as **extraneous** — they are the hoisted dependencies of `@img/sharp-freebsd-wasm32` / `@img/sharp-webcontainers-wasm32`, whose parents are not installed on linux-x64, and neither package declares an `os`/`cpu` constraint, so npm installs them and bun does not; 9 packages at a different nesting depth with identical versions (hoisting only) |
| `npm audit --omit=dev --audit-level=moderate` (the `ci.yml:89` / `deploy.yml:63` gate) | exit 0 — "found 0 vulnerabilities" |
| `bun audit --audit-level=critical` (the `security.yml` step) | exit 0 |
| `node scripts/check-lockfiles.mjs` | exit 0 — 0 version-set divergences, 5 platform-excluded differences (F-14 closed locally) |

**New, non-blocking finding:** `npm audit --json` now reports **1 low** vulnerability — `minimatch@11.0.9` under the dev dependency `@typescript-eslint/typescript-estree` (GHSA-3924-r96c-gp9w, CVSS 3.7, CWE-1321, range `>=11.0.6 <=11.0.9`, `fixAvailable: true`). The advisory was published 2026-12-04T21:52:16Z. It is a development dependency; the production gate above ignores dev dependencies and is green; the root `minimatch@3.1.5` is not affected. The earlier Pass-3 run (2026-12-04T22:24–22:35Z) recorded 0 vulnerabilities for the same lockfile; whether that is registry cache propagation or timing was not verified. **Recommendation:** bump the dev dependency chain in a separate, ordinary dependency PR; do not fold it into WP-3, whose patch is verified against a fixed `package-lock.json`.

**Recommendation on J6 itself:** unchanged — add the `cross-spawn` override and refresh `bun.lock` (WP-3), on `main` first and then on the PR branch. The WP-3 patch is the exact change; no other manifest or lockfile edit is needed.

**Not verified:** the scripts-enabled `npm ci` used by `Dockerfile:10` cannot complete in this sandbox (the prebuilt-binary download fails certificate verification and node-gyp cannot download headers). Each native step was verified individually with local headers: `better-sqlite3` rebuilt from source and answered an in-memory query; `bcrypt` produced a 60-byte hash. The Dockerfile builder installs `python3 make g++` (line 5) for exactly this path.

## J7 — Outbound bypasses (F-02)

**State:** fixed in the working tree by WP-1 and verified by the full suite (Pass 3 of the previous session: 3,349 passed / 18 skipped). The nine outbound paths that could bypass the communication stop are now gated (traceability R-11): the WhatsApp inbox reply, the voice call route, the v1 voice call route, the public contact form, the password-reset email, the webhook dispatcher, operator notifications, the httpsms connector and the voice call service, with `src/lib/voice/api-helpers.ts` and `src/lib/v1.ts` carrying the shared checks. **Not landed.**

**Recommendation:** unchanged — fix in code, do not accept with compensating controls. A communication stop that still sends messages is not a stop. This is the same patch set as F-01 and F-03; land them together.

## J8 — "Stop all" revokes the owner's session

**State (VERIFIED in code):** `revoke_sessions` writes a revocation floor from the database clock (`src/lib/governance/emergency.ts:283–296`), marks every unrevoked session row revoked and deletes the legacy session rows; session verification refuses any session created at or before the floor (`src/lib/auth.ts:285–286` and `:376–379`). There is no exemption for the acting owner, so **the owner who presses "stop all" is signed out** and must sign in again. The behaviour is deliberate (an attacker who has the owner's session must not keep it).

**Gap:** nothing in `docs/` states this. A responder who does not know it will think the console is broken.

**Recommendation:** keep the behaviour; add the following to the operations runbook (for example `docs/operations/ROLLBACK_RUNBOOK.md` or a new emergency-controls runbook), and rehearse it as scenario S11 of the staging plan.

> **Revoke sessions — the acting owner is signed out.** Engaging *Revoke all sessions* (or *Stop all*) invalidates every session, including the one you are using. The request completes and the audit event is written; your next request is refused and you are returned to the sign-in page. Sign in again to continue. This is intentional: a stolen owner session must not survive the control that was meant to remove it. Before engaging it, make sure you can complete the sign-in (password, and the MFA device).

**Not done here:** no runbook was edited; the paragraph above is supplied for the owner to place.

## J9 — Artifact retention

**State (VERIFIED 2026-12-05, read-only API):** unchanged from the review.

| Artifact | Count | Bytes | Latest | Earliest expiry |
|---|---|---|---|---|
| `command-center-browser-evidence` | 252 | 206,664,788 | 2026-12-03T20:49:09Z | 2026-12-09T19:06:44Z |
| `gitleaks-results.sarif` | 556 | 256,815 | 2026-12-03T20:46:43Z | 2027-01-10T23:46:49Z |
| `dependency-audit` | 2 | 434 | 2026-11-30T18:30:30Z | 2026-12-07T17:31:01Z |
| `model-discovery-2026-11-16` / `-11-23` / `-11-30` | 1 each | 11,210 | 2026-11-30 | 2027-02-28 |

The upload step is `.github/workflows/ci.yml:287–293`: `if: always()`, `retention-days: 14`. The `production-safety-scripts` artifact (1-day retention) has expired and is no longer listed, which confirms that retention is enforced.

**Recommendation:** shorten the browser-evidence retention to 2–3 days, and upload only on failure (`if: failure()`), or strip the screenshots to the failing scenario. 252 artifacts within the 14-day window — about 18 per day — are full-page screenshots with seeded data, downloadable by anyone with a GitHub account while the repository is public (J2). The SARIF files are small and are the evidence for the secret scan; they can stay. This is a two-line workflow change; it was **not** made here because J9 is an owner decision and the change alters what CI retains.

## J10 — Production verification window

**State:** not authorised. No production host, service, database, Redis, Nginx, PM2 or log was observed in this session, and no connection was attempted. G-01, G-04 and G-05 of the release gate remain NOT_VERIFIED for this reason.

**Recommendation:** authorise the twelve read-only commands in review G.3 for a defined window, run them as the deploy user, and record the output verbatim with no secret values. They are read-only by construction, and the prohibition list (no `git pull`, no restart, no database or Redis write, no deletion) is explicit. Without them the release decision cannot be evidence-based; with them, the deployed revision, the emergency rows, the audit trail and the schedulers become known facts.

## Cross-cutting note

Four of the ten decisions (J1–J4) are about content that is still in the repository, and one (J10) needs access that this session does not have; none of them can be progressed by local work. Three (J5, J6, J7) now have a verified, ready-to-apply artefact — the protection payload, the WP-3 patch and the WP-1 patch — and one (J8) has the missing text. The single most valuable next action is to land WP-3 on `main`, because it turns the first required check green and makes branch protection safe to enable.
