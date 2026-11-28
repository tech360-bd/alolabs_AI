import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/api-auth';
import {
  isSuperAdminRole,
  getServiceEntry,
  updateServiceEntry,
  deleteServiceEntry,
  type ServiceEntryInput,
} from '@/lib/super-admin/service-registry';

/**
 * Super-Admin "Add Anything" service registry — single-entry endpoint.
 *
 * GET    /api/super-admin/services/{id|slug}   read one
 * PATCH  /api/super-admin/services/{id|slug}   partial update (re-validated as a whole)
 * DELETE /api/super-admin/services/{id|slug}   remove
 *
 * Gate: super_admin / platform_super_admin only. Every mutation writes an
 * audit event inside the registry lib (single write path).
 */
type RouteContext = { params: Promise<{ id: string }> };

async function resolveId(context?: RouteContext): Promise<string | null> {
  const params = (await context?.params) ?? null;
  const id = params && typeof params === 'object' && 'id' in params ? (params as { id?: string }).id : undefined;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

export async function GET(_request: NextRequest, context?: RouteContext) {
  try {
    const user = await requireRole('super_admin', 'platform_super_admin');
    if (!isSuperAdminRole(user.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    const id = await resolveId(context);
    if (!id) return NextResponse.json({ error: 'Missing entry id' }, { status: 400 });
    const entry = await getServiceEntry(id);
    if (!entry) return NextResponse.json({ error: 'Service entry not found' }, { status: 404 });
    return NextResponse.json({ entry });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unauthorized';
    const status = message === 'Forbidden' ? 403 : 401;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function PATCH(request: NextRequest, context?: RouteContext) {
  try {
    const user = await requireRole('super_admin', 'platform_super_admin');
    if (!isSuperAdminRole(user.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    const id = await resolveId(context);
    if (!id) return NextResponse.json({ error: 'Missing entry id' }, { status: 400 });
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Request body must be JSON' }, { status: 400 });
    }
    const result = await updateServiceEntry(id, (body ?? {}) as Partial<ServiceEntryInput>, {
      userId: user.userId,
      role: user.role,
    });
    if (!result.ok) {
      const notFound = result.errors.includes('service entry not found');
      return NextResponse.json(
        { error: notFound ? 'Service entry not found' : 'Validation failed', errors: result.errors },
        { status: notFound ? 404 : 400 },
      );
    }
    return NextResponse.json({ entry: result.entry });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unauthorized';
    const status = message === 'Forbidden' ? 403 : 401;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function DELETE(_request: NextRequest, context?: RouteContext) {
  try {
    const user = await requireRole('super_admin', 'platform_super_admin');
    if (!isSuperAdminRole(user.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    const id = await resolveId(context);
    if (!id) return NextResponse.json({ error: 'Missing entry id' }, { status: 400 });
    const result = await deleteServiceEntry(id, { userId: user.userId, role: user.role });
    if (!result.ok) {
      const notFound = result.errors.includes('service entry not found');
      return NextResponse.json(
        { error: notFound ? 'Service entry not found' : 'Forbidden', errors: result.errors },
        { status: notFound ? 404 : 403 },
      );
    }
    return NextResponse.json({ deleted: result.slug });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unauthorized';
    const status = message === 'Forbidden' ? 403 : 401;
    return NextResponse.json({ error: message }, { status });
  }
}
