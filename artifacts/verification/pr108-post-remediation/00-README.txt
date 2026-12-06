Post-verification remediation evidence for PR #108 (tech360-bd/alolabs_AI)
Captured 2026-12-05 (UTC) on branch arena/fe339399-alolabs-ai at
2f724b1cd697072366ea77c8588a233380212e0a. origin/main 99bfaf53e254a51b75def9881f2c4e6d4c6455bd.
Nothing was committed, pushed, merged or deployed; no GitHub setting was changed.

Why .txt: .gitignore ignores *.log, and ignored files did not survive earlier sandbox
resets. The four pass-2 logs that were first written as .log were renamed to .txt.

pass1/  implementation review and targeted tests (05:51–05:58Z)
  00-summary.txt              step list and exit codes
  01-f14-before.txt           checker output and hashes before the change
  02-changed-files.txt        status, diffstat, sha256 of the changed files, workflow diff
  03-targeted-tests.txt       check-lockfiles 16, ci-bun-audit 17, workflow-audit-exit-status 16
  04-validators.txt           checker, both workflow validators, bash -n, real ci-bun-audit run
  05-preservation.txt         patch hashes, the seven mutation targets and three suites, status diff
  06-typechecks.txt           npm run typecheck and npm run typecheck:tests
  07-f14-after.txt            checker output and hashes after the change (symmetric to 01)
  08-exposure-state.txt       local read-only counts for J1–J4 (no value printed)

pass2/  WP-3 dependency path on npm and bun (05:35–06:03Z)
  00-summary.txt              what each file answers and its result
  01 … 09                     scripts-enabled npm ci (fails on sandbox network), npm ci
                              --ignore-scripts, installed tree and audit, top-level diff, native
                              rebuild, full version-set comparison, package-lock-only experiment,
                              frozen bun install, in-place audit commands

pass3/  full independent regression from the final tree (06:02–06:13Z)
  00-summary.txt              step list and exit codes (step 10 was re-run; see the log header)
  01 … 11                     identity, npm test, lint, typecheck, typecheck:tests, build,
                              standalone-bundle inspection, validators, audits, patch application,
                              final state

00-git-status-short.txt       git status --short at the end of pass 3 (164 lines)

Reports
  docs/reviews/pr108-wp1-wp3-final-implementation-report.md   §11 is the post-remediation record
  docs/reviews/pr108-branch-protection-assessment.md          F-04 / G-03 / J5
  docs/reviews/pr108-owner-decisions-assessment.md            J1–J10
  docs/reviews/pr108-wp1-mutation-verification.md             §5 count corrected (six, not five)
