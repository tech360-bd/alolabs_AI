import { NextRequest, NextResponse } from 'next/server';
import { requireStudioActor, readJson, studioErrorResponse } from '@/lib/technology-studio/api-guard';
import { listStudioMessages, postStudioMessage } from '@/lib/technology-studio/service';

type RouteContext = { params: Promise<{ id: string; conversationId: string }> };

export async function GET(_request: NextRequest, context?: RouteContext) {
  const guard = await requireStudioActor();
  if (!guard.ok) return guard.response;
  const params = (await context?.params) ?? null;
  if (!params?.id || !params?.conversationId) return NextResponse.json({ error: 'Missing conversation id' }, { status: 400 });
  const result = await listStudioMessages(guard.actor, params.id, params.conversationId);
  if (!result.ok) return studioErrorResponse(result);
  return NextResponse.json({ messages: result.value });
}

export async function POST(request: NextRequest, context?: RouteContext) {
  const guard = await requireStudioActor();
  if (!guard.ok) return guard.response;
  const params = (await context?.params) ?? null;
  if (!params?.id || !params?.conversationId) return NextResponse.json({ error: 'Missing conversation id' }, { status: 400 });
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const result = await postStudioMessage(guard.actor, params.id, params.conversationId, body.value);
  if (!result.ok) return studioErrorResponse(result);
  return NextResponse.json({ message: result.value }, { status: 201 });
}
