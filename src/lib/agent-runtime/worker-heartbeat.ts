/**
 * Worker heartbeat — the smallest possible liveness primitive.
 *
 * Deliberately has no imports and no module-level mutable state of its own:
 * the worker records its heartbeat on `globalThis`, the same way
 * `src/instrumentation.node.ts` already guards double-startup with
 * `globalThis.__agentosWorkerStarted`.
 *
 * Why globalThis and not a module variable: instrumentation writes the
 * heartbeat, health/telemetry read it. Two modules holding their own copy
 * would silently disagree after a module re-instantiation (dev hot reload,
 * test `vi.resetModules()`), and an imported singleton in the worker's boot
 * path costs a dynamic-import turn that measurably changes boot timing — a
 * pre-existing worker-loop test asserts on exactly that.
 *
 * The richer view — queue depth, dead letters, the governance reason for a
 * pause — lives in `worker-telemetry.ts`, which reads this and is read only by
 * `/api/health/deep`.
 *
 * State is process-local by design: it answers "did *this* process's poll loop
 * run?", which is what an operator needs. A shared key would let one live
 * replica mask a dead neighbour.
 */

/** Same shape used by `__agentosWorkerStarted` in instrumentation.node.ts. */
interface HeartbeatGlobal {
  __agentosWorkerHeartbeatAt?: number | null;
}

function bag(): HeartbeatGlobal {
  return globalThis as unknown as HeartbeatGlobal;
}

/**
 * Record that the worker completed a poll iteration.
 *
 * Called from the worker poll loop's `finally`, so a poll that *failed* still
 * proves the loop is alive — the difference between "worker is stuck" and
 * "worker is working and the queue is empty" is the whole point.
 *
 * Never throws; must not be able to slow down or fail dispatch.
 */
export function recordWorkerHeartbeat(now: number = Date.now()): void {
  bag().__agentosWorkerHeartbeatAt = now;
}

/** Epoch ms of the last observed heartbeat, or null if never seen. */
export function getLastHeartbeatAt(): number | null {
  const value = bag().__agentosWorkerHeartbeatAt;
  return typeof value === 'number' ? value : null;
}

/** Test-only reset seam. */
export function __resetWorkerHeartbeatForTests(): void {
  delete bag().__agentosWorkerHeartbeatAt;
}
