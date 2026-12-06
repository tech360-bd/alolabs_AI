# PR #108 — Branch protection assessment (F-04, G-03, J5)

**Date:** 2026-12-05 (UTC). **Repository:** `tech360-bd/alolabs_AI`. **Branch assessed:** `main`.
**Scope:** read-only assessment and a proposal. **Nothing on GitHub was changed** — no protection, ruleset, check, review or setting was created, updated or deleted. Every command below that would change a setting is marked *not executed*.

| Item | Value |
|---|---|
| Evidence | `artifacts/branch-protection/branch-protection-raw.txt`, `artifacts/branch-protection/checks-and-pr.txt`, `artifacts/branch-protection/check-run-apps.txt` (all read-only `gh api` output) |
| Current state of `main` | **Unprotected.** No required checks, no required reviews, no rulesets |
| State of PR #108 | OPEN, not draft, `MERGEABLE`, `UNSTABLE`, **no reviews**, base `main`, head `f2ea8e3` |
| Finding | F-04 (Medium) — "`main` is unprotected; PR #108 has no review" — **still open** |
| Gate | G-03 — **BLOCKED**; this is an owner action on GitHub |
| Owner decision | J5 — enable protection with required checks and one reviewer |

## 1. What was read (VERIFIED, read-only)

| Query | Result |
|---|---|
| `GET /repos/tech360-bd/alolabs_AI/branches/main` | `protected: false`; `protection.enabled: false`; `required_status_checks.checks: []`, `contexts: []`, `enforcement_level: "off"` |
| `GET /repos/tech360-bd/alolabs_AI/branches/main/protection` | **HTTP 403** — "Resource not accessible by integration". The session's GitHub credential has no administration permission, so the detailed protection object cannot be read. It is not needed: the branch object above is authoritative that no protection exists. |
| `GET /repos/tech360-bd/alolabs_AI/rules/branches/main` | `[]` |
| `GET /repos/tech360-bd/alolabs_AI/rulesets` | `[]` |
| `GET /repos/tech360-bd/alolabs_AI` | public; owner `tech360-bd` is a user account, not an organisation; default branch `main`; merge commit, squash and rebase all allowed; `delete_branch_on_merge: true`; `allow_force_pushes: null` (the field is only populated for a protected default branch) |
| `GET /repos/tech360-bd/alolabs_AI/commits/f2ea8e3/check-runs` | seven distinct check names; six from the GitHub Actions app (id 15368), one (`CodeQL`) from GitHub Advanced Security (id 57789) |
| `gh pr view 108` | no reviews, `reviewDecision` empty; `mergeStateStatus: UNSTABLE` (a failing check that is not *required* does not block a merge) |
| `git ls-files .github/CODEOWNERS` | no CODEOWNERS file |

**Consequence.** Any account with write access can push directly to `main`, force-push it, or merge a pull request with failing checks and no review. The red "Dependency Audit" on PR #108 does not prevent a merge today, because no check is required. This is the mechanism by which the WP-1 and WP-3 work could be landed without any independent verification.

## 2. Which checks can be required

A required status check is matched by its **check-run name** (and, optionally, by the app that produced it). A check that does not run on a pull request stays in the "Expected" state and blocks the merge, so only checks that run on **every** pull request into `main` may be required. The table below is derived from the `on:` triggers and job `name:` values in `.github/workflows/*.yml` (14 workflows, all validated by `node scripts/validate-workflows.mjs`).

### 2.1 Recommended as required (run on every PR into `main`)

| Check name (exact) | Workflow | Job id | Source app | State on PR head `f2ea8e3` |
|---|---|---|---|---|
| `TypeScript, tests, lint, and build` | `ci.yml` (CI) | `quality` | GitHub Actions | success |
| `Login and MFA (isolated Chromium)` | `ci.yml` (CI) | `login-browser` | GitHub Actions | success |
| `Analyze (javascript-typescript)` | `codeql.yml` (CodeQL Static Analysis) | `analyze` | GitHub Actions | success |
| `Secret Scan` | `security.yml` (Security Scan) | `secret-scan` | GitHub Actions | success |
| `Dependency Review` | `supply-chain.yml` (Supply Chain) | `dependency-review` | GitHub Actions | success |
| `Dependency Audit` | `security.yml` (Security Scan) | `dependency-audit` | GitHub Actions | **failure** — see §3 |

