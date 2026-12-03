import { NextRequest, NextResponse } from 'next/server';
import { requireStudioActor, studioErrorResponse } from '@/lib/technology-studio/api-guard';
import { removeStudioAssignment } from '@/lib/technology-studio/service';

type RouteContext = { params: Promise<{ id: string; assignmentId: string }> };

export async function DELETE(_request: NextRequest, context?: RouteContext) {
  const guard = await requireStudioActor();
  if (!guard.ok) return guard.response;
  const params = (await context?.params) ?? null;
  const projectId = params?.id;
  const assignmentId = params?.assignmentId;
  if (!projectId || !assignmentId) return NextResponse.json({ error: 'Missing assignment id' }, { status: 400 });
  const result = await removeStudioAssignment(guard.actor, projectId, assignmentId);
  if (!result.ok) return studioErrorResponse(result);
  return NextResponse.json({ assignment: result.value });
}
