import { NextRequest, NextResponse } from 'next/server';
import { requireStudioActor, readJson, studioErrorResponse } from '@/lib/technology-studio/api-guard';
import { listStudioRuns } from '@/lib/technology-studio/release';
import { runStudioVerification } from '@/lib/technology-studio/workspace';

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
  const result = await listStudioRuns(guard.actor, id);
  if (!result.ok) return studioErrorResponse(result);
  return NextResponse.json({ runs: result.value });
}

/**
 * Execute one server-allowlisted metadata/syntax check in a temporary workspace.
 * Arbitrary shell commands and project test execution are never accepted.
 */
export async function POST(request: NextRequest, context?: RouteContext) {
  const guard = await requireStudioActor();
  if (!guard.ok) return guard.response;
  const id = await resolveId(context);
  if (!id) return NextResponse.json({ error: 'Missing project id' }, { status: 400 });
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const result = await runStudioVerification(guard.actor, id, body.value);
  if (!result.ok) return studioErrorResponse(result);
  return NextResponse.json({ run: result.value }, { status: 201 });
}