`ci.yml` also contains the production gate `npm audit --omit=dev --audit-level=moderate` (line 89), which is part of the `TypeScript, tests, lint, and build` job; it exits 0 on the current tree.

### 2.2 Must not be required (they do not run on every PR)

| Check name | Workflow | Trigger | Why it cannot be required |
|---|---|---|---|
| `MySQL schema, client, and real read/write` | `mysql.yml` | push/PR **with path filter** (deploy scripts, Prisma, DB adapters) | Skipped on most PRs → "Expected" → merge blocked |
| `Redis shared state and gateway cancellation (ephemeral)` | `redis.yml` | push/PR **with path filter** | same |
| `Resolve platform matrix`, `Backup/restore integration — ${{ matrix.os }}` | `backup-portability.yml` | push/PR **with path filter**; the second name contains a matrix expression | same; the name is not a literal |
| `CI quality and production safety hard-gates` | `deploy.yml` | push to `main`, `workflow_dispatch` | Post-merge gate on `main`; never runs on a PR |
| `Deploy configuration (production bridge)`, `Deploy production` | `deploy.yml` | `workflow_dispatch` with confirmation | Deployment jobs; never on a PR |
| `Run verified server-side backup` | `backup.yml` | schedule, `workflow_dispatch` | Scheduled only |
| `Ask the application for backup health` | `backup-monitor.yml` | schedule, `workflow_dispatch` | Scheduled only |
| `Build & Push Docker Image` | `docker.yml` | tag push `v*`, `workflow_dispatch` | Not a PR check |
| `Apply configuration on the host` | `environment-apply.yml` | `workflow_dispatch` | Not a PR check |
| `Dependency Audit` (weekly) | `security-scan.yml` | schedule, `workflow_dispatch` | Same **name** as the PR check — see §2.3 |
| `CodeQL` | GitHub Advanced Security | code scanning | Separate app (57789); require `Analyze (javascript-typescript)` instead |

### 2.3 One name, two workflows

The job name `Dependency Audit` is used by `security.yml` (push, pull request, schedule, dispatch) **and** by `security-scan.yml` (weekly schedule, dispatch). On a pull request only `security.yml` runs, so a required check of that name is satisfied by the PR run. A manual run of the weekly workflow on the PR head would create a second check run with the same name on the same commit, which GitHub also accepts for a required check. Both jobs perform the same audit (`bun audit --audit-level=critical`; the weekly one through `scripts/ci-bun-audit.sh`), so the ambiguity is not a bypass today. **Recommendation (owner decision, not executed):** rename the weekly job to `Dependency Audit (weekly deep)` before enabling protection, so that each required name has exactly one producer. Renaming is cosmetic and does not change what is executed.

## 3. Preconditions — what must be true before protection is switched on

