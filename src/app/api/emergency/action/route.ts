import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/api-auth';
import { resolveClientIp, UNKNOWN_CLIENT_IP } from '@/lib/request-ip';
import {
  EmergencyControlError,
  setAllEmergencyControls,
  setEmergencyControl,
} from '@/lib/governance/emergency';

/**
 * Legacy emergency console (`POST /api/emergency/action`).
 *
 * Kept for callers written against the older action names. It is a thin
 * adapter over `@/lib/governance/emergency`, so it inherits the owner-only
 * rule, the reason requirement when lifting, the real side effects and the
 * audit trail. `stop_all` now engages every control — including the global
 * stop, which the previous implementation never set — instead of writing seven
 * flags nothing enforced.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await requireRole('super_admin');
    const body = await request.json();
    const { action, activate, reason } = body as {
      action?: unknown;
      activate?: unknown;
      reason?: unknown;
    };

    const validActions = [
      'stop_all_communication', 'stop_gpu_jobs', 'disable_paid_services',
      'read_only_mode', 'revoke_sessions', 'stop_queues', 'block_api_keys',
      'stop_all',
    ];

    if (typeof action !== 'string' || !validActions.includes(action)) {
      return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    }

    const clientIp = resolveClientIp(request);
    const actor = {
      userId: user.userId,
      role: user.role,
      name: user.name,
      ipAddress: clientIp !== UNKNOWN_CLIENT_IP ? clientIp : null,
      requestId: request.headers.get('x-request-id'),
    };
    const liftReason = typeof reason === 'string' ? reason : null;

    if (action === 'stop_all') {
      // `activate` was ignored by the old route (it always engaged). Explicit
      // `false` now lifts every control, which requires a reason.
      const enabled = activate !== false;
      const results = await setAllEmergencyControls({ enabled, reason: liftReason, actor });
      return NextResponse.json({
        success: true,
        action,
        active: enabled,
        message: enabled ? 'All emergency stops activated' : 'All emergency stops lifted',
        results: results.map((result) => ({ control: result.control, key: result.key, effects: result.effects })),
      });
    }

    const result = await setEmergencyControl({
      control: action,
      enabled: activate === true,
      reason: liftReason,
      actor,
    });

    return NextResponse.json({
      success: true,
      action,
      active: result.enabled,
      control: result.control,
      key: result.key,
      changedAt: result.changedAt,
      effects: result.effects,
    });
  } catch (error: unknown) {
    if (error instanceof EmergencyControlError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof Error && error.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (error instanceof Error && error.message === 'Forbidden') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    console.error('Emergency action POST error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
