/**
 * ALO Labs AgentOS — Server instrumentation (worker bootstrap)
 *
 * Next.js calls `register()` once when the server process starts. We use it
 * to run the durable AgentOS job worker inside the standalone server:
 *
 *  - polls the Prisma-backed `agentos` queue and dispatches jobs
 *    (agentos.run → Master Orchestrator pipeline,
 *     agentos.workflow → Workflow Engine,
 *     agentos.command → command run)
 *  - reclaims expired worker leases on boot and every 30s, so a server
 *    restart never destroys a running workflow (jobs are re-queued, not lost)
 *
 * The queue itself is durable (JobQueue/QueueItem tables); this worker is
 * just the executor. Multiple replicas each poll — queue items are claimed
 * by status transition, and `processQueue` is concurrency-limited.
 *
 * IMPORTANT: this file is bundled for BOTH the nodejs and edge runtimes.
 * All Node-only imports (Prisma, the run pipeline) are therefore loaded
 * lazily inside the worker, never at module top level.
 */

const POLL_INTERVAL_MS = 3000;
const LEASE_RECLAIM_INTERVAL_MS = 30_000;
const WORKER_ID = `agentos-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

let started = false;
let timer: ReturnType<typeof setInterval> | null = null;

/**
 * Last governance-pause reason we logged, so the worker reports a *change* in
 * dispatch posture instead of repeating itself every poll.
 *
 * Two things made production undiagnosable: this short-circuit logged nothing
 * at all, and health endpoints exposed neither worker liveness nor the reason
 * for the pause. Logging on transition keeps operators informed while leaving
 * the 3-second poll loop silent.
 */
let lastGovernancePauseReason: string | null = null;

function logGovernancePause(
  source: string,
  globalStop: boolean,
  queuesStopped: boolean,
): void {
  const reason = source === 'unavailable'
    ? 'governance state unreadable'
    : globalStop
      ? 'global emergency stop engaged'
      : 'queues stopped by governance';
  if (reason === lastGovernancePauseReason) return;
  lastGovernancePauseReason = reason;
  // Unreadable governance is an incident, not routine: the worker refuses to
  // dispatch because it cannot prove the system is not under a stop.
  const log = source === 'unavailable' ? console.error : console.warn;
  log(
    `[AgentOS worker] dispatch paused: ${reason}. `
    + 'No jobs will be claimed until this clears. See /api/health/deep for worker state.',
  );
}

function clearGovernancePause(): void {
  if (lastGovernancePauseReason === null) return;
  lastGovernancePauseReason = null;
  console.log('[AgentOS worker] dispatch resumed: governance no longer blocking.');
}

type DbClient = typeof import('@/lib/db')['db'];

async function recoverStaleJobs(
  db: DbClient,
  reclaimExpiredLeases: typeof import('@/lib/job-queue')['reclaimExpiredLeases'],
): Promise<void> {
  try {
    // Make sure the durable queue row exists (idempotent).
    await db.jobQueue.upsert({
      where: { name: 'agentos' },
      update: { isActive: true },
      create: { id: 'agentos-queue', name: 'agentos', isActive: true, maxRetries: 3 },
    });
  } catch { /* queue bootstrap is best-effort */ }

  try {
    // Jobs whose worker lease expired (crashed/restarted worker) go back to
    // the queue, or to the dead-letter state when attempts are exhausted.
    const result = await reclaimExpiredLeases();
    if (result.requeued > 0 || result.deadLettered > 0) {
      console.log(`[AgentOS worker] reclaimed expired leases: requeued=${result.requeued} deadLettered=${result.deadLettered}`);
    }
  } catch (error) {
    console.error('[AgentOS worker] stale job recovery failed:', error);
  }
}

function startWorker(): void {
  if (started) return;
  started = true;

  console.log('[AgentOS worker] starting durable queue worker');

  // Lazy Node-only imports — this module is also bundled for the edge
  // runtime, where Prisma/node:crypto must never be loaded.
  void (async () => {
    const [{ db }, { processQueue, reclaimExpiredLeases }, { RUN_QUEUE, executeRun, expireStaleApprovals }, { executeWorkflowRun }, { dispatchAgentOSJob }, { ensureRouterSynced }, { dispatchVoiceJob }, { executeLeadFollowupRun }, { loadGovernanceState }] = await Promise.all([
      import('@/lib/db'),
      import('@/lib/job-queue'),
      import('@/lib/runs'),
      import('@/lib/workflow-engine'),
      import('@/lib/workers/agentos-dispatcher'),
      import('@/lib/ai-router'),
      import('@/lib/voice/queue-worker'),
      import('@/lib/integrations/workflows/lead-followup'),
      import('@/lib/governance/emergency-state'),
    ]);

    await recoverStaleJobs(db, reclaimExpiredLeases);
    // Load env + database-configured AI providers before the first job.
    const router = await ensureRouterSynced({ force: true }).catch(() => null);
    if (router) {
      const summaries = router.getProviderSummaries();
      console.log(`[AgentOS worker] AI providers registered: ${summaries.map((p) => p.provider).join(', ') || '(none — configuration required)'}`);
    }

    // Wire the in-process Agent Scheduler to the SAME AgentExecutionEngine the
    // orchestrator and run pipeline use (one runtime, no duplicate executor),
    // and start the self-healing monitor that re-drives unhealthy agents
    // through the same runtime state/lifecycle managers. Both are lazy and
    // best-effort: a wiring failure must never block the queue worker.
    try {
      const [{ getAgentScheduler }, { getExecutionEngine }, { getSelfHealingEngine }] = await Promise.all([
        import('@/lib/agent-runtime/scheduler'),
        import('@/lib/agent-runtime'),
        import('@/lib/self-healing'),
      ]);
      getAgentScheduler().setEngine(getExecutionEngine());
      getSelfHealingEngine().start();
      console.log('[AgentOS worker] agent scheduler wired to runtime engine; self-healing monitor started');
    } catch (error) {
      console.error('[AgentOS worker] runtime wiring failed (queue worker continues):', error);
    }
    let lastReclaim = Date.now();

    let polling = false;
    const pollOnce = async (): Promise<void> => {
      if (polling) return; // do not overlap long-running batches
      polling = true;
      try {
        // Emergency controls: while a global stop or queue stop is engaged the
        // worker does nothing at all — no dispatch, no lease reclaim, no
        // provider sync. `processQueue` is gated as well; this keeps the
        // maintenance work from running during an incident.
        const emergency = await loadGovernanceState();
        if (emergency.source === 'unavailable' || emergency.globalStop || emergency.queuesStopped) {
          // This used to return silently. A worker that no-ops forever with no
          // log is indistinguishable from a healthy idle system — production ran
          // with 2,004 seeded agents and zero executions behind exactly that
          // blind spot. Log on transition only, never once per 3s poll.
          logGovernancePause(emergency.source, emergency.globalStop, emergency.queuesStopped);
          return;
        }
        clearGovernancePause();

        if (Date.now() - lastReclaim > LEASE_RECLAIM_INTERVAL_MS) {
          lastReclaim = Date.now();
          await reclaimExpiredLeases(RUN_QUEUE).catch(() => undefined);
          // Reviews nobody decided in time fail their runs instead of hanging forever.
          await expireStaleApprovals().then((n) => {
            if (n > 0) console.log(`[AgentOS worker] expired ${n} stale approval(s)`);
          }).catch(() => undefined);
          // Pick up provider configs changed through the API by another process.
          await ensureRouterSynced().catch(() => undefined);
        }
        await processQueue(
          RUN_QUEUE,
          (job) => dispatchAgentOSJob(job, { db, executeRun, executeWorkflowRun, executeLeadFollowup: executeLeadFollowupRun }),
          { workerId: WORKER_ID },
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes('not found')) {
          console.error('[AgentOS worker] queue processing error:', error);
        }
      } finally {
        polling = false;
        // Observed liveness: proof this process's poll loop actually ran.
        // Written to globalThis — the same pattern as __agentosWorkerStarted —
        // so the worker boot path gains no import turn, and instrumentation and
        // the health reader cannot end up with two conflicting module copies.
        // Read by /api/health/deep via worker-heartbeat.ts; never gates dispatch.
        (globalThis as unknown as { __agentosWorkerHeartbeatAt?: number })
          .__agentosWorkerHeartbeatAt = Date.now();
      }
    };

    // Voice campaign dialer: the durable `voice` queue carries
    // `voice.campaign.tick` jobs (campaign dialing is compliance-gated in
    // src/lib/voice/dialer.ts). Same claim/lease machinery, same worker.
    const pollVoiceQueue = async (): Promise<void> => {
      try {
        // Same emergency gate as the AgentOS queue: no dialling during a stop.
        const emergency = await loadGovernanceState();
        if (emergency.source === 'unavailable' || emergency.globalStop || emergency.queuesStopped) {
          // This used to return silently. A worker that no-ops forever with no
          // log is indistinguishable from a healthy idle system — production ran
          // with 2,004 seeded agents and zero executions behind exactly that
          // blind spot. Log on transition only, never once per 3s poll.
          logGovernancePause(emergency.source, emergency.globalStop, emergency.queuesStopped);
          return;
        }
        clearGovernancePause();

        await db.jobQueue.upsert({
          where: { name: 'voice' },
          update: { isActive: true },
          create: { id: 'voice-queue', name: 'voice', isActive: true, maxRetries: 3 },
        });
        await processQueue('voice', (job) => dispatchVoiceJob(job), { workerId: `${WORKER_ID}-voice` });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes('not found')) {
          console.error('[voice worker] campaign tick error:', error);
        }
      }
    };

    void pollOnce();
    void pollVoiceQueue();
    timer = setInterval(() => {
      void pollOnce();
      void pollVoiceQueue();
    }, POLL_INTERVAL_MS);
    // Do not keep the process alive solely for the poller.
    if (typeof timer.unref === 'function') timer.unref();
  })().catch((error) => {
    console.error('[AgentOS worker] failed to start:', error);
  });
}

export async function registerNodeWorker(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  // In Next.js dev, register() runs per server start — guard with globalThis.
  const globalForWorker = globalThis as unknown as { __agentosWorkerStarted?: boolean };
  if (globalForWorker.__agentosWorkerStarted) return;
  globalForWorker.__agentosWorkerStarted = true;

  // Fail startup, before the worker polls anything, when this process is
  // production and its datasource is not MySQL/MariaDB. Next.js does not call
  // register() during `next build`, so the CI build (which uses a throw-away
  // SQLite URL) is unaffected. The import is dynamic because this file is
  // bundled for the edge runtime as well.
  const { assertProductionDatasource } = await import('@/lib/production-database');
  const { describeDatasource } = await import('@/lib/db');
  const datasource = describeDatasource();
  console.log(
    `[AgentOS] datasource provider=${datasource.provider}`,
  );
  // Throws in production unless the datasource is MySQL/MariaDB, so a
  // misconfigured server refuses to boot instead of quietly writing to SQLite.
  assertProductionDatasource();

  if (process.env.REDIS_URL) {
    void import('./lib/redis').then(({ connectRedis }) => connectRedis()).catch(() => console.error('[AgentOS] Redis not connected'));
  }
  startWorker();
}
