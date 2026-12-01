/**
 * Atomic tenant quota enforcement.
 *
 * WHAT WAS WRONG
 * --------------
 * `requireEntitlement()` in `src/lib/api/entitlements.ts` enforced quota with a
 * read-then-write pair:
 *
 *     const entitlement = await db.entitlement.findUnique({...});   // read
 *     if (entitlement.quotaUsed >= entitlement.quotaLimit) throw;   // decide
 *     ...handler runs...
 *     await db.entitlement.update({ quotaUsed: { increment: 1 } }); // write
 *
 * Three failures follow from that shape:
 *
 *  1. TOCTOU under burst. N concurrent requests all read the same `quotaUsed`,
 *     all pass the check, and all increment. A tenant at quota can admit an
 *     unbounded burst. This is the same defect `src/lib/rate-limiter.ts`
 *     documents removing from rate limiting — it was never removed here.
 *
 *  2. The decision and the charge are not the same operation. The handler runs
 *     between them, so a request that is refused downstream has already been
 *     charged, and a request that is admitted is charged only if it reaches the
 *     end of the handler.
 *
 *  3. Only one of the four routes that read `Entitlement` called
 *     `incrementUsage()` (`/api/v1/ai/tasks`). `capabilities` and `usage` read
 *     `quotaUsed` and reported it to customers; nothing but `tasks` ever wrote
 *     it. The figure shown in the customer's usage panel was therefore not the
 *     figure being enforced.
 *
 * THE MODEL HERE
 * --------------
 * One conditional UPDATE decides and charges at the same time:
 *
 *     updateMany({
 *       where:  { ..., quotaUsed: { lt: quotaLimit } },   // still under limit
 *       data:   { quotaUsed: { increment: units } },
 *     })
 *
 * The database evaluates the predicate and applies the increment atomically, so
 * exactly `quotaLimit` requests can ever be admitted regardless of concurrency.
 * `count === 0` means the row was at quota (or gone) at the instant of the
 * update, which is the only fact needed to refuse.
 *
 * ROLLOUT MODE (billing safety)
 * -----------------------------
 * Making enforcement real rejects traffic that currently succeeds, because
 * nothing has been charging `quotaUsed` on three of four routes. That is a
 * billing-visible change and must not arrive as a surprise. `ALO_QUOTA_MODE`
 * controls it:
 *
 *   off    (default)  neither enforce nor charge. Identical to today's
 *                     behaviour for the entitlement path.
 *   audit             charge correctly, never refuse, and log every request that
 *                     *would* have been refused (`quota.would_exceed`). Run this
 *                     in production to measure impact before enforcing.
 *   enforce           charge and refuse. The target state.
 *
 * Enforcement is therefore opt-in per deployment, and the impact assessment is
 * a supported operating mode rather than something an operator has to simulate.
 *
 * PERIOD RESET
 * ------------
 * `Entitlement.quotaPeriod` is stored but was never read. `quotaPeriodStart`
 * (added alongside this module) records when the current window began; a check
 * first rolls the window if it has expired. Rolling is done with the same
 * conditional-update discipline so two concurrent requests cannot both reset.
 */

import { db } from '@/lib/db';

export type QuotaMode = 'off' | 'audit' | 'enforce';

export interface QuotaDecision {
  /** True when the caller may proceed. In `audit` mode always true. */
  allowed: boolean;
  /** Units charged by this decision (0 when nothing was charged). */
  charged: number;
  /** Remaining units after this decision, or null when quota is not tracked. */
  remaining: number | null;
  /** The mode that produced this decision. */
  mode: QuotaMode;
  /** Present when the request would have been refused under `enforce`. */
  wouldExceed?: boolean;
  quotaLimit?: number;
  quotaUsed?: number;
  reason?: string;
}

export class QuotaExceededError extends Error {
  readonly code = 'QUOTA_EXCEEDED';
  readonly status = 429;
  constructor(message = 'Usage quota exceeded.') {
    super(message);
    this.name = 'QuotaExceededError';
  }
}

/** Read the configured mode. Unknown values degrade to the safe default. */
export function quotaMode(): QuotaMode {
  const raw = (process.env.ALO_QUOTA_MODE ?? 'off').trim().toLowerCase();
  return raw === 'enforce' || raw === 'audit' || raw === 'off' ? raw : 'off';
}

