import { NextResponse, type NextRequest } from 'next/server';
import { verifySessionToken } from '@/lib/auth';
import { emergencyMutationResponse } from '@/lib/governance/http';

/**
 * Bearer-session authentication for legacy route handlers.
 *
 * Also applies the emergency controls to state-changing requests: this helper
 * is the shared entry point of several mutating routes that do not go through
 * `secureRoute`, and an emergency stop that only some routes honour is not a
 * stop. Reads are never blocked.
 */
export async function authenticateBearerSession(request: NextRequest): Promise<{ userId: string } | NextResponse> {
  const authHeader = await (await import('next/headers')).headers();
  const authorization = authHeader.get('authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const token = authorization.substring(7);
  const session = await verifySessionToken(token);
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const emergencyBlock = await emergencyMutationResponse(request.method);
  if (emergencyBlock) return emergencyBlock;
  return session;
}
