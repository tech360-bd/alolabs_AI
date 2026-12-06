// @vitest-environment node
/**
 * The emergency-state loader: what it reads, how long it trusts what it read,
 * and what it does with a value it cannot understand.
 *
 * Three properties are load-bearing during an incident and had no test before
 * this file (mutation survivors M02, M04, M05):
 *
 *   - a legacy `{active: true}` row — written by the older
 *     `/api/emergency/action` console — is honoured, so a stop set through one
 *     console is never invisible to the other;
 *   - a successful read is trusted for exactly 5 seconds, which is the
 *     propagation bound the runbook promises;
 *   - a failed read is retried after 1 second, so a database blip does not pin
 *     "unavailable" (and therefore fail-closed) for the whole incident.
 *
 * Real SQLite database, production loader, no mocked governance.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createRealDb, type RealDb } from '../helpers/real-db';
import {
  EMERGENCY_KEYS,
  loadGovernanceState,
  peekGovernanceState,
  readEnabled,
  resetGovernanceStateCache,
} from '@/lib/governance/emergency-state';

let real: RealDb;
let db: PrismaClient;

beforeAll(async () => {
  real = await createRealDb('emergency-state-loader');
  db = real.db;
});

afterAll(async () => {
  await real?.cleanup();
});

beforeEach(async () => {
  await db.settings.deleteMany({ where: { key: { startsWith: 'emergency' } } });
  resetGovernanceStateCache();
});

afterEach(() => {
  // A failed assertion must not leave an outage spy installed for the next test.
  vi.restoreAllMocks();
  resetGovernanceStateCache();
});

const row = (key: string, value: unknown) =>
  db.settings.create({ data: { key, value: typeof value === 'string' ? value : JSON.stringify(value), type: 'json' } });

describe('legacy and canonical writers', () => {
  it('honours a legacy {active: true} row written by the older console', async () => {
    await row('emergency:stop_all', { active: true, activatedAt: new Date().toISOString(), activatedBy: 'legacy console' });

    const state = await loadGovernanceState({ refresh: true });
    expect(state.source).toBe('database');
    expect(state.globalStop).toBe(true);
  });

  it('honours every legacy key the older console writes', async () => {
    await row('emergency:read_only_mode', { active: true });
    await row('emergency:disable_paid_services', { active: true });
    await row('emergency:stop_all_communication', { active: true });
    await row('emergency:stop_queues', { active: true });
    await row('emergency:block_api_keys', { active: true });
    await row('emergency:stop_gpu_jobs', { active: true });

    const state = await loadGovernanceState({ refresh: true });
    expect(state).toMatchObject({
      globalStop: false,
      readOnly: true,
      paidDisabled: true,
      externalCommsStopped: true,
      queuesStopped: true,
      apiKeysBlocked: true,
      gpuJobsStopped: true,
      source: 'database',
    });
  });

  it('reads a legacy {active: false} row as lifted, and a control is off only when every writer says so', async () => {
    await row('emergency:global_stop', { enabled: true });
    await row('emergency:stop_all', { active: false });
    // Canonical row still engaged: the OR of the two namespaces is what counts.
    expect((await loadGovernanceState({ refresh: true })).globalStop).toBe(true);

    await db.settings.update({ where: { key: 'emergency:global_stop' }, data: { value: JSON.stringify({ enabled: false }) } });
    resetGovernanceStateCache();
    expect((await loadGovernanceState({ refresh: true })).globalStop).toBe(false);
  });

  it('honours the canonical {enabled: true} row', async () => {
    await row(EMERGENCY_KEYS.queuesStopped, { enabled: true });
    expect((await loadGovernanceState({ refresh: true })).queuesStopped).toBe(true);
  });
});

describe('values the loader cannot understand', () => {
  it('reads only an explicit boolean true as engaged', () => {
    expect(readEnabled('true')).toBe(true);
    expect(readEnabled('{"enabled":true}')).toBe(true);
    expect(readEnabled('{"active":true}')).toBe(true);
    expect(readEnabled('{"enabled":false,"active":true}')).toBe(true);
    expect(readEnabled(' true ')).toBe(true);

    expect(readEnabled('false')).toBe(false);
    expect(readEnabled('')).toBe(false);
    expect(readEnabled('{"enabled":false}')).toBe(false);
    expect(readEnabled('{"active":false}')).toBe(false);
    // A truthy string, a number, a JSON string, null and broken JSON are not
    // "engaged": nothing is inferred from a value the writer never produces.
    expect(readEnabled('{"enabled":"true"}')).toBe(false);
    expect(readEnabled('{"active":1}')).toBe(false);
    expect(readEnabled('1')).toBe(false);
    expect(readEnabled('"true"')).toBe(false);
    expect(readEnabled('null')).toBe(false);
    expect(readEnabled('{not json')).toBe(false);
    expect(readEnabled('[true]')).toBe(false);
    expect(readEnabled(undefined)).toBe(false);
    expect(readEnabled(null)).toBe(false);
    expect(readEnabled(1)).toBe(false);
    expect(readEnabled(true)).toBe(false);
  });

  it('reports a malformed row as not engaged and a readable state', async () => {
    await row(EMERGENCY_KEYS.globalStop, '{not json');
    const state = await loadGovernanceState({ refresh: true });
    expect(state.source).toBe('database');
    expect(state.globalStop).toBe(false);
  });

  it('reports an unreadable table as unavailable with every flag false', async () => {
    const outage = vi.spyOn(db.settings, 'findMany').mockRejectedValue(new Error('settings table unavailable'));
    const state = await loadGovernanceState({ refresh: true });
    expect(state.source).toBe('unavailable');
    expect(state).toMatchObject({
      globalStop: false,
      readOnly: false,
      paidDisabled: false,
      externalCommsStopped: false,
      queuesStopped: false,
      apiKeysBlocked: false,
      gpuJobsStopped: false,
      sessionsRevokedAt: null,
    });
    outage.mockRestore();
  });
});

describe('how long a read is trusted', () => {
  it('trusts a successful read for 5 seconds, then reads again', async () => {
    const reads = vi.spyOn(db.settings, 'findMany');
    const t0 = Date.now();

    expect((await loadGovernanceState({ now: t0 })).globalStop).toBe(false);
    expect(reads).toHaveBeenCalledTimes(1);

    // Another process engages the control after this process read the state.
    await row(EMERGENCY_KEYS.globalStop, { enabled: true });

    // Inside the window the cached answer is served — the bounded staleness the
    // loader documents — and it is still available to synchronous callers.
    expect((await loadGovernanceState({ now: t0 + 4_999 })).globalStop).toBe(false);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(peekGovernanceState(t0 + 4_999)?.globalStop).toBe(false);

    // At the boundary the entry is stale: it is never served, and the next
    // caller sees the stop.
    expect(peekGovernanceState(t0 + 5_000)).toBeNull();
    const fresh = await loadGovernanceState({ now: t0 + 5_000 });
    expect(fresh.globalStop).toBe(true);
    expect(reads).toHaveBeenCalledTimes(2);

    reads.mockRestore();
  });

  it('retries an unreadable state after 1 second instead of caching the failure', async () => {
    const reads = vi.spyOn(db.settings, 'findMany').mockRejectedValue(new Error('settings table unavailable'));
    const t0 = Date.now();

    expect((await loadGovernanceState({ now: t0 })).source).toBe('unavailable');
    expect((await loadGovernanceState({ now: t0 + 999 })).source).toBe('unavailable');
    expect(reads).toHaveBeenCalledTimes(1);

    expect((await loadGovernanceState({ now: t0 + 1_000 })).source).toBe('unavailable');
    expect(reads).toHaveBeenCalledTimes(2);

    // Control: once the table is readable again the next read is a real one.
    reads.mockRestore();
    resetGovernanceStateCache();
    expect((await loadGovernanceState({ refresh: true })).source).toBe('database');
  });

  it('never serves a cache entry that a writer has invalidated', async () => {
    await loadGovernanceState({ refresh: true });
    expect(peekGovernanceState()).not.toBeNull();
    resetGovernanceStateCache();
    expect(peekGovernanceState()).toBeNull();
  });
});
