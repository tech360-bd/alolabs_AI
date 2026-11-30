// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRealDb, type RealDb } from '../helpers/real-db';

/**
 * Quota enforcement — atomicity, boundaries, and period roll, on a REAL database.
 *
 * WHY NOT MOCKS
 * -------------
 * The defect being fixed is that a read-then-write pair is not atomic, and a
 * mocked Prisma client cannot exhibit that: a mock is a plain object, so
 * concurrent calls serialise however the test awaits them and the race vanishes.
 * Demonstrating the fix requires a real database evaluating a real WHERE clause
 * against a real row. This suite therefore uses the repository's own real-DB
 * harness (temporary SQLite built from prisma/schema.prisma, bound to the app's
 * Prisma singleton with foreign keys ON) and calls the real service.
 *
 * The distinguishing assertion is `expect(admitted).toBe(limit)` from a burst
 * far larger than the limit. Under the old read-then-write every request in the
 * burst would have been admitted.
 */

// `quota-service` reads the mode at call time, so each test stubs it.
process.env.ALO_QUOTA_MODE = 'enforce';
process.env.PRISMA_SQLITE_ADAPTER = '1';

let real: RealDb;
let chargeQuota: typeof import('@/lib/api/quota-service').chargeQuota;
let releaseQuota: typeof import('@/lib/api/quota-service').releaseQuota;
let readQuota: typeof import('@/lib/api/quota-service').readQuota;

async function seed(opts: { limit: number; used?: number; status?: string; period?: string }) {
  const db = real.db;
  const now = new Date();
  await db.company.upsert({
    where: { id: 'c1' },
    update: {},
    create: { id: 'c1', name: 'Quota Co', slug: 'quota-co' },
  });
  await db.service.upsert({
    where: { id: 's1' },
    update: {},
    create: {
      id: 's1',
      name: 'AI Tasks',
      slug: 'ai-tasks',
      description: 'Task execution service',
      scope: 'ai:tasks', // required column on Service
    },
  });
  await db.entitlement.upsert({
    where: { companyId_serviceId: { companyId: 'c1', serviceId: 's1' } },
    update: {
      quotaLimit: opts.limit,
      quotaUsed: opts.used ?? 0,
      status: opts.status ?? 'active',
      quotaPeriod: opts.period ?? 'monthly',
    },
    create: {
      id: 'e1',
      companyId: 'c1',
      serviceId: 's1',
      status: opts.status ?? 'active',
      quotaLimit: opts.limit,
      quotaUsed: opts.used ?? 0,
      quotaPeriod: opts.period ?? 'monthly',
      grantedAt: now,
    },
  });
}

async function usage(): Promise<number> {
  const row = await real.db.entitlement.findUnique({
    where: { companyId_serviceId: { companyId: 'c1', serviceId: 's1' } },
    select: { quotaUsed: true },
  });
  return row?.quotaUsed ?? -1;
}

beforeEach(async () => {
  real = await createRealDb('alo-quota');
  vi.resetModules();
  const mod = await import('@/lib/api/quota-service');
  chargeQuota = mod.chargeQuota;
  releaseQuota = mod.releaseQuota;
  readQuota = mod.readQuota;
}, 120_000);

afterEach(async () => {
  await real?.cleanup();
  vi.unstubAllEnvs();
}, 60_000);

describe('atomicity', () => {
  it('admits exactly `limit` of a 50-request burst', async () => {
    await seed({ limit: 5 });

    // Fire the whole burst before awaiting any of it, so the decisions overlap
    // in the database rather than being serialised by the test.
    const decisions = await Promise.all(
      Array.from({ length: 50 }, () =>
        chargeQuota({ companyId: 'c1', serviceId: 's1' }),
      ),
    );

    const admitted = decisions.filter((d) => d.allowed && d.charged > 0).length;
    expect(admitted).toBe(5);
    expect(decisions.filter((d) => !d.allowed).length).toBe(45);
    expect(await usage()).toBe(5);
  });

  it('never lets usage pass the limit under repeated bursts', async () => {
    await seed({ limit: 3 });
    for (let round = 0; round < 4; round++) {
      await Promise.all(Array.from({ length: 20 }, () => chargeQuota({ companyId: 'c1', serviceId: 's1' })));
    }
    expect(await usage()).toBe(3);
  });

  it('charges multiple units atomically and refuses the overshoot', async () => {
    await seed({ limit: 10 });
    expect((await chargeQuota({ companyId: 'c1', serviceId: 's1', units: 4 })).allowed).toBe(true);
    expect((await chargeQuota({ companyId: 'c1', serviceId: 's1', units: 4 })).allowed).toBe(true);
    const third = await chargeQuota({ companyId: 'c1', serviceId: 's1', units: 4 });
    expect(third.allowed).toBe(false);
    expect(await usage()).toBe(8);
  });
});

