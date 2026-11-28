/**
 * GET /api/health
 * Minimal public health summary. Detailed subsystem diagnostics live at
 * /api/health/deep, which requires an authenticated operator role.
 */

import { NextResponse } from 'next/server';
import { db } from '@/lib/db';

const VERSION = process.env.npm_package_version ?? '1.0.0';

export async function GET() {
  const timestamp = new Date().toISOString();

  try {
    if (typeof db.$queryRaw !== 'function') {
      throw new Error('Database connection could not be verified');
    }
    await db.$queryRaw`SELECT 1 as ok`;
    return NextResponse.json({ status: 'healthy', timestamp, version: VERSION });
  } catch {
    // Public probes should not disclose driver errors, datasource details, or
    // tenant/business counts. Keep the operator detail on /api/health/deep.
    return NextResponse.json(
      { status: 'unhealthy', timestamp, version: VERSION, error: 'Health check failed' },
      { status: 503 },
    );
  }
}
