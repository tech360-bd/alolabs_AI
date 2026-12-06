import { NextResponse } from 'next/server';
import { requireStudioActor, studioErrorResponse } from '@/lib/technology-studio/api-guard';
import { listEligibleAgents } from '@/lib/technology-studio/service';

export async function GET() {
  const guard = await requireStudioActor();
  if (!guard.ok) return guard.response;
  const result = await listEligibleAgents(guard.actor);
  if (!result.ok) return studioErrorResponse(result);
  return NextResponse.json({ agents: result.value, count: result.value.length });
}
