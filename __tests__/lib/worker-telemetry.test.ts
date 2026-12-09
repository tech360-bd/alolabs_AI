/**
 * Worker telemetry — the guard against an invisible dead worker.
 *
 * Production reported 2,004 "active" agents and 10,008 skills while holding
 * zero agent runs, zero skill runs, zero usage logs. Nothing in any health
 * endpoint could distinguish a healthy idle system from a worker that never
 * started, because liveness was inferred from agent row counts (whose status
 * column defaults to "active") rather than from observed work.
 *
 * These tests pin the replacement contract:
 *   - liveness comes from an observed heartbeat, never from row counts;
 *   - a governance pause is reported as "idle because governance", never as a
 *     worker fault, so operators are not sent hunting a process bug;
 *   - diagnostics never throw.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const getQueueStats = vi.fn();
const getDeadLetterQueue = vi.fn();
const loadGovernanceState = vi.fn();

vi.mock('@/lib/job-queue', () => ({
  getQueueStats: (...args: unknown[]) => getQueueStats(...args),
  getDeadLetterQueue: (...args: unknown[]) => getDeadLetterQueue(...args),
}));

vi.mock('@/lib/governance/emergency-state', () => ({
  loadGovernanceState: (...args: unknown[]) => loadGovernanceState(...args),
}));

import {
  AGENT_QUEUE_NAME,
  WORKER_STALE_AFTER_MS,
  recordWorkerHeartbeat,
  __resetWorkerHeartbeatForTests,
  getWorkerState,
  getQueueHealth,
  getWorkerTelemetry,
} from '@/lib/agent-runtime/worker-telemetry';

const CLEAR_GOVERNANCE = {
  globalStop: false,
  readOnly: false,
  paidDisabled: false,
  externalCommsStopped: false,
  queuesStopped: false,
  apiKeysBlocked: false,
  gpuJobsStopped: false,
  sessionsRevokedAt: null,
  source: 'database',
  capturedAt: 0,
};

const EMPTY_STATS = {
  pending: 0,
  processing: 0,
  completed: 0,
  failed: 0,
  cancelled: 0,
  total: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  __resetWorkerHeartbeatForTests();
  loadGovernanceState.mockResolvedValue(CLEAR_GOVERNANCE);
  getQueueStats.mockResolvedValue(EMPTY_STATS);
  getDeadLetterQueue.mockResolvedValue([]);
});

describe('queue identity', () => {
  it('reports the queue the worker actually drains', () => {
    // Guards a real defect: telemetry pointed at a queue nobody polls would
    // report a permanently empty, permanently healthy backlog.
    expect(AGENT_QUEUE_NAME).toBe('agentos');
  });
});

describe('worker liveness', () => {
  it('reports never-seen before the first heartbeat, and says why', async () => {
    const state = await getWorkerState(1_000_000);

    expect(state.liveness).toBe('never-seen');
    expect(state.lastHeartbeatAt).toBeNull();
    expect(state.ageMs).toBeNull();
    // The note is the whole point: it tells an operator where to look.
    expect(state.notes.join(' ')).toMatch(/worker never registered|crash/i);
  });

  it('reports live immediately after a heartbeat', async () => {
    recordWorkerHeartbeat(1_000_000);
    const state = await getWorkerState(1_000_000 + 1_000);

    expect(state.liveness).toBe('live');
    expect(state.ageMs).toBe(1_000);
  });

  it('goes stale once the heartbeat is older than the window', async () => {
    recordWorkerHeartbeat(1_000_000);
    const state = await getWorkerState(1_000_000 + WORKER_STALE_AFTER_MS + 1);

    expect(state.liveness).toBe('stale');
    expect(state.notes.join(' ')).toMatch(/staleness window|ago/i);
  });

  it('treats the staleness boundary itself as live', async () => {
    recordWorkerHeartbeat(1_000_000);
    const state = await getWorkerState(1_000_000 + WORKER_STALE_AFTER_MS);
    expect(state.liveness).toBe('live');
  });
});

describe('governance pause is not a worker fault', () => {
  it('reports live worker as healthy', async () => {
    recordWorkerHeartbeat(Date.now());
    const t = await getWorkerTelemetry(AGENT_QUEUE_NAME, Date.now());

    expect(t.status).toBe('healthy');
    expect(t.worker.blockedByGovernance).toBe(false);
  });

  it('reports a stale worker with no governance explanation as unhealthy', async () => {
    recordWorkerHeartbeat(1_000);
    const t = await getWorkerTelemetry(AGENT_QUEUE_NAME, 1_000 + WORKER_STALE_AFTER_MS * 2);

    expect(t.status).toBe('unhealthy');
    expect(t.detail).toMatch(/stale/i);
  });

  it('downgrades to degraded (not unhealthy) when governance is blocking', async () => {
    // The distinction matters: unhealthy sends an operator after the process,
    // degraded tells them a stop is engaged and the worker is behaving correctly.
    loadGovernanceState.mockResolvedValue({ ...CLEAR_GOVERNANCE, globalStop: true });
    recordWorkerHeartbeat(1_000);

    const t = await getWorkerTelemetry(AGENT_QUEUE_NAME, 1_000 + WORKER_STALE_AFTER_MS * 2);

    expect(t.status).toBe('degraded');
    expect(t.worker.blockedByGovernance).toBe(true);
    expect(t.worker.notes.join(' ')).toMatch(/global emergency stop/i);
  });

  it('flags unreadable governance as an incident in the notes', async () => {
    loadGovernanceState.mockResolvedValue({ ...CLEAR_GOVERNANCE, source: 'unavailable' });
    recordWorkerHeartbeat(1_000);

    const state = await getWorkerState(1_000 + 1_000);

    expect(state.blockedByGovernance).toBe(true);
    expect(state.notes.join(' ')).toMatch(/could not be read/i);
  });

  it('never throws when the governance probe itself rejects', async () => {
    loadGovernanceState.mockRejectedValue(new Error('settings table gone'));
    recordWorkerHeartbeat(1_000);

    const state = await getWorkerState(1_000 + 1_000);

    expect(state.blockedByGovernance).toBe(true);
    expect(state.governanceSource).toBe('error');
    expect(state.notes.join(' ')).toMatch(/settings table gone/);
  });
});

describe('queue health', () => {
  it('surfaces dead letters as a degraded condition on an otherwise healthy worker', async () => {
    recordWorkerHeartbeat(Date.now());
    getDeadLetterQueue.mockResolvedValue([{ id: 'dl-1' }, { id: 'dl-2' }]);

    const t = await getWorkerTelemetry(AGENT_QUEUE_NAME, Date.now());

    expect(t.queue.deadLetterCount).toBe(2);
    expect(t.status).toBe('degraded');
    expect(t.detail).toMatch(/dead-letter/i);
  });

  it('returns stats instead of throwing when the queue is unreadable', async () => {
    getQueueStats.mockRejectedValue(new Error('db down'));
    getDeadLetterQueue.mockRejectedValue(new Error('db down'));

    const health = await getQueueHealth();

    expect(health.stats).toBeNull();
    expect(health.error).toMatch(/db down/);
  });

  it('degrades rather than throws when queue stats fail', async () => {
    recordWorkerHeartbeat(Date.now());
    getQueueStats.mockRejectedValue(new Error('db down'));
    getDeadLetterQueue.mockRejectedValue(new Error('db down'));

    const t = await getWorkerTelemetry(AGENT_QUEUE_NAME, Date.now());

    expect(t.status).toBe('degraded');
    expect(t.detail).toMatch(/queue stats unavailable/i);
  });
});

describe('heartbeat sharing across module instances', () => {
  it('telemetry and the worker agree on liveness through globalThis', async () => {
    // Regression guard for a real defect found in CI: the worker recorded its
    // heartbeat through its own dynamically-imported copy of this module while
    // /api/health/deep read a different copy, so liveness could read "never-seen"
    // on a live worker. State now lives on globalThis, like __agentosWorkerStarted.
    recordWorkerHeartbeat(5_000);
    const viaTelemetry = await getWorkerState(5_000 + 10);

    const { getLastHeartbeatAt } = await import('@/lib/agent-runtime/worker-heartbeat');
    expect(getLastHeartbeatAt()).toBe(5_000);
    expect(viaTelemetry.liveness).toBe('live');
  });

  it('a fresh module instance still sees the heartbeat', async () => {
    recordWorkerHeartbeat(7_000);
    vi.resetModules();
    const fresh = await import('@/lib/agent-runtime/worker-heartbeat');
    expect(fresh.getLastHeartbeatAt()).toBe(7_000);
  });

  it('reset really clears the shared slot', async () => {
    recordWorkerHeartbeat(9_000);
    __resetWorkerHeartbeatForTests();
    const { getLastHeartbeatAt } = await import('@/lib/agent-runtime/worker-heartbeat');
    expect(getLastHeartbeatAt()).toBeNull();
  });
});