1. **`Dependency Audit` must be green.** It fails on `main` (`99bfaf5`, 2026-12-03T18:29:58Z) and twice on the PR head (push and pull_request runs, 2026-12-03T20:47Z). The cause is `bun.lock` pinning `cross-spawn@7.0.6` (critical advisory GHSA-ghv9-86vm-4v8m); the fix is WP-3 (`artifacts/patches/wp-3-cross-spawn-dependency-fix.patch`), which is verified locally but **not landed**. If protection is enabled first, every PR is blocked until WP-3 lands; if WP-3 lands first, `Dependency Audit` becomes required and green.
2. **The PR branch must carry WP-3 as well.** `package.json`, `bun.lock` and `package-lock.json` are identical on `main` and on `f2ea8e3`, so the same two-file change applies to the PR branch; until it is applied there, the PR's own `Dependency Audit` stays red.
3. **Do not add the path-filtered or scheduled checks** in §2.2. On `main` at `99bfaf5` three of them are red anyway (`MySQL …`, `Redis …`, `Run verified server-side backup` at 2026-12-04T02:38:37Z); requiring any of them would block all merges until they are fixed.
4. **Decide on `strict`.** `strict: true` requires the head branch to be up to date with `main` before merging, so the checks are run on a tree that already contains `main`. It prevents a PR from passing on a stale base, at the cost of an extra update for every merge. For a single-maintainer repository `strict: false` is the lighter choice, but then the merge uses the last tested head, which may be behind `main`. Either is defensible; the proposal below uses `true` because the review's concern is unreviewed landing.
5. **Decide on `enforce_admins`.** `true` (the UI's "Do not allow bypassing the above settings") means the owner cannot bypass the checks or the review requirement. `false` leaves an override — direct pushes and the "merge without waiting for requirements" button — for the one account most able to cause damage. The proposal uses `true`.

## 4. Proposal (NOT EXECUTED)

Classic branch protection on `main`, one reviewer, six required checks, no force pushes, no deletions, conversations resolved. Replace `strict` and `enforce_admins` with the decisions from §3.4 and §3.5 if you choose differently.

```json
{
  "required_status_checks": {
    "strict": true,
    "checks": [
      { "context": "TypeScript, tests, lint, and build", "app_id": 15368 },
      { "context": "Login and MFA (isolated Chromium)", "app_id": 15368 },
      { "context": "Analyze (javascript-typescript)", "app_id": 15368 },
      { "context": "Secret Scan", "app_id": 15368 },
      { "context": "Dependency Review", "app_id": 15368 },
      { "context": "Dependency Audit", "app_id": 15368 }
    ]
  },
  "enforce_admins": true,
  "required_pull_request_reviews": {
    "dismiss_stale_reviews": true,
    "require_code_owner_reviews": false,
    "required_approving_review_count": 1
  },
  "restrictions": null,
  "required_linear_history": false,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": true,
  "lock_branch": false,
  "allow_fork_syncing": false
}
```

`app_id: 15368` is the GitHub Actions app as reported by the check runs on `f2ea8e3` (`artifacts/branch-protection/check-run-apps.txt`); it pins each required check to the Actions app so that a same-named check from another integration cannot satisfy it.

Apply it with an account that has administration permission (the session credential returned 403):

```
gh api -X PUT repos/tech360-bd/alolabs_AI/branches/main/protection \
  -H "Accept: application/vnd.github+json" --input protection.json
```

`restrictions: null` means "no push restrictions by actor"; the repository is public and owned by a user account (`owner.type: "User"`), so there is no team to restrict to.

**Alternative: a repository ruleset.** `/rulesets` is empty. A ruleset with the same six required checks, a pull-request rule (one approval, dismiss stale) and a block on force push and deletion achieves the same result and can carry a bypass list for emergencies. It is a better long-term choice if more branches (`develop`, `arena/**`) are to be covered; classic protection is the smaller change for `main` alone.

### 4.1 What the owner should see afterwards

```
gh api repos/tech360-bd/alolabs_AI/branches/main --jq '{protected, protection}'
gh api repos/tech360-bd/alolabs_AI/branches/main/protection --jq '{checks: .required_status_checks.checks, reviews: .required_pull_request_reviews, enforce_admins, allow_force_pushes, allow_deletions}'
```

Expected: `protected: true`; six contexts with `app_id: 15368`; `required_approving_review_count: 1`; `allow_force_pushes: false`; `allow_deletions: false`. The second command will only work for a credential with administration permission.

### 4.2 Effect on PR #108

Once protection is on, PR #108 cannot be merged until `Dependency Audit` is green (WP-3 applied to the branch) and one approving review exists. `UNSTABLE` becomes blocking for the checks that are required; the three red checks on `main` (§3.3) are not required and therefore do not block the PR.

## 5. Not verified

- The detailed protection object (`GET …/protection` → 403). The branch object and the two empty ruleset listings are sufficient to conclude that `main` is unprotected. The owner is a user account (`owner.type: "User"`), so no organisation-level policy can apply.
- Whether the owner's account can administer the repository (not tested; the session credential cannot).
- No CODEOWNERS file exists, so `require_code_owner_reviews` would have no effect; the proposal leaves it `false`.
- Check-run names on future commits: the names come from the workflow files at the time of the assessment. Changing a job `name:` in a workflow changes the check name and silently drops the required check; re-run §2 after any workflow rename.

## 6. Recommendation

Enable branch protection on `main` with the six checks in §4, one approving review, no force pushes and no deletions — **after** WP-3 has landed, so that the first protected state is a green one. Until then, treat every direct push to `main` as unreviewed: the WP-1 and WP-3 patches in `artifacts/patches/` are verified only by local execution in this session.
