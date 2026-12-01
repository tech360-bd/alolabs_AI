// @vitest-environment node
/**
 * /api/metrics label filtering — real database, real handler.
 *
 * The defect: the filter loop ASSIGNED `where.labels` on every iteration, so only
 * the last label survived. A request for {env:prod, region:eu} returned prod
 * metrics from every region with a 200 OK. Nothing failed; the dashboard simply
 * showed the wrong rows.
 *
 * A unit test of a predicate builder could not catch that, because the bug was in
 * how the predicates were combined. These tests go through the route against a real
 * SQLite database, so a filter that is built but never applied fails here.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createRealDb, type RealDb } from '../helpers/real-db';

const incoming = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock('next/headers', () => ({
  headers: async () => incoming.headers,
  cookies: async () => ({ get: () => undefined }),
}));

let real: RealDb;
let adminToken = '';

async function callMetrics(query: string) {
  const route = (await import('@/app/api/metrics/route')) as unknown as {
    GET: (r: NextRequest) => Promise<Response>;
  };
  // A real session token, so these tests exercise the handler's behaviour rather
  // than its 401 branch. NOTE: this handler calls requireAuth() with NO argument,
  // so auth resolves through next/headers() and the Authorization header on the
  // NextRequest below is irrelevant — the mocked header store is what matters.
  incoming.headers = new Headers({ authorization: `Bearer ${adminToken}` });
  const response = await route.GET(
    new NextRequest(`http://localhost/api/metrics${query}`, {
      headers: { authorization: `Bearer ${adminToken}` },
    }),
  );
  const body = (await response.json()) as Record<string, unknown>;
  return { status: response.status, body };
}

beforeAll(async () => {
  real = await createRealDb('alo-metrics-filter');

  // Four distinct label combinations, so a single-label filter is distinguishable
  // from a correct multi-label one.
  const rows = [
    { name: 'cpu', labels: JSON.stringify({ env: 'prod', region: 'eu' }) },
    { name: 'cpu', labels: JSON.stringify({ env: 'prod', region: 'us' }) },
    { name: 'cpu', labels: JSON.stringify({ env: 'dev', region: 'eu' }) },
    { name: 'cpu', labels: JSON.stringify({ env: 'dev', region: 'us' }) },
  ];
  for (const [i, row] of rows.entries()) {
    await real.db.metric.create({
      data: { id: `m${i}`, name: row.name, value: i + 1, labels: row.labels },
    });
  }

  // An internal-role user; requireAuth() refuses client roles by design.
  const { hashPassword, createSessionToken } = await import('@/lib/auth');
  const admin = await real.db.user.create({
    data: {
      id: 'metrics-admin',
      email: 'metrics-admin@example.test',
      name: 'Metrics Admin',
      passwordHash: await hashPassword('not-used-in-this-test-1234'),
      role: 'admin',
    },
  });
  adminToken = await createSessionToken(admin.id);
}, 180_000);

afterAll(async () => {
  await real?.cleanup();
}, 60_000);

describe('multi-label filtering', () => {
  it('applies BOTH labels, not just the last one', async () => {
    const { status, body } = await callMetrics(
      `?labels=${encodeURIComponent(JSON.stringify({ env: 'prod', region: 'eu' }))}`,
    );
    expect(status).toBe(200);

    const data = body.data as unknown[];
    // Exactly one row matches prod AND eu. The old code filtered on region only
    // and returned two (eu/prod and eu/dev), or on env only and returned two.
    expect(data).toHaveLength(1);
    const labels = JSON.parse((data[0] as { labels: string }).labels) as Record<string, string>;
    expect(labels).toMatchObject({ env: 'prod', region: 'eu' });
  });

  it('does not return rows matching only one of the labels', async () => {
    const { body } = await callMetrics(
      `?labels=${encodeURIComponent(JSON.stringify({ env: 'dev', region: 'us' }))}`,
    );
    const data = body.data as { labels: string }[];
    expect(data).toHaveLength(1);
    for (const row of data) {
      const labels = JSON.parse(row.labels) as Record<string, string>;
      expect(labels.env).toBe('dev');
      expect(labels.region).toBe('us');
    }
  });

  it('still works for a single label', async () => {
    const { body } = await callMetrics(
      `?labels=${encodeURIComponent(JSON.stringify({ env: 'prod' }))}`,
    );
    expect((body.data as unknown[]).length).toBe(2);
  });

  it('ANDs a three-label filter', async () => {
    // Seed a row with a third label, then require all three. Dropping any one
    // predicate over-matches, which is exactly the defect being guarded.
    await real.db.metric.create({
      data: {
        id: 'm-three',
        name: 'cpu',
        value: 99,
        labels: JSON.stringify({ env: 'prod', region: 'eu', tier: 'gold' }),
      },
    });

    const { body } = await callMetrics(
      `?labels=${encodeURIComponent(JSON.stringify({ env: 'prod', region: 'eu', tier: 'gold' }))}`,
    );
    const data = body.data as { labels: string }[];
    expect(data).toHaveLength(1);
    expect(JSON.parse(data[0].labels)).toMatchObject({ env: 'prod', region: 'eu', tier: 'gold' });
  });

  it('returns nothing when one of several labels cannot match', async () => {
    // Same three labels but tier flipped: the AND must exclude the row entirely.
    const { body } = await callMetrics(
      `?labels=${encodeURIComponent(JSON.stringify({ env: 'prod', region: 'eu', tier: 'silver' }))}`,
    );
    expect(body.data as unknown[]).toHaveLength(0);
  });
});

describe('input validation', () => {
  it('rejects malformed JSON with 400 rather than ignoring the filter', async () => {
    const { status } = await callMetrics(`?labels=${encodeURIComponent('{not json')}`);
    expect(status).toBe(400);
  });

  it('rejects a non-object labels value', async () => {
    for (const bad of ['["env"]', '"prod"', '42', 'null']) {
      const { status } = await callMetrics(`?labels=${encodeURIComponent(bad)}`);
      expect(status, `labels=${bad}`).toBe(400);
    }
  });

  it('rejects a value that cannot be matched as a safe substring', async () => {
    // A quote inside the value would produce a needle that either matches nothing
    // or over-matches. Refusing is honest; silently returning nothing is not.
    const { status } = await callMetrics(
      `?labels=${encodeURIComponent(JSON.stringify({ env: 'pro"d' }))}`,
    );
    expect(status).toBe(400);
  });

  it('rejects a nested object as a label value', async () => {
    const { status } = await callMetrics(
      `?labels=${encodeURIComponent(JSON.stringify({ env: { nested: 'x' } }))}`,
    );
    expect(status).toBe(400);
  });
});