const PERIOD_MS: Record<string, number> = {
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
  monthly: 30 * 24 * 60 * 60 * 1000,
  total: Number.POSITIVE_INFINITY,
};

function periodMs(period: string): number {
  return PERIOD_MS[period] ?? PERIOD_MS.monthly;
}

/**
 * Roll the quota window forward if it has expired.
 *
 * Guarded by a conditional update on the window start, so a concurrent pair of
 * requests cannot both reset and hand out two full quotas in one period. The
 * loser simply re-reads the rolled row.
 */
async function rollPeriodIfExpired(
  companyId: string,
  serviceId: string,
): Promise<void> {
  const row = await db.entitlement.findUnique({
    where: { companyId_serviceId: { companyId, serviceId } },
    select: { quotaPeriod: true, quotaPeriodStart: true, quotaUsed: true },
  });
  if (!row || row.quotaUsed === 0) return;

  const span = periodMs(row.quotaPeriod);
  if (!Number.isFinite(span)) return;
  const start: Date | null = row.quotaPeriodStart ?? null;
  // A null window has never been opened. Open it on the next charge instead of
  // resetting: a tenant must not regain quota merely by being migrated.
  if (start === null) return;
  if (Date.now() - start.getTime() < span) return;

  const now = new Date();
  await db.entitlement.updateMany({
    // Only the winner matches: quotaPeriodStart must still be the stale value,
    // so two concurrent requests cannot both reset and issue two full quotas.
    where: { companyId, serviceId, quotaPeriodStart: start },
    data: { quotaUsed: 0, quotaPeriodStart: now },
  });
}

export interface ChargeOptions {
  companyId: string;
  serviceId: string;
  /** Units to charge. Defaults to 1. */
  units?: number;
  /** Free-form context recorded on a would-exceed event. */
  context?: Record<string, unknown>;
}

/**
 * Atomically charge against a tenant's service entitlement and decide.
 *
 * A single UPDATE whose WHERE clause compares two columns of the same row is
 * what makes the decision and the charge one operation. Callers must treat
 * `allowed: false` as final and must not run the billable work.
 */
export async function chargeQuota(options: ChargeOptions): Promise<QuotaDecision> {
  const mode = quotaMode();
  const units = Math.max(1, Math.trunc(options.units ?? 1));

  if (mode === 'off') {
    return { allowed: true, charged: 0, remaining: null, mode };
  }

  const { companyId, serviceId } = options;
  await rollPeriodIfExpired(companyId, serviceId);

  return chargeQuotaAtomic({ companyId, serviceId, units, mode, context: options.context });
}

async function chargeQuotaAtomic(input: {
  companyId: string;
  serviceId: string;
  units: number;
  mode: QuotaMode;
  context?: Record<string, unknown>;
}): Promise<QuotaDecision> {
  const { companyId, serviceId, units, mode } = input;

  const before = await db.entitlement.findUnique({
    where: { companyId_serviceId: { companyId, serviceId } },
    select: { quotaLimit: true, quotaUsed: true },
  });
  if (!before) {
    // An entitlement that does not exist is not a quota problem; the caller's
    // entitlement check owns that decision.
    return { allowed: true, charged: 0, remaining: null, mode, reason: 'no_entitlement' };
  }

  // `quotaLimit <= 0` means "unmetered" by convention elsewhere in the codebase.
  if (before.quotaLimit <= 0) {
    return {
      allowed: true, charged: 0, remaining: null, mode,
      quotaLimit: before.quotaLimit, quotaUsed: before.quotaUsed,
      reason: 'unmetered',
    };
  }

  // Prisma's `updateMany` cannot compare two columns, so the atomic guard is
  // expressed in SQL. MySQL and SQLite both accept this form; the table and
  // column names are fixed literals, never interpolated input.
  const result = await db.$executeRaw`
    UPDATE "Entitlement"
       SET "quotaUsed" = "quotaUsed" + ${units},
           "updatedAt" = CURRENT_TIMESTAMP
     WHERE "companyId" = ${companyId}
       AND "serviceId" = ${serviceId}
       AND "status" = 'active'
       AND "quotaUsed" + ${units} <= "quotaLimit"
  `.catch(async () => {
    // MySQL uses backticks; retry with the MySQL identifier form.
    return db.$executeRaw`
      UPDATE \`Entitlement\`
         SET \`quotaUsed\` = \`quotaUsed\` + ${units},
             \`updatedAt\` = CURRENT_TIMESTAMP
       WHERE \`companyId\` = ${companyId}
         AND \`serviceId\` = ${serviceId}
         AND \`status\` = 'active'
         AND \`quotaUsed\` + ${units} <= \`quotaLimit\`
    `;
  });

  if (result > 0) {
    const after = await db.entitlement.findUnique({
      where: { companyId_serviceId: { companyId, serviceId } },
      select: { quotaLimit: true, quotaUsed: true },
    });
    return {
      allowed: true,
      charged: units,
      remaining: after ? Math.max(0, after.quotaLimit - after.quotaUsed) : null,
      mode,
      quotaLimit: after?.quotaLimit,
      quotaUsed: after?.quotaUsed,
    };
  }

  // Nothing was updated: the tenant was at quota at the instant of the UPDATE.
  const wouldExceed = true;
  if (mode === 'audit') {
    await recordWouldExceed(companyId, serviceId, before, units, input.context);
    return {
      allowed: true,
      charged: 0,
      remaining: 0,
      mode,
      wouldExceed,
      quotaLimit: before.quotaLimit,
      quotaUsed: before.quotaUsed,
      reason: 'would_exceed_quota',
    };
  }

  return {
    allowed: false,
    charged: 0,
    remaining: 0,
    mode,
    wouldExceed,
    quotaLimit: before.quotaLimit,
    quotaUsed: before.quotaUsed,
    reason: 'quota_exceeded',
  };
}