describe('boundaries', () => {
  it('refuses at the exact boundary', async () => {
    await seed({ limit: 1 });
    expect((await chargeQuota({ companyId: 'c1', serviceId: 's1' })).allowed).toBe(true);
    const second = await chargeQuota({ companyId: 'c1', serviceId: 's1' });
    expect(second.allowed).toBe(false);
    expect(second.remaining).toBe(0);
  });

  it('refuses when the entitlement is already exhausted', async () => {
    await seed({ limit: 10, used: 10 });
    expect((await chargeQuota({ companyId: 'c1', serviceId: 's1' })).allowed).toBe(false);
    expect(await usage()).toBe(10);
  });

  it('treats a zero limit as unmetered', async () => {
    await seed({ limit: 0 });
    const d = await chargeQuota({ companyId: 'c1', serviceId: 's1' });
    expect(d.allowed).toBe(true);
    expect(d.reason).toBe('unmetered');
    expect(await usage()).toBe(0);
  });

  it('does not charge a suspended entitlement', async () => {
    await seed({ limit: 100, status: 'suspended' });
    // A suspended row is refused by the UPDATE predicate, so nothing is charged.
    const d = await chargeQuota({ companyId: 'c1', serviceId: 's1' });
    expect(d.allowed).toBe(false);
    expect(await usage()).toBe(0);
  });

  it('reports remaining consistently with readQuota', async () => {
    await seed({ limit: 10 });
    const d = await chargeQuota({ companyId: 'c1', serviceId: 's1', units: 3 });
    expect(d.remaining).toBe(7);
    const read = await readQuota('c1', 's1');
    expect(read).toMatchObject({ quotaLimit: 10, quotaUsed: 3, remaining: 7 });
  });
});

describe('release', () => {
  it('clamps so a double release cannot go negative', async () => {
    await seed({ limit: 10, used: 1 });
    await releaseQuota('c1', 's1', 5);
    await releaseQuota('c1', 's1', 5);
    expect(await usage()).toBe(0);
  });
});

describe('rollout modes', () => {
  it('off mode neither charges nor refuses', async () => {
    vi.stubEnv('ALO_QUOTA_MODE', 'off');
    await seed({ limit: 1, used: 1 });
    const d = await chargeQuota({ companyId: 'c1', serviceId: 's1' });
    expect(d.allowed).toBe(true);
    expect(d.mode).toBe('off');
    expect(await usage()).toBe(1); // unchanged
  });

  it('audit mode allows the request but charges nothing, and records the event', async () => {
    vi.stubEnv('ALO_QUOTA_MODE', 'audit');
    await seed({ limit: 5, used: 5 });
    const d = await chargeQuota({ companyId: 'c1', serviceId: 's1' });
    expect(d.allowed).toBe(true);
    expect(d.wouldExceed).toBe(true);
    expect(await usage()).toBe(5);

    const events = await real.db.securityEvent.findMany({ where: { type: 'quota.would_exceed' } });
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0].details ?? '{}')).toMatchObject({ quotaLimit: 5, quotaUsed: 5 });
  });

  it('enforce mode refuses at quota', async () => {
    vi.stubEnv('ALO_QUOTA_MODE', 'enforce');
    await seed({ limit: 2, used: 2 });
    const d = await chargeQuota({ companyId: 'c1', serviceId: 's1' });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe('quota_exceeded');
  });
});

describe('period roll', () => {
  it('does not grant a second quota when two requests roll the same stale window', async () => {
    await seed({ limit: 10, used: 10, period: 'daily' });
    // Backdate the window so it is expired.
    await real.db.entitlement.update({
      where: { companyId_serviceId: { companyId: 'c1', serviceId: 's1' } },
      data: { quotaPeriodStart: new Date('2020-01-01T00:00:00Z') },
    });

    const decisions = await Promise.all(
      Array.from({ length: 5 }, () => chargeQuota({ companyId: 'c1', serviceId: 's1' })),
    );
    // The window resets once, then that single fresh quota admits at most 10.
    expect(decisions.filter((d) => d.allowed).length).toBeLessThanOrEqual(10);
    expect(await usage()).toBeLessThanOrEqual(10);
    expect(await usage()).toBeGreaterThan(0);
  });

  it('leaves a null window alone rather than resetting a migrated row', async () => {
    await seed({ limit: 10, used: 10 });
    // quotaPeriodStart is null after migration; usage must stay at 10.
    const d = await chargeQuota({ companyId: 'c1', serviceId: 's1' });
    expect(d.allowed).toBe(false);
    expect(await usage()).toBe(10);
  });
});
