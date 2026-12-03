import { NextRequest, NextResponse } from 'next/server';
import { requireStudioActor, readJson, studioErrorResponse } from '@/lib/technology-studio/api-guard';
import { listStudioApprovals, requestReleaseApproval } from '@/lib/technology-studio/release';

type RouteContext = { params: Promise<{ id: string }> };

async function resolveId(context?: RouteContext): Promise<string | null> {
  const params = (await context?.params) ?? null;
  const id = params && typeof params === 'object' && 'id' in params ? (params as { id?: string }).id : undefined;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

export async function GET(_request: NextRequest, context?: RouteContext) {
  const guard = await requireStudioActor();
  if (!guard.ok) return guard.response;
  const id = await resolveId(context);
  if (!id) return NextResponse.json({ error: 'Missing project id' }, { status: 400 });
  const result = await listStudioApprovals(guard.actor, id);
  if (!result.ok) return studioErrorResponse(result);
  return NextResponse.json({ approvals: result.value });
}

export async function POST(request: NextRequest, context?: RouteContext) {
  const guard = await requireStudioActor();
  if (!guard.ok) return guard.response;
  const id = await resolveId(context);
  if (!id) return NextResponse.json({ error: 'Missing project id' }, { status: 400 });
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const candidateId = (body.value as { candidateId?: unknown })?.candidateId;
  if (typeof candidateId !== 'string' || !candidateId) {
    return NextResponse.json({ error: 'candidateId is required' }, { status: 400 });
  }
  const result = await requestReleaseApproval(guard.actor, id, candidateId);
  if (!result.ok) return studioErrorResponse(result);
  return NextResponse.json({ approval: result.value }, { status: 201 });
}
