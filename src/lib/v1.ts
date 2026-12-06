/**
 * ALO Labs AgentOS — /api/v1 helpers
 *
 * Thin, uniform wrappers so every v1 route has identical auth, error shape,
 * and tenant scoping.
 */

import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { authenticateV1, hasScope, type V1Identity } from '@/lib/v1-auth';
import { db } from '@/lib/db';
import { checkEndpointLimit } from '@/lib/security/rate-limiter';
import { EmergencyStopError } from '@/lib/governance/http';

export interface V1Context {
  identity: V1Identity;
}

/**
 * Is this path part of the public AI service plane (`/api/v1/ai/<service>`)?
 * That plane returns sanitised DTOs only and is the single place a client
 * company's API key is accepted. `/api/v1/ai/health` is public liveness.
 */
export function isAiServicePlanePath(pathname: string): boolean {
  const segments = pathname.split('/').filter(Boolean);
  return segments[0] === 'api' && segments[1] === 'v1' && segments[2] === 'ai'
    && segments.length >= 4 && segments[3] !== 'health';
}

/** Authenticate the request or throw a uniform 401. */
export async function v1Auth(request: NextRequest): Promise<V1Identity> {
  const identity = await authenticateV1(request, {
    allowClientKeys: isAiServicePlanePath(request.nextUrl.pathname),
  });
  if (!identity) {
    throw new V1Error('Unauthorized', 401);
  }
  return identity;
}

export class V1Error extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code = 'ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Run a v1 handler with uniform auth + error handling. */
export function v1Handler<T>(
  handler: (ctx: V1Context, request: NextRequest) => Promise<T>,
): (request: NextRequest) => Promise<NextResponse> {
  return async (request: NextRequest) => {
    try {
      const identity = await v1Auth(request);
      // Every API key is least-privilege by default. Session users are
      // separately bound to a company membership. Permission naming follows
      // resource:read, resource:write and resource:execute.
      const segments = request.nextUrl.pathname.split('/').filter(Boolean);

      // F2: /v1/ai/** routes use the documented `ai:<service>` scope form
      // (e.g. ai:chat, ai:tasks, ai:knowledge:search). The generic path
      // derivation below would produce `ai:write` / `ai:read` which is not a
      // documented scope. The /v1/ai/tasks endpoint handles its own scope
      // check via requireEntitlement(), so v1Handler must NOT additionally
      // require ai:read/ai:write here (that would block valid keys).
      const isAiServicePlane = segments[2] === 'ai' && segments.length >= 4 && segments[3] !== 'health';
      if (!isAiServicePlane) {
        const resource = segments[2] === 'command' ? 'runs' : segments[2];
        const action =
          segments.includes('run') ||
          segments.includes('execute') ||
          segments.includes('inference') ||
          segments[2] === 'command'
            ? 'execute'
            : request.method === 'GET' ? 'read' : 'write';
        if (identity.kind === 'apiKey' && resource && !hasScope(identity, `${resource}:${action}`)) {
          throw new V1Error(`Scope required: ${resource}:${action}`, 403, 'FORBIDDEN');
        }
      }
      const data = await handler({ identity }, request);
      const asyncCommand = request.method === 'POST' && (
        segments[2] === 'command' || segments[2] === 'runs' ||
        (segments[2] === 'workflows' && segments.includes('run'))
      );
      return NextResponse.json({ success: true, data }, { status: asyncCommand ? 202 : 200 });
    } catch (error) {
      if (error instanceof V1Error) {
        return NextResponse.json(
          { success: false, error: { code: error.code, message: error.message } },
          { status: error.status },
        );
      }
      // A service-layer chokepoint (for example `startCall`) refused because an
      // emergency control is engaged. Same 503 contract as the HTTP gate, in the
      // v1 error shape.
      if (error instanceof EmergencyStopError) {
        return NextResponse.json(
          {
            success: false,
            error: { code: error.code, message: error.message, details: { control: error.decision.control } },
          },
          { status: error.status, headers: { 'retry-after': '60' } },
        );
      }
      console.error('[api/v1]', error);
      return NextResponse.json(
        { success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } },
        { status: 500 },
      );
    }
  };
}

/** Ensure a project belongs to this company before linking a run or artifact. */
export async function v1ProjectAccess(projectId: string, companyId: string): Promise<void> {
  const project = await db.project.findFirst({ where: { id: projectId, companyId }, select: { id: true } });
  if (!project) throw new V1Error('Project not found', 404, 'NOT_FOUND');
}

/** Pagination params from the query string. */
export function v1Pagination(request: NextRequest): { limit: number; offset: number } {
  const q = request.nextUrl.searchParams;
  const limit = Math.min(200, Math.max(1, parseInt(q.get('limit') ?? '50', 10) || 50));
  const offset = Math.max(0, parseInt(q.get('offset') ?? '0', 10) || 0);
  return { limit, offset };
}

/** Read + validate a JSON body. */
export async function v1Body<T>(request: NextRequest): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new V1Error('Invalid JSON body', 400, 'VALIDATION_ERROR');
  }
}

/**
 * Per-tenant rate limit for a v1 route, backed by the shared limiter
 * (Redis when available, in-memory otherwise). Each route path is its own
 * bucket; callers may narrow it by passing an explicit endpoint name.
 *
 * Call this INSIDE a v1Handler handler after any cheap validation, before
 * expensive work (inference, DB-heavy aggregation). It throws a uniform 429.
 */
export async function v1RateLimit(request: NextRequest, identity: V1Identity, endpoint?: string): Promise<void> {
  const name = endpoint ?? request.nextUrl.pathname;
  const result = await checkEndpointLimit(name, identity.companyId);
  if (!result.allowed) {
    throw new V1Error('Rate limit exceeded. Retry after the reset window.', 429, 'RATE_LIMITED');
  }
}
