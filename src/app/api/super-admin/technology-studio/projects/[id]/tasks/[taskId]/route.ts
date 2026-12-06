import { NextRequest, NextResponse } from 'next/server';
import { requireStudioActor, readJson, studioErrorResponse } from '@/lib/technology-studio/api-guard';
import { updateStudioTask } from '@/lib/technology-studio/service';

type RouteContext = { params: Promise<{ id: string; taskId: string }> };

export async function PATCH(request: NextRequest, context?: RouteContext) {
  const guard = await requireStudioActor();
  if (!guard.ok) return guard.response;
  const params = (await context?.params) ?? null;
  if (!params?.id || !params?.taskId) return NextResponse.json({ error: 'Missing task id' }, { status: 400 });
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const result = await updateStudioTask(guard.actor, params.id, params.taskId, body.value);
  if (!result.ok) return studioErrorResponse(result);
  return NextResponse.json({ task: result.value });
}
