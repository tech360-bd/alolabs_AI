/**
 * Technology Innovation Studio — shared API guard.
 *
 * Authentication and tenant resolution come from the existing auth layer.
 * Studio access is additionally restricted to Super Admin roles; the tenant is
 * always the authenticated session's company, never a client-supplied value.
 */

import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/api-auth';
import { isSuperAdminRole } from '@/lib/super-admin/service-registry';
import type { StudioActor } from './service';

export type StudioGuardResult =
  | { ok: true; actor: StudioActor }
  | { ok: false; response: NextResponse };

export async function requireStudioActor(): Promise<StudioGuardResult> {
  try {
    const user = await requireRole('super_admin', 'platform_super_admin');
    if (!isSuperAdminRole(user.role)) {
      return { ok: false, response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
    }
    if (!user.companyId) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: 'Company context required. Select a tenant before using Technology Innovation Studio.' },
          { status: 403 },
        ),
      };
    }
    return {
      ok: true,
      actor: { userId: user.userId, role: user.role, companyId: user.companyId },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unauthorized';
    return {
      ok: false,
      response: NextResponse.json(
        { error: message === 'Forbidden' ? 'Forbidden' : 'Unauthorized' },
        { status: message === 'Forbidden' ? 403 : 401 },
      ),
    };
  }
}

export function studioErrorResponse(result: { status: number; error: string; errors?: string[] }): NextResponse {
  return NextResponse.json(
    { error: result.error, ...(result.errors ? { errors: result.errors } : {}) },
    { status: result.status },
  );
}

export async function readJson(request: Request): Promise<{ ok: true; value: unknown } | { ok: false; response: NextResponse }> {
  try {
    return { ok: true, value: await request.json() };
  } catch {
    return { ok: false, response: NextResponse.json({ error: 'Request body must be JSON' }, { status: 400 }) };
  }
}