import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/api-auth';
import {
  isSuperAdminRole,
  addServiceEntry,
  listServiceEntries,
  type ServiceEntryInput,
} from '@/lib/super-admin/service-registry';

/**
 * Super-Admin "Add Anything" service registry — collection endpoint.
 *
 * GET  /api/super-admin/services           list (optional ?category= ?status=)
 * POST /api/super-admin/services           add / upsert (by slug)
 *
 * Gate: super_admin / platform_super_admin only. Every mutation writes an
 * audit event inside the registry lib (single write path).
 */
export async function GET(request: NextRequest) {
  try {
    const user = await requireRole('super_admin', 'platform_super_admin');
    if (!isSuperAdminRole(user.role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const { searchParams } = new URL(request.url);
    const entries = await listServiceEntries({
      category: searchParams.get('category') ?? undefined,
      status: searchParams.get('status') ?? undefined,
    });
    return NextResponse.json({ entries, count: entries.length });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unauthorized';
    const status = message === 'Forbidden' ? 403 : 401;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireRole('super_admin', 'platform_super_admin');
    if (!isSuperAdminRole(user.role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Request body must be JSON' }, { status: 400 });
    }
    const result = await addServiceEntry(body as ServiceEntryInput, {
      userId: user.userId,
      role: user.role,
    });
    if (!result.ok) {
      return NextResponse.json({ error: 'Validation failed', errors: result.errors }, { status: 400 });
    }
    return NextResponse.json(
      { entry: result.entry, created: result.created },
      { status: result.created ? 201 : 200 },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unauthorized';
    const status = message === 'Forbidden' ? 403 : 401;
    return NextResponse.json({ error: message }, { status });
  }
}