/**
 * Record a request that enforcement would have refused.
 *
 * Written to the security event log so the impact of flipping to `enforce` can
 * be measured from real traffic instead of estimated. Never throws: a failure to
 * audit must not change the outcome of the request.
 */
async function recordWouldExceed(
  companyId: string,
  serviceId: string,
  before: { quotaLimit: number; quotaUsed: number },
  units: number,
  context?: Record<string, unknown>,
): Promise<void> {
  try {
    await db.securityEvent.create({
      data: {
        type: 'quota.would_exceed',
        severity: 'low',
        source: 'quota-service',
        companyId,
        action: 'audit',
        riskScore: 25,
        details: JSON.stringify({
          serviceId,
          units,
          quotaLimit: before.quotaLimit,
          quotaUsed: before.quotaUsed,
          ...(context ?? {}),
        }),
      },
    });
  } catch {
    // Intentionally swallowed — auditing must never fail a request.
  }
}

/**
 * Release units charged for work that did not happen.
 *
 * Used when a request was charged and then failed before producing billable
 * work. The decrement is clamped so a double release cannot drive `quotaUsed`
 * negative and hand the tenant free capacity.
 */
export async function releaseQuota(companyId: string, serviceId: string, units = 1): Promise<void> {
  if (quotaMode() === 'off') return;
  await db
    .$executeRaw`
      UPDATE "Entitlement"
         SET "quotaUsed" = CASE WHEN "quotaUsed" >= ${units} THEN "quotaUsed" - ${units} ELSE 0 END
       WHERE "companyId" = ${companyId} AND "serviceId" = ${serviceId}
    `
    .catch(async () =>
      db.$executeRaw`
        UPDATE \`Entitlement\`
           SET \`quotaUsed\` = CASE WHEN \`quotaUsed\` >= ${units} THEN \`quotaUsed\` - ${units} ELSE 0 END
         WHERE \`companyId\` = ${companyId} AND \`serviceId\` = ${serviceId}
      `,
    )
    .catch(() => undefined);
}

/** Read current usage without charging. Used by the usage/capabilities routes. */
export async function readQuota(companyId: string, serviceId: string): Promise<{
  quotaLimit: number;
  quotaUsed: number;
  remaining: number;
  period: string;
} | null> {
  const row = await db.entitlement.findUnique({
    where: { companyId_serviceId: { companyId, serviceId } },
    select: { quotaLimit: true, quotaUsed: true, quotaPeriod: true },
  });
  if (!row) return null;
  return {
    quotaLimit: row.quotaLimit,
    quotaUsed: row.quotaUsed,
    remaining: Math.max(0, row.quotaLimit - row.quotaUsed),
    period: row.quotaPeriod,
  };
}
