import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockQueryRaw = vi.fn();
vi.mock('@/lib/db', () => ({
  db: { $queryRaw: (...args: unknown[]) => mockQueryRaw(...args) },
}));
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

describe('GET /api/health', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockQueryRaw.mockResolvedValue([{ ok: 1 }]);
  });

  it('returns a minimal public health summary on success', async () => {
    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe('healthy');
    expect(Date.parse(body.timestamp)).not.toBeNaN();
    expect(body).not.toHaveProperty('companies_count');
    expect(body).not.toHaveProperty('usage_logs_count');
    expect(body).not.toHaveProperty('datasource');
    expect(body).not.toHaveProperty('checks');
  });

  it('returns a sanitized 503 when the database check fails', async () => {
    mockQueryRaw.mockRejectedValueOnce(new Error('mysql://private-host/secret-db driver detail'));

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body.status).toBe('unhealthy');
    expect(body.error).toBe('Health check failed');
    expect(JSON.stringify(body)).not.toContain('private-host');
    expect(JSON.stringify(body)).not.toContain('secret-db');
  });
});
