import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  requireCompanyAuth: vi.fn(),
  agentFindMany: vi.fn(),
  agentFindFirst: vi.fn(),
  agentCount: vi.fn(),
}));

vi.mock('@/lib/api-auth', () => ({ requireCompanyAuth: mocks.requireCompanyAuth }));
vi.mock('@/lib/db', () => ({
  db: {
    agent: {
      findMany: mocks.agentFindMany,
      findFirst: mocks.agentFindFirst,
      count: mocks.agentCount,
    },
  },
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

import { GET as getAgents } from '@/app/api/agent-intelligence/agents/route';
import { GET as getAgentDetail } from '@/app/api/agent-intelligence/agent-detail/route';

const tenantId = 'tenant-a';
const scopedAgentAccess = {
  OR: [
    { companyId: tenantId },
    {
      agentCompanyAccess: {
        some: {
          companyId: tenantId,
          accessLevel: { in: ['read', 'write', 'execute', 'full'] },
        },
      },
    },
  ],
};
const request = (path: string) => ({ url: `http://localhost${path}` }) as NextRequest;

describe('agent intelligence tenant isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireCompanyAuth.mockResolvedValue({
      userId: 'user-a',
      role: 'admin',
      companyId: tenantId,
    });
    mocks.agentFindMany.mockResolvedValue([]);
    mocks.agentCount.mockResolvedValue(0);
    mocks.agentFindFirst.mockResolvedValue(null);
  });

  it('scopes agent listing and related counts to the selected company', async () => {
    await getAgents(request('/api/agent-intelligence/agents'));

    const query = mocks.agentFindMany.mock.calls[0][0];
    expect(query.where.AND).toContainEqual(scopedAgentAccess);
    expect(query.select._count.select.memory.where).toEqual({ companyId: tenantId });
    expect(query.select._count.select.tasks.where).toEqual({ companyId: tenantId });
    expect(mocks.agentCount.mock.calls[0][0].where).toEqual(query.where);
  });

  it('scopes agent detail, memory, task rows and counts to the selected company', async () => {
    mocks.agentFindFirst.mockResolvedValue({
      id: 'agent-a',
      agentId: 'AGENT-1',
      name: 'Tenant A agent',
      slug: 'tenant-a-agent',
      type: 'specialist',
      role: 'assistant',
      purpose: 'Tenant work',
      departmentId: 'dept-a',
      departmentName: 'Operations',
      status: 'active',
      version: 1,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-02T00:00:00.000Z'),
      department: { name: 'Operations', slug: 'operations' },
      memory: [{
        id: 'memory-a',
        category: 'general',
        content: 'Tenant A private note',
        useCount: 2,
        successCount: 1,
        temperature: 'warm',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      }],
      tasks: [{
        id: 'task-a',
        title: 'Tenant A task',
        status: 'completed',
        priority: 'normal',
        departmentId: 'dept-a',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        completedAt: new Date('2026-01-01T00:01:00.000Z'),
      }],
      _count: { memory: 1, tasks: 1 },
    });

    const response = await getAgentDetail(request('/api/agent-intelligence/agent-detail?id=agent-a'));
    const body = await response.json();
    const query = mocks.agentFindFirst.mock.calls[0][0];

    expect(query.where).toEqual({ id: 'agent-a', ...scopedAgentAccess });
    expect(query.select.memory.where).toEqual({ companyId: tenantId });
    expect(query.select.tasks.where).toEqual({ companyId: tenantId });
    expect(query.select._count.select.memory.where).toEqual({ companyId: tenantId });
    expect(query.select._count.select.tasks.where).toEqual({ companyId: tenantId });
    expect(body.data.knowledge[0].content).toBe('Tenant A private note');
    expect(body.data.learningSessions[0].title).toBe('Tenant A task');
    expect(body.data).not.toHaveProperty('systemInstructions');
    expect(body.data).not.toHaveProperty('runtimeProfile');
  });

  it('returns not-found for an agent outside the caller tenant/access grant', async () => {
    const response = await getAgentDetail(request('/api/agent-intelligence/agent-detail?id=agent-b'));
    expect(response.status).toBe(404);
    expect(mocks.agentFindFirst.mock.calls[0][0].where).toEqual({ id: 'agent-b', ...scopedAgentAccess });
  });

  it('bounds page size and normalizes invalid pagination values', async () => {
    await getAgents(request('/api/agent-intelligence/agents?page=-1&limit=100000'));
    const query = mocks.agentFindMany.mock.calls[0][0];
    expect(query.skip).toBe(0);
    expect(query.take).toBe(100);
  });
});
