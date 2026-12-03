import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireRole } from '@/lib/api-auth'
import { resolveClientIp, UNKNOWN_CLIENT_IP } from '@/lib/request-ip'
import { readEnabled } from '@/lib/governance/emergency-state'
import {
  EMERGENCY_CONTROLS,
  EmergencyControlError,
  MIN_LIFT_REASON_LENGTH,
  setAllEmergencyControls,
  setEmergencyControl,
} from '@/lib/governance/emergency'

/**
 * Emergency control console.
 *
 * GET  — any administrator may look at the state of the controls.
 * POST — only the platform owner (`super_admin`) may engage or lift one, and
 *        lifting requires a reason. Both rules are enforced in
 *        `@/lib/governance/emergency`, which also performs the real side
 *        effects (session revocation, job cancellation) and writes the audit
 *        trail; this route only authenticates and shapes the response.
 */
export async function GET(request: NextRequest) {
  try {
    await requireRole('super_admin', 'admin');
    const settings = await db.settings.findMany({
      where: { key: { startsWith: 'emergency_' } },
    })
    const stateMap: Record<string, { enabled: boolean; updatedAt: string | null }> = {}
    for (const s of settings) {
      stateMap[s.key] = {
        // Both historical value shapes are understood (`{enabled}`, `{active}`,
        // `"true"`); a row that cannot be read is reported as off rather than
        // crashing the console.
        enabled: readEnabled(s.value),
        updatedAt: s.updatedAt?.toISOString() ?? null,
      }
    }

    // Log query for activity
    const recentLogs = await db.serverLog.findMany({
      where: { message: { contains: 'emergency' } },
      orderBy: { createdAt: 'desc' },
      take: 20,
    })

    const toggles = EMERGENCY_CONTROLS.map((control) => ({
      key: control.key,
      label: control.label,
      enforces: control.enforces,
      ownerOnly: true,
      enabled: stateMap[control.key]?.enabled ?? false,
      updatedAt: stateMap[control.key]?.updatedAt ?? null,
    }))

    return NextResponse.json({
      toggles,
      ownerRole: 'super_admin',
      liftReasonMinLength: MIN_LIFT_REASON_LENGTH,
      activity: recentLogs.map((l) => ({
        id: l.id,
        level: l.level,
        message: l.message,
        metadata: l.metadata,
        createdAt: l.createdAt.toISOString(),
      })),
    })
  } catch (error) {
    if (error instanceof Error && (error.message === 'Unauthorized' || error.message === 'Forbidden')) {
      return NextResponse.json({ error: error.message === 'Forbidden' ? 'Forbidden' : 'Unauthorized' }, { status: error.message === 'Forbidden' ? 403 : 401 });
    }
    console.error('Emergency GET error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireRole('super_admin');
    const body = await request.json() as { action?: unknown; enabled?: unknown; reason?: unknown }

    const action = typeof body.action === 'string' ? body.action : '';
    const enabled = body.enabled === true;
    const reason = typeof body.reason === 'string' ? body.reason : null;
    if (!action) {
      return NextResponse.json({ error: 'action is required', code: 'UNKNOWN_CONTROL' }, { status: 400 });
    }

    const clientIp = resolveClientIp(request);
    const actor = {
      userId: user.userId,
      role: user.role,
      name: user.name,
      ipAddress: clientIp !== UNKNOWN_CLIENT_IP ? clientIp : null,
      requestId: request.headers.get('x-request-id'),
    };

    if (action === 'all') {
      const results = await setAllEmergencyControls({ enabled, reason, actor });
      return NextResponse.json({
        success: true,
        action,
        enabled,
        results: results.map((result) => ({ control: result.control, key: result.key, effects: result.effects })),
      });
    }

    const result = await setEmergencyControl({ control: action, enabled, reason, actor });
    return NextResponse.json({
      success: true,
      action,
      enabled: result.enabled,
      control: result.control,
      key: result.key,
      changedAt: result.changedAt,
      effects: result.effects,
    })
  } catch (error) {
    if (error instanceof EmergencyControlError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof Error && (error.message === 'Unauthorized' || error.message === 'Forbidden')) {
      return NextResponse.json({ error: error.message === 'Forbidden' ? 'Forbidden' : 'Unauthorized' }, { status: error.message === 'Forbidden' ? 403 : 401 });
    }
    console.error('Emergency POST error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
