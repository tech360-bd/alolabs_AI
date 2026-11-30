# Rollback Runbook

**Audience:** the operator on call.
**Verified against:** `deploy/scripts/deploy.sh`, `deploy/scripts/lib/release-pointer.sh`,
`deploy/scripts/restore.sh`, `prisma/migrations/mysql/`.
**Date:** 2026-11-30

Two independent things can need rolling back: **the application** (a bad release) and
**the schema** (a migration). They have different mechanisms and different risk. Do the
application first if both are in play — it is the faster way to stop the bleeding, and the
additive migrations in this branch are forward-compatible with the previous release.

---

## 0. First: what is actually broken?

Do not roll back on a symptom before identifying the layer.

```bash
# 1. Is the process serving?
curl -fsS http://127.0.0.1:3011/api/health/live    || echo "process not live"
curl -fsS http://127.0.0.1:3011/api/health/ready   || echo "not ready"
curl -fsS http://127.0.0.1:3011/api/health/deep    || echo "deep check failed"

# 2. Which release is live, and is it the one you think?
readlink -f /opt/alo-labs-ai-eos/releases/current
cat /opt/alo-labs-ai-eos/releases/current/REVISION 2>/dev/null

# 3. What does the process actually think it is running?
pm2 describe alo-labs-ai-eos | sed -n '/script path/,+2p'

# 4. Schema state
cd /opt/alo-labs-ai-eos/releases/current && bunx prisma migrate status
```

`pm2 describe` matters because of a real trap documented in `release-pointer.sh`: in fork
mode `startOrReload` **retains the previous absolute `pm_exec_path`**. A "restart" can
therefore leave the old release running while the symlink points at the new one. The
script deletes and re-registers the process for exactly this reason. If you restart by
hand, verify the script path changed.

---

## 1. Application rollback (preferred)

The deploy uses a symlinked release pointer: `releases/current` → `releases/<commit>`.
Rolling back is repointing it. No file is rewritten, so rollback is fast and the failed
release stays on disk for forensics.

```bash
cd /opt/alo-labs-ai-eos/releases
ls -1dt */ | head -5        # most recent releases, newest first

# Pick the last known-good directory. Do NOT guess — confirm it served traffic.
readlink -f current

# Repoint (atomic within the same filesystem, which release-pointer.sh enforces)
ln -sfn /opt/alo-labs-ai-eos/releases/<GOOD_COMMIT> /tmp/current.new
mv -Tf /tmp/current.new /opt/alo-labs-ai-eos/releases/current

# Re-register the process from the RESTORED release's ecosystem file.
# pm2 delete is required — see the pm_exec_path note in §0.
pm2 delete alo-labs-ai-eos
pm2 start /opt/alo-labs-ai-eos/releases/current/ecosystem.config.js --only alo-labs-ai-eos

# Verify it is serving the restored release, not merely running
curl -fsS http://127.0.0.1:3011/api/health/ready
readlink -f /opt/alo-labs-ai-eos/releases/current
```

### Automatic rollback already exists

`deploy.sh` installs an `EXIT` trap (`finish_release` in `release-pointer.sh`) that
re-activates the previous release if a deploy fails after activation but before
completion, then records `rolled_back`. If you find the host already rolled back, do not
repeat it — check the deploy log for why:

```bash
journalctl -u alo-deploy --since "1 hour ago" | tail -100
# or, if deployed via the GitHub workflow, the run log
```

If the trap could not restore the release it records `rollback_failed` and prints
`CRITICAL: rollback not verified; operator intervention required`. That message means
you are in this section manually, now.

---

## 2. Schema rollback

**Read this before running any SQL.** Production migrations require explicit
authorization and are never automatic — that is a standing constraint, not a preference.

### 2.1 What this branch added

| Forward | Rollback | Destructive on the way back? |
|---|---|---|
| `20261130_quota_period_start.sql` | `20261130_quota_period_start_rollback.sql` | Drops one nullable column |
| `20261130_agent_autonomy.sql` | `20261130_agent_autonomy_rollback.sql` | Drops two columns |

Both forward migrations are **additive** (nullable columns, defaulted), so the previous
release runs correctly against the new schema. **This is why application rollback first
is safe** — you do not need to reverse the schema to restore the old app.

That property is worth stating explicitly, because it is what makes the common incident
("the new release is bad") a one-command fix rather than a schema operation.

### 2.2 Rolling the schema back

Only when the schema itself is the problem, and only with authorization.

