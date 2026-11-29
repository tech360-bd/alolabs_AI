import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  getHealthStatus: vi.fn(),
  getQueueStats: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ db: { $queryRawUnsafe: (...args: unknown[]) => mocks.queryRaw(...args) } }));
vi.mock('@/lib/ai-router', () => ({
  getRouter: () => ({ getHealthStatus: mocks.getHealthStatus }),
}));
vi.mock('@/lib/job-queue', () => ({ getQueueStats: (...args: unknown[]) => mocks.getQueueStats(...args) }));
vi.mock('@/lib/runs', () => ({ RUN_QUEUE: 'runs' }));
vi.mock('next/server', () => ({
  NextResponse: {
    json: (data: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => data,
      data,
    }),
  },
}));

import { GET } from '@/app/api/v1/health/route';

describe('GET /api/v1/health public diagnostics', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.queryRaw.mockResolvedValue([{ ok: 1 }]);
    mocks.getHealthStatus.mockResolvedValue(new Map([
      ['private-provider-name', { isHealthy: true, circuitOpen: false }],
    ]));
    mocks.getQueueStats.mockResolvedValue({ pending: 123, processing: 4 });
  });

  it('returns coarse statuses without provider identities or queue volume', async () => {
    const response = await GET();
    const body = await response.json();
    const serialized = JSON.stringify(body);

    expect(response.status).toBe(200);
    expect(body.data.checks.modelRouter.status).toBe('ok');
    expect(body.data.checks.queue.status).toBe('ok');
    expect(body.data.checks.queue).toEqual({ status: 'ok' });
    expect(serialized).not.toContain('private-provider-name');
    expect(serialized).not.toContain('pending');
    expect(serialized).not.toContain('processing');
  });
});
