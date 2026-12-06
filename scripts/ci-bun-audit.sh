#!/usr/bin/env bash
#
# ci-bun-audit — run `bun audit` for a security workflow without losing its
# exit status.
#
# WHY THIS EXISTS
#   .github/workflows/security-scan.yml ran the weekly deep audit as
#
#       bun audit --audit-level=critical 2>&1 | tee audit-results.txt
#
#   A pipeline's exit status is the status of its LAST command. `tee` succeeds
#   even when `bun audit` reports a critical advisory (exit 1), so the step, the
#   job and the workflow stayed green: the audit could not fail. This script is
#   the one implementation of that step. security-scan.yml calls it, and
#   __tests__/unit/scripts/ci-bun-audit.test.ts executes it with a stub `bun` on
#   PATH so the contract below cannot regress silently.
#
# CONTRACT
#   exit 0    `bun audit` exited 0 and wrote its report. The audit is clean.
#   exit N    `bun audit` exited N (1 = advisories at or above the audit level).
#             The job fails with that status; there is no fallback that turns a
#             failed audit into a success.
#   exit 2    The result cannot be trusted, so it is treated as a failure:
#             bun.lock is missing or is not a bun lockfile, `bun` is not on
#             PATH, or the audit produced no report. A missing report is never
#             a clean audit.
#
# ENVIRONMENT (both optional)
#   BUN_AUDIT_LEVEL     lowest severity to report     (default: critical)
#   BUN_AUDIT_RESULTS   where the report is written  (default: audit-results.txt)
#
set -euo pipefail

level="${BUN_AUDIT_LEVEL:-critical}"
results="${BUN_AUDIT_RESULTS:-audit-results.txt}"
lockfile="bun.lock"

# `bun audit` has no lockfile flag: it resolves the project from the working
# directory and reads that project's bun.lock. Auditing "whatever lockfile
# happens to be in the current directory" is how the wrong tree gets audited,
# so the audit always runs in the repository that contains this script, and the
# lockfile is verified before bun is invoked.
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
repo_root="$(cd -- "${script_dir}/.." && pwd -P)"
cd -- "$repo_root"

fail_untrusted() {
  printf 'ci-bun-audit: %s\n' "$1" >&2
  printf 'ci-bun-audit: treating this as a failed audit\n' >&2
  exit 2
}

[[ -f "$lockfile" ]] || fail_untrusted "lockfile '${lockfile}' not found in ${repo_root}"
[[ -s "$lockfile" ]] || fail_untrusted "lockfile '${lockfile}' is empty"
grep -q '"lockfileVersion"' "$lockfile" || fail_untrusted "lockfile '${lockfile}' is not a bun lockfile"
command -v bun >/dev/null 2>&1 || fail_untrusted "bun is not on PATH"

# No pipeline: the exit status is taken from bun itself, not from a writer.
status=0
bun audit --audit-level="$level" >"$results" 2>&1 || status=$?

# Show the report in the step log; the artifact receives the same bytes.
cat -- "$results"

# A clean audit prints only its banner, so an empty report — or one without the
# banner — means the audit did not run, not that nothing was found.
[[ -s "$results" ]] || fail_untrusted "bun audit exited ${status} but wrote no report (${results})"
grep -q 'bun audit' "$results" ||
  fail_untrusted "report ${results} does not contain the bun audit banner; the audit did not run"

if [[ "$status" -ne 0 ]]; then
  printf 'ci-bun-audit: bun audit exited %s — failing the job\n' "$status" >&2
  exit "$status"
fi

printf 'ci-bun-audit: bun audit exited 0 — no advisories at or above %s\n' "$level"
