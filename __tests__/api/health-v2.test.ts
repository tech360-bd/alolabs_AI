import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockQueryRaw = vi.fn();
vi.mock('@/lib/db', () => ({ db: { $queryRaw: (...args: unknown[]) => mockQueryRaw(...args) } }));
vi.mock('next/server', () => ({
  NextResponse: {
    json: (data: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => data,
      data,
    }),
  },
}));

import { GET } from '@/app/api/health/route';

describe('public health response minimization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockQueryRaw.mockResolvedValue([{ ok: 1 }]);
  });

  it('does not publish business counts, infrastructure details, or hard-coded feature flags', async () => {
    const response = await GET();
    const body = await response.json();
    const serialized = JSON.stringify(body);

    expect(response.status).toBe(200);
    expect(serialized).not.toMatch(/company|agent|workflow|usage|provider|database|feature|datasource/i);
    expect(body).toEqual(expect.objectContaining({ status: 'healthy' }));
  });

  it('does not echo arbitrary database exceptions', async () => {
    mockQueryRaw.mockRejectedValueOnce(new Error('credential=do-not-disclose'));
    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(JSON.stringify(body)).not.toContain('do-not-disclose');
  });
});
