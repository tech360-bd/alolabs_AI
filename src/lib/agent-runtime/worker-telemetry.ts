/**
 * Worker and queue liveness telemetry.
 *
 * Why this module exists: the in-process agent worker can no-op indefinitely
 * without any outward sign. `src/instrumentation.node.ts` returns early — with
 * no log line — whenever the governance read yields `source: 'unavailable'`,
 * a global stop, or stopped queues. Before this module, no health endpoint
 * exposed worker liveness or queue depth, so a dead worker and a healthy idle
 * system produced byte-identical health output. Production ran with 2,004
 * seeded agents and zero executions and nothing surfaced the discrepancy.
 *
 * Two rules hold here:
 *
 *  1. Liveness is asserted from an observed worker heartbeat, never inferred
 *     from agent rows. `Agent.status` defaults to "active" in the schema, so a
 *     row count is not evidence that anything is running.
 *  2. This module never throws. Diagnostics that can fail a health check are
 *     worse than no diagnostics: they convert "worker is dead" into "health
 *     endpoint is down".
 */

import {
  getQueueStats,
  getDeadLetterQueue,
  type QueueStats,
} from '@/lib/job-queue';
import { loadGovernanceState } from '@/lib/governance/emergency-state';

/**
 * Queue the in-process worker drains. Must equal RUN_QUEUE in
 * `src/lib/runs/index.ts` — telemetry that reports the depth of a queue
 * nobody polls would be actively misleading.
 */
export const AGENT_QUEUE_NAME = 'agentos';

/**
 * A worker is considered live if it has been seen inside this window. The
 * poller runs every few seconds; five minutes tolerates a long pipeline batch
 * while still failing fast on a genuinely dead worker.
 */
export const WORKER_STALE_AFTER_MS = 5 * 60_000;

export type WorkerLiveness = 'live' | 'stale' | 'never-seen';

export interface WorkerState {
  liveness: WorkerLiveness;
  /** Epoch ms of the last observed worker activity, or null if never seen. */
  lastHeartbeatAt: number | null;
  ageMs: number | null;
  /** True when the governance gate is blocking dispatch (not a worker fault). */
  blockedByGovernance: boolean;
  governanceSource: string;
  notes: string[];
}

export interface QueueHealth {
  name: string;
  stats: QueueStats | null;
  deadLetterCount: number;
  error?: string;
}

export interface WorkerTelemetry {
  status: 'healthy' | 'degraded' | 'unhealthy';
  worker: WorkerState;
  queue: QueueHealth;
  detail: string;
}

/**
 * Last observed worker heartbeat.
 *
 * Deliberately process-local: it describes *this* process, which is what an
 * operator needs to know. A shared Redis key would answer "did any replica
 * ever run?" and would hide a dead replica behind a live neighbour. The deploy
 * topology is `instances: 1` fork mode, so per-process is also the complete
 * answer today.
 *
 * `instrumentation.node.ts` calls `recordWorkerHeartbeat()` from its poll loop;
 * nothing else should call it.
 */
const workerHeartbeat = {
  lastAt: null as number | null,
};

/**
 * Record that the worker completed a poll iteration.
 *
 * Called from the worker poll loop only. Intentionally cheap and synchronous —
 * this must never be able to slow down or fail dispatch.
 */
export function recordWorkerHeartbeat(now: number = Date.now()): void {
  workerHeartbeat.lastAt = now;
}

/** Test-only reset seam. */
export function __resetWorkerHeartbeatForTests(): void {
  workerHeartbeat.lastAt = null;
}

function classify(liveness: Omit<WorkerState, 'notes'>, notes: string[]): WorkerState {
  return { ...liveness, notes };
}

/**
 * Resolve worker liveness from the heartbeat plus the governance gate.
 *
 * Governance is read here rather than assumed: when the gate is blocking, a
 * silent worker is *expected*, and reporting "unhealthy worker" would send an
 * operator hunting a process bug that does not exist.
 */
