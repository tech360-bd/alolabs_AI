import { NextRequest, NextResponse } from 'next/server';
import { requireStudioActor, readJson, studioErrorResponse } from '@/lib/technology-studio/api-guard';
import { recordReferenceAnalysis } from '@/lib/technology-studio/release';

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context?: RouteContext) {
  const guard = await requireStudioActor();
  if (!guard.ok) return guard.response;
  const params = (await context?.params) ?? null;
  if (!params?.id) return NextResponse.json({ error: 'Missing project id' }, { status: 400 });
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const result = await recordReferenceAnalysis(guard.actor, params.id, body.value);
  if (!result.ok) return studioErrorResponse(result);
  return NextResponse.json({ analysis: result.value }, { status: 201 });
}
