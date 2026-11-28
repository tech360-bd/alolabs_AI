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

describe('GET /api/health public information boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockQueryRaw.mockResolvedValue([{ ok: 1 }]);
  });

  it('returns only the coarse status and non-sensitive metadata', async () => {
    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe('healthy');
    expect(body.timestamp).toBeDefined();
    expect(body).not.toHaveProperty('companies_count');
    expect(body).not.toHaveProperty('datasource');
    expect(body).not.toHaveProperty('checks');
  });

  it('sanitizes failures from the public response', async () => {
    mockQueryRaw.mockRejectedValueOnce(new Error('SQL connection string contains secret data'));
    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body.error).toBe('Health check failed');
    expect(JSON.stringify(body)).not.toContain('connection string');
    expect(JSON.stringify(body)).not.toContain('secret data');
  });
});