```bash
# 1. BACK UP FIRST. Non-negotiable. The backup must verify before you proceed.
deploy/scripts/backup.sh
# Confirm the artefact and its checksum manifest exist and the ledger says verified.

# 2. Read the rollback SQL before executing it. It is short and it is meant to be read.
cat prisma/migrations/mysql/20261130_agent_autonomy_rollback.sql

# 3. Apply
mysql --defaults-extra-file=/etc/alo/mysql.cnf alo \
  < prisma/migrations/mysql/20261130_agent_autonomy_rollback.sql

# 4. Reconcile Prisma's view so the next deploy is not confused by a migration
#    recorded as applied whose effect is gone.
bunx prisma migrate resolve --rolled-back 20261130_agent_autonomy
```

**Data consequence, stated plainly:** rolling back `20261130_agent_autonomy` **discards
every agent's configured autonomy level**. Re-applying the forward migration resets every
agent to level 1 (observe). There is no way to preserve the levels across that round trip
because the data lives in the column being dropped — so if the levels matter, export them
first:

```sql
SELECT id, autonomyLevel, forbiddenActions FROM Agent;
```

Log that output somewhere durable before dropping the column.

### 2.3 What NOT to do

| Do not | Why |
|---|---|
| `prisma db push --force-reset` | Drops every table and all customer data. It was previously recommended in `DEPLOYMENT.md` §16.4; that instruction was wrong and has been removed. |
| `prisma migrate reset` | Same destructive class. Development only, never production. |
| Reverse a migration by hand-editing SQL | Loses the pairing that `check-migrations.mjs` guards; the next deploy cannot reason about state. |
| Roll back the schema "to be safe" after an app rollback | The migrations are additive; the old release works on the new schema. Reversing adds risk for nothing. |

---

## 3. Data restore

Only when data was actually damaged, not for a bad release.

```bash
# Restore is deliberately hard: automated production restore is blocked by design
# (see __tests__/integration/backup-restore.test.ts — "keeps automated production
#  restore blocked and leaves the database untouched").
deploy/scripts/restore.sh --verify-first <artifact>
```

The backup system records a checksum manifest and only marks a backup **verified** after
the checksums were re-validated and (for SQLite) an integrity check of the copy passed.
Restore from an unverified artifact is refused. That behaviour is tested, not aspirational.

---

## 4. Feature-level rollback without a release change

Some changes can be switched off without touching the release. Prefer these — they are
reversible in seconds and leave the release history intact.

| Change | Switch | Effect of switching off |
|---|---|---|
| Quota enforcement | `ALO_QUOTA_MODE` → `audit` or `off` | Stops refusing at quota; charges/logging continue per mode |
| Remote model use | `ALO_ALLOW_REMOTE_MODELS` → unset | Local providers only |
| Agent autonomy | `Agent.status` → non-`active` | Agent denied outright |
| Global emergency stop | `SecurityEvent` type `governance.global_stop`, `resolved: false` | Mutating actions denied platform-wide; safe reads continue |

**Quota is the one to reach for first** if enforcement is rejecting legitimate traffic.
Setting `ALO_QUOTA_MODE=audit` immediately restores previous behaviour while still
recording `quota.would_exceed`, so you keep the diagnostic signal that told you something
was wrong.

---

## 5. Verification after any rollback

A rollback is not complete until all five pass. A rollback that "looks fine" and is
serving stale code is worse than a failed rollback, because nobody keeps watching.

```bash
1. readlink -f releases/current              # points at the intended release
2. pm2 describe alo-labs-ai-eos | grep 'script path'   # matches that release
3. curl -fsS .../api/health/ready             # 200
4. curl -fsS .../api/health/deep              # dependency checks pass
5. bunx prisma migrate status                 # matches what you intended
```

Then confirm the customer-visible surface, not just the process: sign in, open the
customer portal, load the Super Admin console. `/api/health/ready` returning 200 while
the app serves errors is a real failure mode.

---

## 6. Post-incident

1. Record the commit rolled away from, the reason, and the verification output.
2. If the schema was rolled back, record the exported autonomy levels.
3. Leave the failed release on disk until the cause is known.
4. If `rolled_back` was recorded by the EXIT trap, the deploy log already has the trace —
   attach it rather than reconstructing from memory.
5. If `rollback_failed` was recorded, treat as an incident: the host is in an unverified
   state and needs a human, not another automated attempt.

---

## 7. Status

| Item | Status |
|---|---|
| Automated rollback on failed deploy (`finish_release` trap) | **PASS** — implemented in `release-pointer.sh` |
| Symlink-based release pointer, atomic switch | **PASS** — `switch_release` |
| `pm_exec_path` retention trap handled | **PASS** — `pm2 delete` before re-register |
| Paired rollback SQL for every forward migration | **PASS** — `check-migrations.mjs`, 23/20 |
| Additive migrations ⇒ app rollback without schema rollback | **PASS** — verified by inspection of the DDL |
| Automated production restore blocked | **PASS** — tested in `backup-restore.test.ts` |
| Feature switches for quota / remote models / autonomy / global stop | **PASS** |
| Rollback rehearsed on the production host | **NOT STARTED** — no host access from this environment |
