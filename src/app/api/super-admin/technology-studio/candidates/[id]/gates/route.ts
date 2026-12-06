import { NextRequest, NextResponse } from 'next/server';
import { requireStudioActor, readJson, studioErrorResponse } from '@/lib/technology-studio/api-guard';
import { getCandidateReadiness, recordGateResult } from '@/lib/technology-studio/release';

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, context?: RouteContext) {
  const guard = await requireStudioActor();
  if (!guard.ok) return guard.response;
  const params = (await context?.params) ?? null;
  if (!params?.id) return NextResponse.json({ error: 'Missing candidate id' }, { status: 400 });
  const result = await getCandidateReadiness(guard.actor, params.id);
  if (!result.ok) return studioErrorResponse(result);
  return NextResponse.json({ readiness: result.value });
}

export async function POST(request: NextRequest, context?: RouteContext) {
  const guard = await requireStudioActor();
  if (!guard.ok) return guard.response;
  const params = (await context?.params) ?? null;
  if (!params?.id) return NextResponse.json({ error: 'Missing candidate id' }, { status: 400 });
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const result = await recordGateResult(guard.actor, params.id, body.value);
  if (!result.ok) return studioErrorResponse(result);
  return NextResponse.json({ gate: result.value }, { status: 201 });
}
