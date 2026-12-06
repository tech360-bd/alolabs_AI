/**
 * `writeAuditEvent` and its transaction client.
 *
 * An emergency control change writes its audit events inside a transaction, so
 * a change that fails half-way leaves neither flags nor audit rows behind. That
 * only holds if the audit write goes through the transaction client the caller
 * passed: on MySQL the shared client is a different connection, and a row
 * written through it commits even when the transaction rolls back. On SQLite
 * both share one connection, so the integration tests cannot show the
 * difference — which is exactly why the choice of client is pinned here.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

type CreateArgs = { data: Record<string, unknown> };

const shared = vi.hoisted(() => ({
  create: vi.fn(async (_args: CreateArgs) => ({ id: 'shared' })),
}));

vi.mock('@/lib/db', () => ({ db: { auditEvent: { create: shared.create } } }));

import { writeAuditEvent } from '@/lib/audit-events';

afterEach(() => {
  shared.create.mockClear();
});

describe('writeAuditEvent', () => {
  it('writes through the client it is given, not the shared client', async () => {
    const txCreate = vi.fn(async (_args: CreateArgs) => ({ id: 'tx' }));

    await writeAuditEvent({
      action: 'emergency.activate',
      resource: 'emergency-control',
      resourceId: 'global_stop',
      client: { auditEvent: { create: txCreate } } as never,
    });

    expect(txCreate).toHaveBeenCalledTimes(1);
    expect(shared.create).not.toHaveBeenCalled();
    expect(txCreate.mock.lastCall?.[0].data).toMatchObject({
      action: 'emergency.activate',
      resource: 'emergency-control',
      resourceId: 'global_stop',
    });
  });

  it('uses the shared client when no client is given', async () => {
    await writeAuditEvent({ action: 'emergency.cron_skipped', resource: 'cron-job', resourceId: 'health-check' });

    expect(shared.create).toHaveBeenCalledTimes(1);
    expect(shared.create.mock.lastCall?.[0].data).toMatchObject({
      action: 'emergency.cron_skipped',
      resource: 'cron-job',
      resourceId: 'health-check',
    });
  });

  it('redacts secret-shaped detail keys whichever client it writes through', async () => {
    const txCreate = vi.fn(async (_args: CreateArgs) => ({ id: 'tx' }));

    await writeAuditEvent({
      action: 'emergency.activate',
      resource: 'emergency-control',
      details: { reason: 'incident', apiKey: 'secret', token: 'secret' },
      client: { auditEvent: { create: txCreate } } as never,
    });

    expect(JSON.parse(String(txCreate.mock.lastCall?.[0].data.details))).toEqual({
      reason: 'incident',
      apiKey: '[redacted]',
      token: '[redacted]',
    });
  });
});
