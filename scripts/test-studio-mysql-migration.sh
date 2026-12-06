#!/usr/bin/env bash
# CI-only acceptance for the Studio migration from the pinned pre-Studio schema.
# The MySQL service is ephemeral; this script refuses all other targets.
set -euo pipefail
set +x

[[ "${GITHUB_ACTIONS:-}" == true ]] || { echo 'Refusing: requires GitHub Actions.' >&2; exit 2; }
[[ "${MYSQL_DATABASE:-}" == alolabs_test ]] || { echo 'Refusing: MYSQL_DATABASE must be alolabs_test.' >&2; exit 2; }
[[ "${MYSQL_USER:-}" == agentos_ci ]] || { echo 'Refusing: MYSQL_USER must be the disposable CI account.' >&2; exit 2; }
[[ -n "${MYSQL_PASSWORD:-}" && -n "${MYSQL_TEST_URL:-}" && "${DATABASE_URL:-}" == "${MYSQL_TEST_URL}" ]] || { echo 'Refusing: disposable test DB variables are incomplete or inconsistent.' >&2; exit 2; }

node <<'NODE'
const url = new URL(process.env.MYSQL_TEST_URL);
if (url.protocol !== 'mysql:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || url.port !== '3306' || url.pathname !== '/alolabs_test') {
  throw new Error('Refusing a non-loopback alolabs_test MySQL URL.');
}
NODE

export MYSQL_PWD="$MYSQL_PASSWORD"
mysql_ci=(mysql --protocol=tcp --host=127.0.0.1 --port=3306 --user="$MYSQL_USER" --database="$MYSQL_DATABASE" --batch --skip-column-names)
forward=prisma/migrations/mysql/20261202_technology_innovation_studio.sql
rollback=prisma/migrations/mysql/20261202_technology_innovation_studio_rollback.sql

count_studio_tables() {
  "${mysql_ci[@]}" -e "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME LIKE 'TechnologyStudio%'"
}
assert_table_count() {
  local expected="$1" actual
  actual="$(count_studio_tables)"
  [[ "$actual" == "$expected" ]] || { echo "Expected $expected TechnologyStudio tables; found $actual." >&2; exit 1; }
}

run_with_diagnostic() {
  local label="$1" log_file status message
  shift
  log_file="$(mktemp /tmp/studio-mysql.XXXXXX.log)"
  if "$@" >"$log_file" 2>&1; then
    cat "$log_file"
    rm -f "$log_file"
    return 0
  else
    status=$?
    cat "$log_file" >&2
    message="$(tail -n 8 "$log_file" | tr '\n' ' ' | cut -c1-1000)"
    echo "::error title=${label}::${message}"
    rm -f "$log_file"
    return "$status"
  fi
}

assert_table_count 0
run_with_diagnostic 'Studio forward migration failed' "${mysql_ci[@]}" < "$forward"
assert_table_count 11

# Exercise actual Prisma reads/writes, tenant filter, uniqueness, baseline FK,
# transactional rollback and indexes against the just-migrated disposable DB.
run_with_diagnostic 'Studio Prisma acceptance failed' npx tsx scripts/test-studio-mysql-migration.ts

run_with_diagnostic 'Studio rollback migration failed' "${mysql_ci[@]}" < "$rollback"
assert_table_count 0
run_with_diagnostic 'Studio migration reapply failed' "${mysql_ci[@]}" < "$forward"
assert_table_count 11

server_version="$("${mysql_ci[@]}" -e 'SELECT VERSION()')"
echo "Studio migration forward/rollback/reapply: PASS"
echo "Database: ${MYSQL_DATABASE} (ephemeral service, CI-only account)"
echo "MySQL/MariaDB version: ${server_version}"
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  {
    echo '### Disposable Studio MySQL migration acceptance'
    echo
    echo "- Workflow run: ${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}"
    echo "- Commit SHA: ${GITHUB_SHA}"
    echo "- MySQL/MariaDB version: ${server_version}"
    echo '- Baseline: `prisma/baselines/schema.mysql.push.pre-studio-20261202.prisma` (pre-Studio branch-point schema)'
    echo '- Applied: Studio forward migration; ran Prisma acceptance; applied rollback; verified all 11 tables removed; reapplied forward migration.'
    echo '- Database: ephemeral `alolabs_test`; no production connection or credentials.'
  } >> "$GITHUB_STEP_SUMMARY"
fi
