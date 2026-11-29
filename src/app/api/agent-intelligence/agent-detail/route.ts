import { NextRequest, NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { requireCompanyAuth } from '@/lib/api-auth';
import { db } from '@/lib/db';
import { agentCompanyScope } from '@/lib/agent-access';

export async function GET(req: NextRequest) {
  try {
    const user = await requireCompanyAuth();
    const id = new URL(req.url).searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });

    const companyMemoryWhere: Prisma.AgentMemoryWhereInput = { companyId: user.companyId };
    const companyTaskWhere: Prisma.TaskWhereInput = { companyId: user.companyId };
    const agent = await db.agent.findFirst({
      where: { id, ...agentCompanyScope(user.companyId, 'view') },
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
        status: true,
        version: true,
        createdAt: true,
        updatedAt: true,
        department: { select: { name: true, slug: true } },
        memory: {
          where: companyMemoryWhere,
          orderBy: { updatedAt: 'desc' },
          take: 50,
          select: {
            id: true,
            category: true,
            content: true,
            useCount: true,
            successCount: true,
            temperature: true,
            createdAt: true,
          },
        },
        tasks: {
          where: companyTaskWhere,
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: {
            id: true,
            title: true,
            status: true,
            priority: true,
            departmentId: true,
            createdAt: true,
            completedAt: true,
          },
        },
        _count: {
          select: {
            memory: { where: companyMemoryWhere },
            tasks: { where: companyTaskWhere },
          },
        },
      },
    });
    if (!agent) return NextResponse.json({ error: 'Agent not found' }, { status: 404 });

    const knowledge = agent.memory.map((entry) => ({
      id: entry.id,
      category: entry.category,
      content: entry.content,
      source: 'agent-memory',
      confidence: entry.useCount > 0 ? entry.successCount / entry.useCount : 0,
      useCount: entry.useCount,
      successCount: entry.successCount,
      temperature: entry.temperature,
      isVerified: entry.successCount > 0,
      tags: '[]',
      createdAt: entry.createdAt,
    }));
    const grouped = new Map<string, { category: string; count: number; averageConfidence: number }>();
    for (const entry of knowledge) {
      const current = grouped.get(entry.category) ?? { category: entry.category, count: 0, averageConfidence: 0 };
      current.averageConfidence = ((current.averageConfidence * current.count) + entry.confidence) / (current.count + 1);
      current.count += 1;
      grouped.set(entry.category, current);
    }

    return NextResponse.json({
      data: {
        ...agent,
        memory: undefined,
        tasks: undefined,
        knowledge,
        learningSessions: agent.tasks,
        evolution: null,
        protectiveMode: null,
        _count: {
          knowledge: agent._count.memory,
          learningSessions: agent._count.tasks,
          tasks: agent._count.tasks,
        },
      },
      knowledgeByCategory: Array.from(grouped.values()),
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