export async function getWorkerState(now: number = Date.now()): Promise<WorkerState> {
  const notes: string[] = [];

  let blockedByGovernance = false;
  let governanceSource = 'unknown';
  try {
    const governance = await loadGovernanceState();
    governanceSource = governance.source;
    blockedByGovernance =
      governance.source === 'unavailable'
      || governance.globalStop
      || governance.queuesStopped;

    if (governance.source === 'unavailable') {
      notes.push(
        'Governance state could not be read; the worker deliberately refuses to '
        + 'dispatch while state is unknown. Check the settings table and logs '
        + 'before assuming the worker process is at fault.',
      );
    } else if (governance.globalStop) {
      notes.push('Global emergency stop is engaged: no dispatch will occur.');
    } else if (governance.queuesStopped) {
      notes.push('Queues are stopped by governance: no dispatch will occur.');
    }
  } catch (error) {
    // loadGovernanceState already fails closed, but never let a diagnostic
    // throw. Treat an unexpected error as blocking, matching worker behaviour.
    blockedByGovernance = true;
    governanceSource = 'error';
    notes.push(
      `Governance probe failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const lastAt = workerHeartbeat.lastAt;
  const ageMs = lastAt === null ? null : Math.max(0, now - lastAt);

  if (lastAt === null) {
    notes.push(
      'No worker heartbeat has been observed in this process since it started. '
      + 'Either the worker never registered (check the AgentOS worker log line at '
      + 'boot) or it crashed before its first poll.',
    );
    return classify(
      {
        liveness: 'never-seen',
        lastHeartbeatAt: null,
        ageMs: null,
        blockedByGovernance,
        governanceSource,
      },
      notes,
    );
  }

  const liveness: WorkerLiveness = ageMs !== null && ageMs <= WORKER_STALE_AFTER_MS
    ? 'live'
    : 'stale';

  if (liveness === 'stale') {
    notes.push(
      `Last worker heartbeat was ${Math.round((ageMs ?? 0) / 1000)}s ago, beyond the `
      + `${Math.round(WORKER_STALE_AFTER_MS / 1000)}s staleness window.`,
    );
  }

  return classify(
    { liveness, lastHeartbeatAt: lastAt, ageMs, blockedByGovernance, governanceSource },
    notes,
  );
}

/** Queue depth, oldest outstanding item, and dead-letter count. Never throws. */
export async function getQueueHealth(queueName: string = AGENT_QUEUE_NAME): Promise<QueueHealth> {
  try {
    const [stats, deadLetters] = await Promise.all([
      getQueueStats(queueName),
      getDeadLetterQueue(queueName),
    ]);
    return {
      name: queueName,
      stats,
      deadLetterCount: deadLetters.length,
    };
  } catch (error) {
    return {
      name: queueName,
      stats: null,
      deadLetterCount: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Full telemetry bundle for /api/health/deep.
 *
 * Status is derived from worker liveness, not from queue emptiness:
 *  - `unhealthy` — worker never seen, or stale with no governance explanation.
 *  - `degraded`  — worker not live but governance explains the pause, or the
 *                  queue could not be read, or dead letters are waiting.
 *  - `healthy`   — worker live and queue readable.
 */
export async function getWorkerTelemetry(
  queueName: string = AGENT_QUEUE_NAME,
  now: number = Date.now(),
): Promise<WorkerTelemetry> {
  const [worker, queue] = await Promise.all([
    getWorkerState(now),
    getQueueHealth(queueName),
  ]);

  let status: WorkerTelemetry['status'];
  const reasons: string[] = [];

  if (worker.liveness === 'live') {
    status = queue.error ? 'degraded' : 'healthy';
    reasons.push('worker heartbeat is current');
  } else if (worker.blockedByGovernance) {
    // Not a worker fault: governance is intentionally holding dispatch.
    status = 'degraded';
    reasons.push('worker idle because governance is blocking dispatch');
  } else {
    status = 'unhealthy';
    reasons.push(
      worker.liveness === 'never-seen'
        ? 'worker never started in this process'
        : 'worker heartbeat is stale',
    );
  }

  if (queue.error) {
    reasons.push(`queue stats unavailable: ${queue.error}`);
  } else if (queue.deadLetterCount > 0) {
    if (status === 'healthy') status = 'degraded';
    reasons.push(`${queue.deadLetterCount} dead-lettered job(s) awaiting review`);
  }

  return {
    status,
    worker,
    queue,
    detail: reasons.join('; '),
  };
}
