import { NextRequest, NextResponse } from 'next/server';
import { requireStudioActor, studioErrorResponse } from '@/lib/technology-studio/api-guard';
import { listStudioEvents } from '@/lib/technology-studio/service';

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, context?: RouteContext) {
  const guard = await requireStudioActor();
  if (!guard.ok) return guard.response;
  const params = (await context?.params) ?? null;
  if (!params?.id) return NextResponse.json({ error: 'Missing project id' }, { status: 400 });
  const limit = Number(new URL(request.url).searchParams.get('limit') ?? '100');
  const result = await listStudioEvents(guard.actor, params.id, Number.isFinite(limit) ? limit : 100);
  if (!result.ok) return studioErrorResponse(result);
  return NextResponse.json({ events: result.value });
}
