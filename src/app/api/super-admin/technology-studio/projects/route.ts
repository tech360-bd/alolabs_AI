import { NextRequest, NextResponse } from 'next/server';
import { requireStudioActor, readJson, studioErrorResponse } from '@/lib/technology-studio/api-guard';
import { createStudioProject, listStudioProjects } from '@/lib/technology-studio/service';

/**
 * Technology Innovation Studio — project collection.
 *
 * GET  /api/super-admin/technology-studio/projects
 * POST /api/super-admin/technology-studio/projects
 *
 * Super Admin + tenant context required. No production deployment occurs from
 * any studio route.
 */
export async function GET(request: NextRequest) {
  const guard = await requireStudioActor();
  if (!guard.ok) return guard.response;
  const { searchParams } = new URL(request.url);
  const result = await listStudioProjects(guard.actor, {
    status: searchParams.get('status') ?? undefined,
    mode: searchParams.get('mode') ?? undefined,
  });
  if (!result.ok) return studioErrorResponse(result);
  return NextResponse.json({ projects: result.value, count: result.value.length });
}

export async function POST(request: NextRequest) {
  const guard = await requireStudioActor();
  if (!guard.ok) return guard.response;
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const result = await createStudioProject(guard.actor, body.value);
  if (!result.ok) return studioErrorResponse(result);
  return NextResponse.json({ project: result.value }, { status: 201 });
}