import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { GovernanceState } from '@/lib/governance/types';

/**
 * The AgentOS worker bootstrapped by `src/instrumentation.node.ts` is the
 * unattended half of the platform: every few seconds it polls the durable
 * queues for agent runs, workflow runs and voice campaign ticks, and every
 * 30 s it reclaims expired leases, expires stale approvals and re-syncs AI
 * providers. During an incident it must do none of that.
 *
 * These tests drive the real `registerNodeWorker()` bootstrap and the real
 * poll timer. Only the worker's lazy imports are replaced: the queue, the
 * dispatchers and the emergency-state loader are test doubles, so the
 * assertions are about the worker's own gate, not about anything downstream.
 */

const processQueue = vi.hoisted(() => vi.fn());
const reclaimExpiredLeases = vi.hoisted(() => vi.fn());
const expireStaleApprovals = vi.hoisted(() => vi.fn());
const ensureRouterSynced = vi.hoisted(() => vi.fn());
const loadGovernanceState = vi.hoisted(() => vi.fn());
const jobQueueUpsert = vi.hoisted(() => vi.fn());

vi.mock('@/lib/db', () => ({
  db: { jobQueue: { upsert: jobQueueUpsert } },
  describeDatasource: () => ({ provider: 'sqlite' }),
}));
vi.mock('@/lib/job-queue', () => ({ processQueue, reclaimExpiredLeases }));
vi.mock('@/lib/runs', () => ({
  RUN_QUEUE: 'agentos',
  executeRun: vi.fn(),
  expireStaleApprovals,
}));
vi.mock('@/lib/workflow-engine', () => ({ executeWorkflowRun: vi.fn() }));
vi.mock('@/lib/workers/agentos-dispatcher', () => ({ dispatchAgentOSJob: vi.fn() }));
vi.mock('@/lib/ai-router', () => ({ ensureRouterSynced }));
vi.mock('@/lib/voice/queue-worker', () => ({ dispatchVoiceJob: vi.fn() }));
vi.mock('@/lib/integrations/workflows/lead-followup', () => ({ executeLeadFollowupRun: vi.fn() }));
vi.mock('@/lib/governance/emergency-state', () => ({ loadGovernanceState }));
vi.mock('@/lib/agent-runtime/scheduler', () => ({
  getAgentScheduler: () => ({ setEngine: vi.fn() }),
}));
vi.mock('@/lib/agent-runtime', () => ({ getExecutionEngine: () => ({ id: 'engine' }) }));
vi.mock('@/lib/self-healing', () => ({ getSelfHealingEngine: () => ({ start: vi.fn() }) }));
vi.mock('@/lib/production-database', () => ({ assertProductionDatasource: vi.fn() }));

/** Mirrors the constants in `src/instrumentation.node.ts`. */
const POLL_INTERVAL_MS = 3000;
const LEASE_RECLAIM_INTERVAL_MS = 30_000;

function state(overrides: Partial<GovernanceState> = {}): GovernanceState {
  return {
    globalStop: false,
    readOnly: false,
    paidDisabled: false,
    externalCommsStopped: false,
    queuesStopped: false,
    apiKeysBlocked: false,
    sessionsRevokedAt: null,
    gpuJobsStopped: false,
    source: 'database',
    capturedAt: Date.now(),
    ...overrides,
  };
}

const originalRuntime = process.env.NEXT_RUNTIME;
const originalRedisUrl = process.env.REDIS_URL;

/** Boot a fresh worker and let its lazy imports and first immediate poll settle. */
async function bootWorker(): Promise<void> {
  vi.resetModules();
  (globalThis as { __agentosWorkerStarted?: boolean }).__agentosWorkerStarted = false;
  const { registerNodeWorker } = await import('@/instrumentation.node');
  await registerNodeWorker();
  // `startWorker()` finishes its setup asynchronously and only then installs
  // the poll interval, so wait for the timer instead of guessing how many
  // microtask turns the lazy imports need.
  for (let i = 0; i < 50 && vi.getTimerCount() === 0; i++) {
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  await vi.advanceTimersByTimeAsync(0);
}

function processedQueues(): string[] {
  return processQueue.mock.calls.map((call) => call[0] as string);
}

describe('AgentOS worker poll loop under emergency controls', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    processQueue.mockResolvedValue([]);
    reclaimExpiredLeases.mockResolvedValue({ requeued: 0, deadLettered: 0 });
    expireStaleApprovals.mockResolvedValue(0);
    ensureRouterSynced.mockResolvedValue({ getProviderSummaries: () => [] });
    jobQueueUpsert.mockResolvedValue({});
    process.env.NEXT_RUNTIME = 'nodejs';
    delete process.env.REDIS_URL;
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as { __agentosWorkerStarted?: boolean }).__agentosWorkerStarted;
    if (originalRuntime === undefined) delete process.env.NEXT_RUNTIME;
    else process.env.NEXT_RUNTIME = originalRuntime;
    if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = originalRedisUrl;
  });

  it('processes both queues when no control is engaged', async () => {
    loadGovernanceState.mockResolvedValue(state());
    await bootWorker();
    expect(processedQueues().sort()).toEqual(['agentos', 'voice']);
  });

  it.each([
    ['a global stop', state({ globalStop: true })],
    ['a queue stop', state({ queuesStopped: true })],
    ['an unreadable emergency state', state({ source: 'unavailable', detail: 'settings table unavailable' })],
  ])('processes no queue at all during %s', async (_label, emergency) => {
    loadGovernanceState.mockResolvedValue(emergency);
    await bootWorker();

    // Several polls, past the 30 s lease-reclaim boundary: a paused worker
    // must not dispatch, must not reclaim leases and must not touch providers.
    for (let elapsed = 0; elapsed <= LEASE_RECLAIM_INTERVAL_MS + POLL_INTERVAL_MS; elapsed += POLL_INTERVAL_MS) {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    }

    expect(processQueue).not.toHaveBeenCalled();
    // Boot recovery runs once, before the worker starts polling.
    expect(reclaimExpiredLeases).toHaveBeenCalledTimes(1);
    expect(expireStaleApprovals).not.toHaveBeenCalled();
    expect(ensureRouterSynced).toHaveBeenCalledTimes(1); // the boot-time sync only
    expect(jobQueueUpsert).toHaveBeenCalledTimes(1); // the `agentos` queue row only
  });

  it('resumes both queues on the next poll once the stop is lifted', async () => {
    loadGovernanceState.mockResolvedValue(state({ globalStop: true }));
    await bootWorker();
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(processQueue).not.toHaveBeenCalled();

    loadGovernanceState.mockResolvedValue(state());
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(processedQueues().sort()).toEqual(['agentos', 'voice']);
  });
});
