import { NextRequest, NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { requireCompanyAuth } from '@/lib/api-auth';
import { db } from '@/lib/db';
import { agentCompanyScope } from '@/lib/agent-access';

function positiveInteger(raw: string | null, fallback: number, maximum?: number): number {
  const parsed = raw === null ? fallback : Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return maximum === undefined ? parsed : Math.min(parsed, maximum);
}

export async function GET(req: NextRequest) {
  try {
    const user = await requireCompanyAuth();
    const url = new URL(req.url);
    const departmentId = url.searchParams.get('departmentId');
    const search = (url.searchParams.get('search') || '').trim().slice(0, 200);
    const page = positiveInteger(url.searchParams.get('page'), 1);
    const limit = positiveInteger(url.searchParams.get('limit'), 20, 100);
    const sortBy = url.searchParams.get('sortBy') || 'maturity';

    const filters: Prisma.AgentWhereInput[] = [
      { status: 'active' },
      agentCompanyScope(user.companyId, 'view'),
    ];
    if (departmentId) filters.push({ departmentId });
    if (search) {
      filters.push({
        OR: [
          { name: { contains: search } },
          { purpose: { contains: search } },
          { departmentName: { contains: search } },
        ],
      });
    }
    const where: Prisma.AgentWhereInput = { AND: filters };
    const companyMemoryWhere: Prisma.AgentMemoryWhereInput = { companyId: user.companyId };
    const companyTaskWhere: Prisma.TaskWhereInput = { companyId: user.companyId };
    const orderBy = sortBy === 'name' ? { name: 'asc' as const } : { id: 'asc' as const };

    const [agents, total] = await Promise.all([
      db.agent.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          agentId: true,
          name: true,
          slug: true,
          type: true,
          role: true,
          purpose: true,
          departmentId: true,
          departmentName: true,
          _count: {
            select: {
              memory: { where: companyMemoryWhere },
              tasks: { where: companyTaskWhere },
            },
          },
        },
      }),
      db.agent.count({ where }),
    ]);

    return NextResponse.json({
      data: agents.map((agent) => ({
        id: agent.id,
        agentId: agent.agentId,
        name: agent.name,
        slug: agent.slug,
        type: agent.type,
        role: agent.role,
        purpose: agent.purpose,
        departmentId: agent.departmentId,
        departmentName: agent.departmentName,
        // Evolution/protective records are not part of the deployed Prisma schema.
        evolution: null,
        protectiveMode: null,
        knowledgeCount: agent._count.memory,
        sessionCount: agent._count.tasks,
      })),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error: unknown) {
    if (error instanceof Error && error.message.includes('Unauthorized')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (error instanceof Error && error.message.includes('Forbidden')) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
