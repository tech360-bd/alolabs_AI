/**
 * ALO LABS AgentOS — RUN SERVICE (Master Orchestrator pipeline)
 *
 * This is the "ONE COMMAND" execution path:
 *
 *   USER COMMAND
 *     → createRun (durable AgentOSRun record + queue job)
 *     → PLAN        (LLM planner, heuristic fallback)
 *     → DECOMPOSE   (plan steps → Task + TaskStep records)
 *     → ROUTE       (orchestrator selects the best agent per step)
 *     → EXECUTE     (Agent Execution Engine → Model Router → provider)
 *     → QC GATE     (QualityAssessment; fail → repair → retry)
 *     → ESCALATE    (retries exhausted → human Approval)
 *     → ASSEMBLE    (run report Artifact, versioned, checksummed)
 *     → MEMORY      (episodic write-back)
 *     → EVENTS      (RunEvent rows + event bus, for real-time UI)
 *
 * Runs are durable AND resumable: they live in the DB and are executed by
 * the queue worker. After every step the run persists a checkpoint
 * (AgentOSRun.checkpoint) so a worker crash/restart re-queues the job and
 * execution continues from the last completed step instead of repeating
 * work. A run paused for human review (waiting_approval) is resumed through
 * resolveRunApproval(), which re-enqueues it once the reviewer decides.
 */

import { randomUUID } from 'node:crypto';
import { db } from '@/lib/db';
import { isUsableTenantId } from '@/lib/tenancy/policy';
import { agentCompanyScope } from '@/lib/agent-access';
import { getEventBus } from '@/lib/event-bus';
import { getOrchestrator } from '@/lib/orchestrator';
import { getExecutionEngine } from '@/lib/agent-runtime';
import { getResourceAdmission, ResourceAdmissionError } from '@/lib/agent-runtime/resource-admission';
import { getMemoryStore } from '@/lib/memory';
import { enqueue } from '@/lib/job-queue';
import { planObjective, type PlanResult, type PlanStep } from './planner';
import {
  runQualityGate,
  repairOutput,
  requestHumanReview,
  isConfigurationError,
  configurationRequiredMessage,
  MAX_REPAIR_ATTEMPTS,
} from '@/lib/qc';
import { buildRunReportArtifact, type ArtifactRecord } from '@/lib/artifacts';
import { recordOutputVersion, attachQcResult } from '@/lib/qc/output-versions';

export const RUN_QUEUE = 'agentos';
export const RUN_JOB_TYPE = 'agentos.run';

export type RunStatus =
  | 'queued' | 'planning' | 'running' | 'waiting_approval' | 'validating' | 'completed' | 'failed' | 'cancelled'
  | 'blocked' | 'timed_out';

const TERMINAL_STATUSES: RunStatus[] = ['completed', 'failed', 'cancelled', 'blocked', 'timed_out'];

// ─── Events ──────────────────────────────────────────────────────────────────

export type RunEventType =
  | 'run.queued' | 'run.started' | 'plan.created' | 'task.queued' | 'task.started'
  | 'task.completed' | 'task.failed' | 'task.skipped' | 'agent.selected' | 'model.selected'
  | 'tool.started' | 'tool.completed' | 'qc.passed' | 'qc.failed' | 'repair.started'
  | 'approval.requested' | 'approval.approved' | 'approval.rejected' | 'approval.expired'
  | 'artifact.created' | 'run.completed' | 'run.failed' | 'run.cancelled' | 'run.resumed' | 'run.paused'
  | 'run.capacity_deferred' | 'task.capacity_deferred';

export interface RunEventRecord {
  id: string;
  runId: string;
  type: string;
  source: string;
  agentId: string | null;
  taskId: string | null;
  data: string;
  createdAt: Date;
}

/** Persist a run event AND publish it on the event bus (for SSE/UI). */
export async function recordRunEvent(params: {
  runId: string;
  type: RunEventType | string;
  source?: string;
  agentId?: string;
  taskId?: string;
  data?: Record<string, unknown>;
}): Promise<RunEventRecord> {
  const event = await db.runEvent.create({
    data: {
      id: randomUUID(),
      runId: params.runId,
      type: params.type,
      source: params.source ?? 'orchestrator',
      data: JSON.stringify(params.data ?? {}),
      ...(params.agentId ? { agentId: params.agentId } : {}),
      ...(params.taskId ? { taskId: params.taskId } : {}),
    },
  });

  // Fan out to the in-process bus for real-time subscribers (best-effort).
  try {
    const run = await db.agentOSRun.findUnique({ where: { id: params.runId }, select: { companyId: true, userId: true } });
    getEventBus().publish({
      id: randomUUID(),
      type: `agentos.${params.type}`,
      source: params.source ?? 'orchestrator',
      // A run row with no company is a data defect, not a default tenant. The
      // event is still published (subscribers filter on tenant anyway) but it
      // carries no company rather than borrowing someone else's.
      ...(isUsableTenantId(run?.companyId) ? { companyId: run!.companyId } : {}),
      ...(run?.userId ? { userId: run.userId } : {}),
      data: { ...(params.data ?? {}), runId: params.runId },
      priority: params.type === 'run.failed' || params.type === 'qc.failed' ? 'high' : 'normal',
      timestamp: new Date(),
      correlationId: params.runId,
    }).catch(() => {});
  } catch { /* event fan-out must never break the pipeline */ }

  return event as RunEventRecord;
}

// ─── Run CRUD ────────────────────────────────────────────────────────────────

export interface CreateRunInput {
  objective: string;
  userId?: string;
  /**
   * The canonical tenant. REQUIRED as of the T-2 fix.
   *
   * This was optional, and a run created without it was later executed under
   * the literal string `'default-company'` — a pseudo-tenant that made every
   * unowned run look like every other unowned run's owner. A run with no tenant
   * cannot be authorised against, so it must not exist.
   */
  companyId: string;
  projectId?: string;
  commandId?: string;
  /**
   * Parent run for multi-agent fan-out. A child run is an ordinary run in every
   * other respect: it has its own id, events, queue item and cancellation. The
   * link exists so "cancel the parent" is a query, not a guess.
   */
  parentRunId?: string;
  workflowId?: string;
  priority?: string;
  /** Skip queueing (execute inline) — used by tests and sync callers. */
  executeInline?: boolean;
}

export async function createRun(input: CreateRunInput): Promise<{ runId: string; status: RunStatus }> {
  // Fail closed before touching the database. `isUsableTenantId` rejects '',
  // 'default-company', 'anonymous' and other placeholders as well as undefined,
  // so neither a missing nor a sentinel tenant can create a run.
  if (!isUsableTenantId(input.companyId)) {
    throw new Error(
      'createRun requires an authenticated company: a run cannot exist without a tenant ' +
        `(received ${JSON.stringify(input.companyId ?? null)}).`,
    );
  }

  const run = await db.agentOSRun.create({
    data: {
      id: randomUUID(),
      objective: input.objective,
      status: 'queued',
      plan: '[]',
      ...(input.commandId ? { commandId: input.commandId } : {}),
      ...(input.parentRunId ? { parentRunId: input.parentRunId } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.workflowId ? { workflowId: input.workflowId } : {}),
      companyId: input.companyId,
      ...(input.userId ? { userId: input.userId } : {}),
      ...(input.priority ? { priority: input.priority } : {}),
    },
  });

  await recordRunEvent({
    runId: run.id,
    type: 'run.queued',
    source: 'orchestrator',
    data: { objective: input.objective.slice(0, 500) },
  });

  if (input.executeInline) {
    // Fire-and-forget inline execution (still fully durable via run record).
    void executeRun(run.id).catch(() => { /* run record holds the failure */ });
    return { runId: run.id, status: 'queued' };
  }

  try {
    // The tenant travels with the job. The dispatcher re-verifies it against the
    // run row, so this is a claim to be checked, not a value to be trusted.
    await enqueue(RUN_QUEUE, RUN_JOB_TYPE, { runId: run.id, companyId: run.companyId }, { priority: 10, maxRetries: 2, idempotencyKey: `run:${run.id}`, jobId: run.id });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await db.agentOSRun.update({ where: { id: run.id }, data: { status: 'failed', error: `Queue unavailable: ${message}`, completedAt: new Date() } });
    await recordRunEvent({ runId: run.id, type: 'run.failed', source: 'queue', data: { error: 'Unable to enqueue durable run' } });
    throw error;
  }
  return { runId: run.id, status: 'queued' };
}

export async function getRun(runId: string) {
  return db.agentOSRun.findUnique({ where: { id: runId } });
}

export async function listRuns(filter: {
  companyId?: string;
  userId?: string;
  projectId?: string;
  parentRunId?: string;
  status?: string;
  limit?: number;
  offset?: number;
} = {}) {
  const where: Record<string, unknown> = {};
  if (filter.companyId) where.companyId = filter.companyId;
  if (filter.userId) where.userId = filter.userId;
  if (filter.projectId) where.projectId = filter.projectId;
  if (filter.parentRunId) where.parentRunId = filter.parentRunId;
  if (filter.status) where.status = filter.status;

  const [runs, total] = await Promise.all([
    db.agentOSRun.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: Math.min(filter.limit ?? 50, 200),
      skip: filter.offset ?? 0,
    }),
    db.agentOSRun.count({ where }),
  ]);
  return { runs, total };
}

export async function getRunEvents(runId: string, limit = 200): Promise<RunEventRecord[]> {
  const events = await db.runEvent.findMany({
    where: { runId },
    orderBy: { createdAt: 'asc' },
    take: Math.min(limit, 1000),
  });
  return events as RunEventRecord[];
}

export async function retryRun(runId: string, callerCompanyId?: string): Promise<{ runId: string; status: RunStatus } | null> {
  const run = await db.agentOSRun.findUnique({ where: { id: runId } });
  if (!run) return null;
  if (!isUsableTenantId(run.companyId)) {
    throw new Error(`Refusing to retry run ${runId}: run has no resolvable tenant.`);
  }
  if (callerCompanyId !== undefined && run.companyId !== callerCompanyId) {
    throw new Error(`Refusing to retry run ${runId}: tenant mismatch.`);
  }
  if (!['failed', 'cancelled', 'timed_out', 'blocked'].includes(run.status)) {
    return null;
  }

  // Filter checkpoint to retain only completed steps so failed/skipped steps re-execute cleanly
  const prevCheckpoint = parseCheckpoint(run.checkpoint);
  const filteredSteps: RunCheckpoint['steps'] = {};
  for (const [stepId, stepData] of Object.entries(prevCheckpoint.steps)) {
    if (stepData.status === 'completed') {
      filteredSteps[stepId] = stepData;
    }
  }
  const nextCheckpoint: RunCheckpoint = {
    version: 1,
    steps: filteredSteps,
    updatedAt: new Date().toISOString(),
  };

  await db.agentOSRun.update({
    where: { id: runId },
    data: {
      status: 'queued',
      error: null,
      completedAt: null,
      checkpoint: JSON.stringify(nextCheckpoint),
    },
  });

  const retryKey = `run:${runId}:retry:${(run.attempts ?? 0) + 1}:${Date.now()}`;
  await enqueue(
    RUN_QUEUE,
    RUN_JOB_TYPE,
    { runId, companyId: run.companyId, retry: true },
    { priority: 10, maxRetries: 2, idempotencyKey: retryKey, jobId: runId },
  );
  await recordRunEvent({
    runId,
    type: 'run.queued',
    source: 'orchestrator',
    data: { retry: true, preservedCompletedSteps: Object.keys(filteredSteps).length },
  });
  return { runId, status: 'queued' };
}

const MAX_CANCEL_DEPTH = 5;

export async function cancelRun(runId: string, callerCompanyId?: string, depth = 0): Promise<boolean> {
  const run = await db.agentOSRun.findUnique({ where: { id: runId } });
  if (!run) return false;
  if (callerCompanyId !== undefined) {
    if (!isUsableTenantId(run.companyId) || run.companyId !== callerCompanyId) {
      throw new Error(`Refusing to cancel run ${runId}: tenant mismatch.`);
    }
  }
  if (TERMINAL_STATUSES.includes(run.status as RunStatus)) return false;
  await db.agentOSRun.update({
    where: { id: runId },
    data: { status: 'cancelled', completedAt: new Date(), error: 'Cancelled by user' },
  });
  // Cancel any pending queue items for this run so a worker does not start it later
  await db.queueItem.updateMany({
    where: { jobId: runId, status: 'queued' },
    data: { status: 'cancelled', error: 'Run cancelled by user', completedAt: new Date() },
  }).catch(() => undefined);
  await recordRunEvent({ runId, type: 'run.cancelled', source: 'orchestrator', data: {} });

  // Cascading cancellation. A parent that is cancelled must not leave children
  // running: they hold queue items, spend tokens and write outputs nobody will
  // reconcile. Children are cancelled through this same function so their own
  // grandchildren are covered, and the recursion is depth-limited so a corrupted
  // parent chain cannot loop forever.
  if (depth < MAX_CANCEL_DEPTH) {
    const children = await db.agentOSRun.findMany({
      where: { parentRunId: runId, status: { notIn: [...TERMINAL_STATUSES] } },
      select: { id: true },
    }).catch(() => []);
    for (const child of children) {
      await cancelRun(child.id, callerCompanyId, depth + 1).catch(() => false);
    }
    if (children.length > 0) {
      await recordRunEvent({
        runId,
        type: 'run.cancelled',
        source: 'orchestrator',
        data: { cascade: children.map((child) => child.id) },
      });
    }
  }
  return true;
}

// ─── Run detail (aggregated view for the Command Center) ─────────────────────

export interface RunDetail {
  run: Awaited<ReturnType<typeof getRun>>;
  events: RunEventRecord[];
  tasks: Array<{
    id: string;
    title: string;
    status: string;
    agentId: string | null;
    agentName?: string;
    model?: string;
    tokens?: number;
    output?: string | null;
    error?: string | null;
    qcScore?: number;
    qcPassed?: boolean;
    startedAt: Date | null;
    completedAt: Date | null;
  }>;
  artifacts: ArtifactRecord[];
  approvals: Array<{ id: string; title: string; status: string; riskLevel: string; createdAt: Date }>;
}

export async function getRunDetail(runId: string): Promise<RunDetail | null> {
  const run = await db.agentOSRun.findUnique({ where: { id: runId } });
  if (!run) return null;

  const events = await getRunEvents(runId, 500);
  const taskIdsFromEvents = Array.from(new Set(
    events.filter((e) => e.taskId && e.type.startsWith('task.')).map((e) => e.taskId as string),
  ));

  const [tasksByRun, artifacts, agentRuns] = await Promise.all([
    db.task.findMany({
      where: {
        ...(run.companyId ? { companyId: run.companyId } : {}),
        OR: [
          { runId },
          ...(taskIdsFromEvents.length > 0 ? [{ id: { in: taskIdsFromEvents } }] : []),
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: 100,
    }),
    db.artifact.findMany({ where: { runId }, orderBy: { createdAt: 'desc' }, take: 50 }),
    db.agentRun.findMany({
      where: { companyId: run.companyId ?? undefined, userId: run.userId ?? undefined },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
  ]);

  const runTasks = tasksByRun;

  const runTaskIds = new Set(runTasks.map((t) => t.id));
  const relatedAgentRuns = agentRuns.filter((r) => r.taskId && runTaskIds.has(r.taskId));

  const approvals = await db.approval.findMany({
    where: {
      ...(run.companyId ? { companyId: run.companyId } : {}),
      status: 'pending',
      createdAt: { gte: run.createdAt },
    },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });

  // Approval rows are only loosely indexed by company/time; verify the
  // persisted requestJson.runId so one project cannot see another run's
  // pending approval merely because they share a tenant.
  const runApprovals = approvals.filter((approval) => {
    try {
      return (JSON.parse(approval.requestJson) as { runId?: string }).runId === runId;
    } catch {
      return false;
    }
  });

  const taskDetails = runTasks.map((task) => {
    const related = relatedAgentRuns.filter((r) => r.taskId === task.id);
    const lastRun = related[0];
    const qcEvents = events.filter((e) => e.taskId === task.id && (e.type === 'qc.passed' || e.type === 'qc.failed'));
    const lastQc = qcEvents[qcEvents.length - 1];
    let qcPassed: boolean | undefined;
    let qcScore: number | undefined;
    if (lastQc) {
      try {
        const data = JSON.parse(lastQc.data) as { passed?: boolean; score?: number };
        qcPassed = data.passed;
        qcScore = data.score;
      } catch { /* ignore malformed event data */ }
    }
    return {
      id: task.id,
      title: task.title,
      status: task.status,
      agentId: task.agentId,
      agentName: lastRun?.agentName ?? undefined,
      model: lastRun?.model ?? undefined,
      tokens: related.reduce((sum, r) => sum + (r.tokensUsed ?? 0), 0) || undefined,
      output: lastRun?.output ?? null,
      error: lastRun?.error ?? lastRun?.errorMessage ?? null,
      qcScore,
      qcPassed,
      startedAt: task.startedAt,
      completedAt: task.completedAt,
    };
  });

  return {
    run,
    events,
    tasks: taskDetails,
    artifacts: artifacts as ArtifactRecord[],
    approvals: runApprovals.map((a) => ({
      id: a.id, title: a.title, status: a.status, riskLevel: a.riskLevel, createdAt: a.createdAt,
    })),
  };
}

// ─── The Master Orchestrator pipeline ────────────────────────────────────────

interface StepExecutionOutcome {
  step: PlanStep;
  status: 'completed' | 'failed' | 'skipped';
  taskDbId?: string;
  agentId?: string;
  agentName?: string;
  model?: string;
  tokens: number;
  output?: string;
  error?: string;
  qcScore?: number;
  qcPassed?: boolean;
  repairAttempts: number;
  /** Set when a human approved the output after QC escalation. */
  approvedBy?: string;
  /** Approval that paused the run on this step (if any). */
  approvalId?: string;
}

/** Persisted per-step state (AgentOSRun.checkpoint). Outputs are capped. */
interface RunCheckpoint {
  version: 1;
  steps: Record<string, Omit<StepExecutionOutcome, 'step'> & { stepId: string }>;
  /** Task rows created immediately before a resource refusal; reused on retry. */
  pendingTasks?: Record<string, string>;
  updatedAt: string;
}

const CHECKPOINT_OUTPUT_CHARS = 8000;

function parseCheckpoint(raw: string | null | undefined): RunCheckpoint {
  try {
    const parsed = JSON.parse(raw || '{}') as Partial<RunCheckpoint>;
    if (parsed && parsed.version === 1 && parsed.steps && typeof parsed.steps === 'object') {
      const pendingTasks = parsed.pendingTasks && typeof parsed.pendingTasks === 'object'
        ? Object.fromEntries(Object.entries(parsed.pendingTasks).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
        : undefined;
      return { version: 1, steps: parsed.steps, ...(pendingTasks ? { pendingTasks } : {}), updatedAt: parsed.updatedAt ?? new Date().toISOString() };
    }
  } catch { /* fall through */ }
  return { version: 1, steps: {}, updatedAt: new Date().toISOString() };
}

async function saveCheckpoint(
  runId: string,
  outcomes: StepExecutionOutcome[],
  pendingTasks?: Record<string, string>,
): Promise<void> {
  const checkpoint: RunCheckpoint = {
    version: 1,
    steps: {},
    ...(pendingTasks && Object.keys(pendingTasks).length > 0 ? { pendingTasks } : {}),
    updatedAt: new Date().toISOString(),
  };
  for (const o of outcomes) {
    const { step, ...rest } = o;
    checkpoint.steps[step.id] = {
      ...rest,
      stepId: step.id,
      output: rest.output !== undefined ? rest.output.slice(0, CHECKPOINT_OUTPUT_CHARS) : undefined,
    };
  }
  await db.agentOSRun.update({ where: { id: runId }, data: { checkpoint: JSON.stringify(checkpoint) } });
}

/** Approvals raised by this run (requestJson carries the runId). */
async function findRunApprovals(runId: string) {
  // Prefer the real column. Rows written before 20261127_approval_run_link are
  // matched on requestJson as a fallback, but only when the column found
  // nothing — the substring match is a compatibility path, not the design.
  //
  // The previous version used the substring match for everything. It cannot use
  // an index (every approval lookup scanned the table), and it treats any row
  // whose requestJson happens to contain `"runId":"<this id>"` as belonging to
  // this run, whatever wrote it.
  const linked = await db.approval.findMany({
    where: { runId },
    orderBy: { createdAt: 'desc' },
  });
  if (linked.length > 0) return linked;
  return db.approval.findMany({
    where: { runId: null, requestJson: { contains: `"runId":"${runId}"` } },
    orderBy: { createdAt: 'desc' },
  });
}

/**
 * Called by the approval APIs after a reviewer decides. Resumes the paused
 * run (approved → re-queued, the reviewed step counts as completed) or
 * fails it (rejected). Idempotent per approval.
 */
export async function resolveRunApproval(params: {
  approvalId: string;
  approved: boolean;
  reviewerId?: string;
  /**
   * The tenant the reviewer is acting for (T-8).
   *
   * Optional only so existing callers keep compiling. When supplied — and every
   * API route supplies it — the approval, the run it names and the reviewer must
   * all agree on one company. Knowing an approval id is not authorisation.
   */
  reviewerCompanyId?: string;
  note?: string;
}): Promise<{ runId: string | null; resumed: boolean; status?: RunStatus }> {
  const approval = await db.approval.findUnique({ where: { id: params.approvalId } });
  if (!approval) return { runId: null, resumed: false };

  // ── T-8: tenant gate ────────────────────────────────────────────────────
  // An approval with no company (a legacy row) cannot be authorised against a
  // tenant, so it is refused rather than decided by whoever asks first.
  if (params.reviewerCompanyId !== undefined) {
    if (!isUsableTenantId(approval.companyId)) {
      throw new Error(
        `Refusing to resolve approval ${approval.id}: it is not attributed to a company.`,
      );
    }
    if (approval.companyId !== params.reviewerCompanyId) {
      throw new Error(
        `Refusing to resolve approval ${approval.id}: it belongs to another company.`,
      );
    }
  }

  // A decision is final: re-sending the *same* decision is idempotent (a
  // client retry must not create a second resume job), but the *opposite*
  // decision is refused.
  //
  // Without this, a second call on an already-decided approval overwrote the
  // outcome: a run a human had approved was marked failed by a later "reject",
  // while the approval row still read `approved` — the run and the audit trail
  // contradicting each other. Two reviewers disagreeing must not silently flip
  // a decision; reversing one is a deliberate act, not a second resolve.
  const decided = approval.status !== 'pending';
  if (decided) {
    const recorded = approval.status === 'approved' ? true : approval.status === 'rejected' ? false : null;
    if (recorded === null || recorded !== params.approved) {
      throw new Error(
        `Refusing to resolve approval ${approval.id}: it was already ${approval.status}` +
          (approval.reviewedBy ? ` by ${approval.reviewedBy}` : '') +
          `. Reverse a decision through the approvals API, not by resolving it again.`,
      );
    }
  }

  let runId: string | null = null;
  try {
    const requestJson = JSON.parse(approval.requestJson || '{}') as { runId?: string };
    runId = typeof requestJson.runId === 'string' ? requestJson.runId : null;
  } catch { /* no run link */ }
  if (!runId) return { runId: null, resumed: false };

  const run = await db.agentOSRun.findUnique({ where: { id: runId }, select: { id: true, status: true, companyId: true } });
  if (!run) return { runId, resumed: false };

  // The run the approval points at must be in the same tenant as the approval.
  // A cross-linked approval is a configuration defect; acting on it would let
  // one company decide another company's run.
  if (params.reviewerCompanyId !== undefined) {
    if (!isUsableTenantId(run.companyId) || run.companyId !== params.reviewerCompanyId) {
      throw new Error(
        `Refusing to resolve approval ${approval.id}: the run it names belongs to another company.`,
      );
    }
  }
  if (TERMINAL_STATUSES.includes(run.status as RunStatus)) return { runId, resumed: false, status: run.status as RunStatus };

  await recordRunEvent({
    runId,
    type: params.approved ? 'approval.approved' : 'approval.rejected',
    source: 'approval',
    data: { approvalId: approval.id, approved: params.approved, reviewerId: params.reviewerId ?? null, note: params.note ?? null },
  });

  if (!params.approved) {
    await db.agentOSRun.update({
      where: { id: runId },
      data: { status: 'failed', error: `Human review rejected: ${params.note ?? 'no note'}`, completedAt: new Date(), summary: 'Run stopped: reviewer rejected the escalated output.' },
    });
    await recordRunEvent({ runId, type: 'run.failed', source: 'approval', data: { approvalId: approval.id, reason: 'rejected' } });
    return { runId, resumed: false, status: 'failed' };
  }

  // Approved: hand the run back to the durable worker. The worker treats the
  // approved step as completed (see executeRun) and continues with the rest.
  await db.agentOSRun.update({ where: { id: runId }, data: { status: 'queued', error: null } });
  // Any older queued job for this run is superseded; one run, one active job.
  const resumeKey = `run:${runId}:resume:${approval.id}`;
  await db.queueItem.updateMany({
    where: { jobId: runId, status: 'queued', NOT: { idempotencyKey: resumeKey } },
    data: { status: 'cancelled', error: `superseded by resume job for approval ${approval.id}`, completedAt: new Date() },
  }).catch(() => undefined);
  // The resume job names its tenant too. `approvalRequester` already loaded the
  // run, so there is no extra read here.
  const resumeTenant = await db.agentOSRun.findUnique({ where: { id: runId }, select: { companyId: true } });
  if (!isUsableTenantId(resumeTenant?.companyId)) {
    throw new Error(`Cannot resume run ${runId}: it has no resolvable tenant.`);
  }
  await enqueue(RUN_QUEUE, RUN_JOB_TYPE, { runId, companyId: resumeTenant!.companyId, resumeFromApprovalId: approval.id }, {
    priority: 10,
    maxRetries: 2,
    idempotencyKey: resumeKey,
    jobId: runId,
  });
  await recordRunEvent({ runId, type: 'run.queued', source: 'approval', data: { approvalId: approval.id, resume: true } });
  return { runId, resumed: true, status: 'queued' };
}

/**
 * Expire pending approvals past their deadline and fail the runs waiting on
 * them. Returns the number of approvals expired. Safe to call periodically.
 */
export async function expireStaleApprovals(now: Date = new Date()): Promise<number> {
  const stale = await db.approval.findMany({
    where: { status: 'pending', expiresAt: { lt: now } },
    select: { id: true, requestJson: true },
  });
  let expired = 0;
  for (const approval of stale) {
    const res = await db.approval.updateMany({
      where: { id: approval.id, status: 'pending' },
      data: { status: 'expired', reviewedAt: now, responseNote: 'Expired: no decision before the deadline' },
    });
    if (res.count === 0) continue;
    expired += 1;
    let runId: string | null = null;
    try { runId = (JSON.parse(approval.requestJson || '{}') as { runId?: string }).runId ?? null; } catch { /* none */ }
    if (runId) {
      const run = await db.agentOSRun.findUnique({ where: { id: runId }, select: { status: true } });
      if (run && !TERMINAL_STATUSES.includes(run.status as RunStatus)) {
        await db.agentOSRun.update({
          where: { id: runId },
          data: { status: 'failed', error: 'Human review expired before a decision was made', completedAt: now },
        });
        await recordRunEvent({ runId, type: 'approval.expired', source: 'approval', data: { approvalId: approval.id } });
        await recordRunEvent({ runId, type: 'run.failed', source: 'approval', data: { approvalId: approval.id, reason: 'approval expired' } });
      }
    }
  }
  return expired;
}

const RESOURCE_CAPACITY_RETRY_DELAY_MS = 30_000;

/**
 * Keep a capacity-blocked run durable and retryable without treating a temporary
 * resource refusal as task failure or exhausting the queue's finite retries.
 */
async function deferRunForCapacity(runId: string, companyId: string, reason: string): Promise<void> {
  const nextSlot = Math.floor(Date.now() / RESOURCE_CAPACITY_RETRY_DELAY_MS) + 1;
  await enqueue(
    RUN_QUEUE,
    RUN_JOB_TYPE,
    { runId, companyId },
    {
      priority: 10,
      maxRetries: 2,
      delayMs: RESOURCE_CAPACITY_RETRY_DELAY_MS,
      idempotencyKey: `run:${runId}:capacity:${nextSlot}`,
    },
  );
  await db.agentOSRun.update({
    where: { id: runId },
    data: { status: 'queued', error: reason.slice(0, 4000), completedAt: null },
  });
  await recordRunEvent({
    runId,
    type: 'run.capacity_deferred',
    source: 'resource-admission',
    data: { retryDelayMs: RESOURCE_CAPACITY_RETRY_DELAY_MS, reason: reason.slice(0, 500) },
  }).catch(() => {});
}

/**
 * Execute a run end-to-end. Called by the queue worker (durable) or inline.
 * Never throws for task-level failures — they are recorded on the run.
 *
 * `options.plan` lets callers (e.g. the workflow engine) supply a pre-built
 * plan instead of LLM/heuristic planning.
 */
export async function executeRun(runId: string, options?: { plan?: PlanResult }): Promise<void> {
  const run = await db.agentOSRun.findUnique({ where: { id: runId } });
  if (!run) throw new Error(`Run ${runId} not found`);
  if (TERMINAL_STATUSES.includes(run.status as RunStatus)) return;

  // T-2: this used to fall back to 'default-company', which meant a run whose
  // tenant had been lost was executed as if every other orphaned run's tenant
  // were its own. A run that cannot name its tenant cannot be executed at all.
  if (!isUsableTenantId(run.companyId)) {
    throw new Error(
      `Run ${runId} has no resolvable tenant and will not be executed. ` +
        'Assign it to a company (see prisma/migrations/mysql/20261126_ws_company_step2_backfill.sql).',
    );
  }
  const companyId = run.companyId;
  const userId = run.userId ?? 'anonymous';
  const outcomes: StepExecutionOutcome[] = [];
  let capacityPendingTaskId: string | null = null;
  let capacityPendingStepId: string | null = null;

  // A run that cannot fit the current measured host budget stays queued and is
  // rescheduled durably before planning or any model/provider call occurs.
  const admission = getResourceAdmission();
  if (!admission.admitted) {
    await deferRunForCapacity(runId, companyId, admission.reason);
    return;
  }

  // ── Resume bookkeeping ──
  // attempts counts worker (re)starts; a checkpoint lets us skip finished steps.
  const attempt = (run.attempts ?? 0) + 1;
  await db.agentOSRun.update({ where: { id: runId }, data: { attempts: attempt } });
  const checkpoint = parseCheckpoint(run.checkpoint);
  const resumedStepIds = new Set(Object.keys(checkpoint.steps));

  // A run paused for human review only proceeds once the reviewer decided.
  let approvedStepId: string | null = null;
  let approvedBy: string | undefined;
  if (run.status === 'waiting_approval' || resumedStepIds.size > 0) {
    const approvals = await findRunApprovals(runId);
    const pending = approvals.find((a) => a.status === 'pending');
    if (run.status === 'waiting_approval' && pending) {
      // Still waiting — nothing to do. The approval API re-queues the run.
      return;
    }
    const rejected = approvals.find((a) => a.status === 'rejected' || a.status === 'expired');
    if (run.status === 'waiting_approval' && rejected && !approvals.some((a) => a.status === 'approved' && a.createdAt > rejected.createdAt)) {
      await db.agentOSRun.update({
        where: { id: runId },
        data: { status: 'failed', error: `Human review ${rejected.status}`, completedAt: new Date() },
      });
      return;
    }
    const approved = approvals.find((a) => a.status === 'approved');
    if (approved) {
      try {
        const req = JSON.parse(approved.requestJson || '{}') as { stepId?: string };
        approvedStepId = typeof req.stepId === 'string' ? req.stepId : null;
      } catch { /* no step link */ }
      approvedBy = approved.reviewedBy ?? 'reviewer';
    }
  }
  if (attempt > 1) {
    await recordRunEvent({
      runId,
      type: 'run.resumed',
      source: 'orchestrator',
      data: { attempt, checkpointedSteps: resumedStepIds.size, previousStatus: run.status, approvedStepId },
    });
  }

  const finish = async (status: RunStatus, summary: string, error?: string) => {
    await db.agentOSRun.update({
      where: { id: runId },
      data: {
        status,
        summary,
        ...(error ? { error } : {}),
        ...(TERMINAL_STATUSES.includes(status) ? { completedAt: new Date() } : {}),
      },
    });
    await recordRunEvent({
      runId,
      type: status === 'completed' ? 'run.completed' : status === 'failed' ? 'run.failed' : 'run.cancelled',
      source: 'orchestrator',
      data: { summary: summary.slice(0, 1000), ...(error ? { error } : {}) },
    });

    // Link back to the originating command, if any.
    if (run.commandId) {
      await db.command.update({
        where: { id: run.commandId },
        data: {
          status: status === 'completed' ? 'completed' : status === 'failed' ? 'failed' : 'blocked',
          result: summary.slice(0, 4000),
          ...(TERMINAL_STATUSES.includes(status) ? { completedAt: new Date() } : {}),
        },
      }).catch(() => {});
      await db.task.updateMany({
        where: { commandId: run.commandId, status: { in: ['pending', 'in_progress'] } },
        data: { status: status === 'completed' ? 'completed' : 'failed' },
      }).catch(() => {});
    }

    // Episodic memory write-back (best-effort).
    try {
      const memory = getMemoryStore();
      await memory.addEpisodic({
        agentId: 'master-orchestrator',
        companyId,
        userId,
        content: `Run ${runId} (${status}): ${run.objective.slice(0, 200)} — ${summary.slice(0, 300)}`,
        metadata: { runId, status, steps: outcomes.length },
      });
    } catch { /* memory is best-effort */ }
  };

  try {
    // ── 1. PLAN ── (a resumed run reuses its persisted plan; never re-plans)
    let plan: PlanResult | null = null;
    if (attempt > 1) {
      try {
        const persisted = JSON.parse(run.plan || '{}') as Partial<PlanResult>;
        if (Array.isArray(persisted.steps) && persisted.steps.length > 0) {
          plan = { steps: persisted.steps, strategy: persisted.strategy ?? 'heuristic', reasoning: persisted.reasoning ?? 'resumed' };
        }
      } catch { /* plan below */ }
    }
    if (!plan) {
      await db.agentOSRun.update({ where: { id: runId }, data: { status: 'planning' } });
      plan = options?.plan ?? await planObjective(run.objective, companyId, { runId });
      await db.agentOSRun.update({ where: { id: runId }, data: { plan: JSON.stringify(plan) } });
      await recordRunEvent({
        runId,
        type: 'plan.created',
        source: 'planner',
        data: { strategy: plan.strategy, reasoning: plan.reasoning, stepCount: plan.steps.length, plan: plan.steps },
      });
    }

    // ── 2. RUN ──
    await db.agentOSRun.update({
      where: { id: runId },
      data: { status: 'running', ...(run.startedAt ? {} : { startedAt: new Date() }) },
    });
    await recordRunEvent({ runId, type: 'run.started', source: 'orchestrator', data: { stepCount: plan.steps.length, attempt } });

    const orchestrator = getOrchestrator();
    const engine = getExecutionEngine();
    const stepResults = new Map<string, StepExecutionOutcome>();

    // Restore checkpointed steps (in plan order) so they are not executed twice.
    for (const step of plan.steps) {
      const saved = checkpoint.steps[step.id];
      if (!saved) continue;
      const { stepId: _stepId, ...rest } = saved;
      const restored: StepExecutionOutcome = { ...rest, step };
      // The step that paused the run for review is now approved by a human.
      if (approvedStepId === step.id && restored.status !== 'completed') {
        restored.status = 'completed';
        restored.error = undefined;
        restored.qcPassed = true;
        restored.approvedBy = approvedBy;
        if (restored.taskDbId) {
          await db.task.update({ where: { id: restored.taskDbId }, data: { status: 'completed', completedAt: new Date() } }).catch(() => {});
          await db.taskStep.updateMany({ where: { taskId: restored.taskDbId }, data: { status: 'completed', completedAt: new Date() } }).catch(() => {});
        }
        await recordRunEvent({
          runId, type: 'task.completed', source: 'approval', taskId: restored.taskDbId, agentId: restored.agentId,
          data: { stepId: step.id, title: step.title, approvedBy, note: 'Output accepted by human reviewer after QC escalation' },
        });
      }
      outcomes.push(restored);
      stepResults.set(step.id, restored);
    }

    for (const step of plan.steps) {
      if (stepResults.has(step.id)) continue; // restored from checkpoint

      // Check cancellation
      const current = await db.agentOSRun.findUnique({ where: { id: runId }, select: { status: true } });
      if (current?.status === 'cancelled') {
        await finish('cancelled', 'Run cancelled by user.');
        return;
      }

      // Dependency check
      const depsFailed = step.dependsOn.some((depId) => {
        const dep = stepResults.get(depId);
        return !dep || dep.status !== 'completed';
      });
      if (depsFailed) {
        const skipped: StepExecutionOutcome = { step, status: 'skipped', tokens: 0, repairAttempts: 0, error: 'Skipped: dependencies did not complete' };
        outcomes.push(skipped);
        stepResults.set(step.id, skipped);
        await saveCheckpoint(runId, outcomes, checkpoint.pendingTasks);
        await recordRunEvent({ runId, type: 'task.skipped', source: 'orchestrator', data: { stepId: step.id, title: step.title } });
        continue;
      }

      // ── 3. ROUTE (select agent) ──
      let selectedAgent: { agentId: string; agentName: string; dbId: string; role: string } | null = null;
      try {
        const routing = await orchestrator.routeTask(
          `${step.title}. ${step.description}${step.agentHint ? ` (needs a ${step.agentHint} specialist)` : ''}`,
          companyId,
        );
        const agentRecord = await db.agent.findFirst({
          where: { agentId: routing.selectedAgent.agentId, ...agentCompanyScope(companyId, 'execute') },
          select: { id: true },
        });
        if (agentRecord) {
          selectedAgent = {
            agentId: routing.selectedAgent.agentId,
            agentName: routing.selectedAgent.agentName,
            dbId: agentRecord.id,
            role: routing.selectedAgent.role,
          };
        }
        await recordRunEvent({
          runId,
          type: 'agent.selected',
          source: 'orchestrator',
          agentId: selectedAgent?.agentId,
          data: {
            stepId: step.id,
            agentId: selectedAgent?.agentId,
            agentName: selectedAgent?.agentName,
            score: routing.selectedAgent.score,
            reasoning: routing.reasoning,
          },
        });
      } catch (error) {
        const failed: StepExecutionOutcome = {
          step, status: 'failed', tokens: 0, repairAttempts: 0,
          error: `Agent routing failed: ${error instanceof Error ? error.message : String(error)}`,
        };
        outcomes.push(failed);
        stepResults.set(step.id, failed);
        await saveCheckpoint(runId, outcomes, checkpoint.pendingTasks);
        await recordRunEvent({ runId, type: 'task.failed', source: 'orchestrator', data: { stepId: step.id, title: step.title, error: 'Agent routing failed' } });
        continue;
      }

      if (!selectedAgent) {
        const failed: StepExecutionOutcome = {
          step, status: 'failed', tokens: 0, repairAttempts: 0, agentId: undefined,
          error: 'No active agent is available to this company for this step.',
        };
        outcomes.push(failed);
        stepResults.set(step.id, failed);
        await saveCheckpoint(runId, outcomes, checkpoint.pendingTasks);
        await recordRunEvent({ runId, type: 'task.failed', source: 'orchestrator', data: { stepId: step.id, title: step.title, error: 'No available agent' } });
        continue;
      }

      // ── 4. DECOMPOSE (persist task + step) ──
      const previousOutputs = outcomes
        .filter((o) => o.status === 'completed' && o.output)
        .slice(-3)
        .map((o) => `--- ${o.step.title} ---\n${(o.output ?? '').slice(0, 1500)}`)
        .join('\n\n');

      const stepInput = [
        `OBJECTIVE: ${run.objective}`,
        `STEP: ${step.title}`,
        `INSTRUCTION: ${step.description}`,
        step.skills.length > 0 ? `SKILLS TO APPLY: ${step.skills.join(', ')}` : '',
        step.tools.length > 0 ? `TOOLS YOU MAY USE: ${step.tools.join(', ')}` : '',
        previousOutputs ? `CONTEXT FROM PREVIOUS STEPS:\n${previousOutputs}` : '',
      ].filter(Boolean).join('\n\n');

      const pendingTaskId = checkpoint.pendingTasks?.[step.id];
      let task = pendingTaskId ? await db.task.findUnique({ where: { id: pendingTaskId } }) : null;
      if (!task || task.runId !== runId || task.companyId !== companyId) {
        task = await db.task.create({
          data: {
            id: randomUUID(),
            companyId,
            title: step.title.slice(0, 200),
            description: step.description.slice(0, 2000),
            status: 'pending',
            priority: run.priority ?? 'medium',
            agentId: selectedAgent.dbId,
            runId,
            ...(run.workflowId ? { workflowId: run.workflowId } : {}),
            ...(run.userId ? { userId: run.userId } : {}),
          },
        });
      } else {
        task = await db.task.update({
          where: { id: task.id },
          data: {
            title: step.title.slice(0, 200),
            description: step.description.slice(0, 2000),
            status: 'pending',
            priority: run.priority ?? 'medium',
            agentId: selectedAgent.dbId,
          },
        });
      }
      const taskStepData = {
        stepNumber: outcomes.length + 1,
        agentId: selectedAgent.dbId,
        action: step.title.slice(0, 200),
        input: JSON.stringify({ objective: run.objective, step: stepInput.slice(0, 4000) }),
        status: 'pending',
      };
      const existingTaskStep = await db.taskStep.findFirst({ where: { taskId: task.id } });
      if (existingTaskStep) {
        await db.taskStep.update({ where: { id: existingTaskStep.id }, data: { ...taskStepData, startedAt: null } });
      } else {
        await db.taskStep.create({ data: { id: randomUUID(), taskId: task.id, ...taskStepData } });
      }
      await recordRunEvent({
        runId,
        type: 'task.queued',
        source: 'orchestrator',
        taskId: task.id,
        agentId: selectedAgent.agentId,
        data: { stepId: step.id, title: step.title, resumedAfterCapacityDeferral: Boolean(pendingTaskId) },
      });

      // ── 5. EXECUTE → 6. QC → REPAIR ──
      capacityPendingTaskId = task.id;
      capacityPendingStepId = step.id;
      const outcome = await executeStepWithQC({
        runId,
        taskDbId: task.id,
        step,
        stepInput,
        selectedAgent,
        engine,
        companyId,
        userId,
      });
      capacityPendingTaskId = null;
      capacityPendingStepId = null;
      outcomes.push(outcome);
      stepResults.set(step.id, outcome);
      if (checkpoint.pendingTasks) delete checkpoint.pendingTasks[step.id];
      await saveCheckpoint(runId, outcomes, checkpoint.pendingTasks);

      // Escalation: human review requested → pause the pipeline. The run is
      // resumed by resolveRunApproval() once a reviewer decides.
      const latest = await db.agentOSRun.findUnique({ where: { id: runId }, select: { status: true } });
      if (latest?.status === 'waiting_approval') {
        await assembleAndFinish(run, outcomes, 'waiting_approval', 'Run paused: human review required (see Approvals).');
        await recordRunEvent({ runId, type: 'run.paused', source: 'orchestrator', data: { stepId: step.id, approvalId: outcome.approvalId ?? null } });
        return;
      }
    }

    // ── 7. ASSEMBLE + FINISH ──
    const failedCount = outcomes.filter((o) => o.status === 'failed').length;
    const completedCount = outcomes.filter((o) => o.status === 'completed').length;
    const summary = completedCount === outcomes.length
      ? `Completed ${completedCount}/${outcomes.length} steps. Deliverable assembled.`
      : `Completed ${completedCount}/${outcomes.length} steps; ${failedCount} failed. See run report for details.`;

    const firstFailure = outcomes.find((o) => o.status === 'failed');
    await assembleAndFinish(
      run,
      outcomes,
      failedCount === 0 ? 'completed' : 'failed',
      summary,
      firstFailure?.error,
    );
  } catch (error) {
    if (error instanceof ResourceAdmissionError) {
      if (capacityPendingTaskId) {
        await db.task.update({
          where: { id: capacityPendingTaskId },
          data: { status: 'pending', startedAt: null },
        }).catch(() => {});
        await db.taskStep.updateMany({
          where: { taskId: capacityPendingTaskId },
          data: { status: 'pending', startedAt: null },
        }).catch(() => {});
        if (capacityPendingStepId) {
          checkpoint.pendingTasks ??= {};
          checkpoint.pendingTasks[capacityPendingStepId] = capacityPendingTaskId;
          await saveCheckpoint(runId, outcomes, checkpoint.pendingTasks);
        }
        await recordRunEvent({
          runId,
          type: 'task.capacity_deferred',
          source: 'resource-admission',
          taskId: capacityPendingTaskId,
          data: { stepId: capacityPendingStepId, reason: error.message },
        }).catch(() => {});
      }
      await deferRunForCapacity(runId, companyId, error.message);
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    await finish('failed', 'Run failed during orchestration.', message);
  }
}

/** Execute one planned step through the engine, with the QC repair loop. */
async function executeStepWithQC(params: {
  runId: string;
  taskDbId: string;
  step: PlanStep;
  stepInput: string;
  selectedAgent: { agentId: string; agentName: string; dbId: string; role: string };
  engine: ReturnType<typeof getExecutionEngine>;
  companyId: string;
  userId: string;
}): Promise<StepExecutionOutcome> {
  const { runId, taskDbId, step, stepInput, selectedAgent, engine, companyId, userId } = params;
  const base: StepExecutionOutcome = {
    step,
    status: 'failed',
    taskDbId,
    agentId: selectedAgent.agentId,
    agentName: selectedAgent.agentName,
    tokens: 0,
    repairAttempts: 0,
  };

  await db.task.update({ where: { id: taskDbId }, data: { status: 'in_progress', startedAt: new Date() } });
  await db.taskStep.updateMany({ where: { taskId: taskDbId }, data: { status: 'in_progress', startedAt: new Date() } });
  await recordRunEvent({ runId, type: 'task.started', source: 'orchestrator', taskId: taskDbId, agentId: selectedAgent.agentId, data: { stepId: step.id, title: step.title } });

  let lastOutput = '';
  let lastModel: string | undefined;
  let totalTokens = 0;
  let repairAttempts = 0;
  let qcScore: number | undefined;
  let qcPassed: boolean | undefined;
  let lastError: string | undefined;

  const attemptExecution = async (): Promise<{ ok: boolean; output?: string; model?: string; tokens?: number; error?: string }> => {
    try {
      const result = await engine.execute({
        agentId: selectedAgent.agentId,
        companyId,
        userId,
        task: stepInput,
        mode: 'sync',
        priority: 'normal',
        timeoutMs: 240_000,
        maxTokens: 4096,
      });

      if (result.status === 'failed' || !result.result) {
        return { ok: false, error: result.error?.message ?? 'Agent execution failed' };
      }

      const content = result.result.content;
      const metadata = (result.result.metadata ?? {}) as Record<string, unknown>;
      const model = typeof metadata.model === 'string' ? metadata.model : undefined;
      const tokens = result.tokenUsage?.totalTokens ?? 0;

      return { ok: true, output: content, model, tokens };
    } catch (error) {
      if (error instanceof ResourceAdmissionError) throw error;
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };

  // Every generated/repaired output is stored as an immutable version.
  let currentVersionId: string | undefined;
  const versionOutput = async (content: string, model: string | undefined, reason: 'initial' | 'repair') => {
    try {
      const v = await recordOutputVersion({ taskId: taskDbId, runId, content, model, reason });
      currentVersionId = v.id;
    } catch (error) {
      console.error('[AgentOS] output versioning failed:', error);
      currentVersionId = undefined;
    }
  };
  const versionQc = async (gate: { passed: boolean; score: number; issues: string[]; assessmentId?: string }) => {
    if (!currentVersionId) return;
    await attachQcResult(currentVersionId, gate).catch(() => undefined);
  };

  // GENERATE
  const execution = await attemptExecution();
  if (execution.ok && execution.output !== undefined) {
    lastOutput = execution.output;
    lastModel = execution.model;
    totalTokens += execution.tokens ?? 0;
    await versionOutput(lastOutput, lastModel, 'initial');
    await recordRunEvent({
      runId, type: 'model.selected', source: 'model-router', taskId: taskDbId, agentId: selectedAgent.agentId,
      data: { stepId: step.id, model: lastModel, tokens: execution.tokens ?? 0, outputVersionId: currentVersionId },
    });
  } else {
    lastError = execution.error ?? 'Agent execution failed';
  }

  // VALIDATE → REPAIR → RETRY
  if (lastOutput) {
    let gate = await runQualityGate({
      output: lastOutput,
      taskInput: stepInput,
      agentRole: selectedAgent.role,
      agentDbId: selectedAgent.dbId,
      agentId: selectedAgent.agentId,
      runId,
      taskDbId,
    });
    qcScore = gate.score;
    qcPassed = gate.passed;
    await versionQc(gate);
    await recordRunEvent({
      runId, type: gate.passed ? 'qc.passed' : 'qc.failed', source: 'qc', taskId: taskDbId, agentId: selectedAgent.agentId,
      data: { stepId: step.id, passed: gate.passed, score: gate.score, issues: gate.issues, assessmentId: gate.assessmentId, outputVersionId: currentVersionId },
    });

    while (!gate.passed && repairAttempts < MAX_REPAIR_ATTEMPTS) {
      repairAttempts += 1;
      await recordRunEvent({
        runId, type: 'repair.started', source: 'qc', taskId: taskDbId, agentId: selectedAgent.agentId,
        data: { stepId: step.id, attempt: repairAttempts, issues: gate.issues },
      });

      try {
        const repair = await repairOutput({
          taskInput: stepInput,
          output: lastOutput,
          issues: gate.issues,
          companyId,
          agentDbId: selectedAgent.dbId,
          attempt: repairAttempts,
          runId,
        });
        lastOutput = repair.repaired;
        lastModel = repair.model;
        await versionOutput(lastOutput, lastModel, 'repair');

        gate = await runQualityGate({
          output: lastOutput,
          taskInput: stepInput,
          agentRole: selectedAgent.role,
          agentDbId: selectedAgent.dbId,
          agentId: selectedAgent.agentId,
          runId,
          taskDbId,
        });
        qcScore = gate.score;
        qcPassed = gate.passed;
        await versionQc(gate);
        await recordRunEvent({
          runId, type: gate.passed ? 'qc.passed' : 'qc.failed', source: 'qc', taskId: taskDbId, agentId: selectedAgent.agentId,
          data: { stepId: step.id, attempt: repairAttempts, passed: gate.passed, score: gate.score, issues: gate.issues, assessmentId: gate.assessmentId, outputVersionId: currentVersionId },
        });
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        break;
      }
    }
  }

  // OUTCOME
  if (lastOutput && qcPassed) {
    await db.task.update({ where: { id: taskDbId }, data: { status: 'completed', completedAt: new Date() } });
    await db.taskStep.updateMany({ where: { taskId: taskDbId }, data: { status: 'completed', output: lastOutput.slice(0, 8000), completedAt: new Date() } });
    await recordRunEvent({
      runId, type: 'task.completed', source: 'orchestrator', taskId: taskDbId, agentId: selectedAgent.agentId,
      data: { stepId: step.id, title: step.title, model: lastModel, tokens: totalTokens, qcScore, repairAttempts },
    });
    return { ...base, status: 'completed', model: lastModel, tokens: totalTokens, output: lastOutput, qcScore, qcPassed, repairAttempts };
  }

  // QC exhausted → human review (mandatory escalation, no endless loop)
  if (lastOutput && !qcPassed) {
    const approval = await requestHumanReview({
      runId,
      taskDbId,
      stepId: step.id,
      agentDbId: selectedAgent.dbId,
      title: `Human review required: step "${step.title}" failed quality control`,
      reason: `Quality control failed after ${repairAttempts} repair attempt(s). Issues: ${(qcPassed === false ? 'see QC events' : '')} ${lastError ?? 'output did not pass validation'}`,
      output: lastOutput,
      issues: [`QC score ${Math.round((qcScore ?? 0) * 100)}% below threshold after ${repairAttempts} repair attempt(s)`],
      requestedBy: userId !== 'anonymous' ? userId : undefined,
      companyId,
    });
    await recordRunEvent({
      runId, type: 'approval.requested', source: 'qc', taskId: taskDbId, agentId: selectedAgent.agentId,
      data: { stepId: step.id, approvalId: approval.approvalId, reason: 'QC retries exhausted' },
    });
    await db.task.update({ where: { id: taskDbId }, data: { status: 'blocked', completedAt: new Date() } });
    return { ...base, status: 'failed', model: lastModel, tokens: totalTokens, output: lastOutput, error: 'Quality control failed; human review requested', qcScore, qcPassed, repairAttempts, approvalId: approval.approvalId };
  }

  // Execution itself failed
  const errorMessage = lastError ?? 'Agent execution failed';
  const honest = isConfigurationError(new Error(errorMessage)) ? configurationRequiredMessage(new Error(errorMessage)) : errorMessage;
  await db.task.update({ where: { id: taskDbId }, data: { status: 'failed', completedAt: new Date() } });
  await db.taskStep.updateMany({ where: { taskId: taskDbId }, data: { status: 'failed', error: honest.slice(0, 1000), completedAt: new Date() } });
  await recordRunEvent({
    runId, type: 'task.failed', source: 'orchestrator', taskId: taskDbId, agentId: selectedAgent.agentId,
    data: { stepId: step.id, title: step.title, error: honest.slice(0, 1000), configurationRequired: isConfigurationError(new Error(errorMessage)) },
  });
  return { ...base, status: 'failed', model: lastModel, tokens: totalTokens, error: honest, qcScore, qcPassed, repairAttempts };
}

/** Assemble the run report artifact and finalize the run record. */
async function assembleAndFinish(
  run: { id: string; objective: string; projectId: string | null; companyId: string | null; userId: string | null },
  outcomes: StepExecutionOutcome[],
  status: RunStatus,
  summary: string,
  error?: string,
): Promise<void> {
  // Assemble artifact (report of everything that happened — including failures).
  let artifactId: string | undefined;
  try {
    const plan = await loadPlan(run.id);
    const artifact = await buildRunReportArtifact({
      runId: run.id,
      objective: run.objective,
      plan: plan.map((s) => ({ title: s.title, description: s.description, status: outcomes.find((o) => o.step.id === s.id)?.status })),
      tasks: outcomes.map((o) => ({
        title: o.step.title,
        status: o.status,
        agentName: o.agentName,
        model: o.model,
        tokens: o.tokens,
        output: o.output,
        error: o.error,
        qcScore: o.qcScore,
        qcPassed: o.qcPassed,
      })),
      summary,
      ...(run.companyId ? { companyId: run.companyId } : {}),
      ...(run.projectId ? { projectId: run.projectId } : {}),
      ...(run.userId ? { userId: run.userId } : {}),
      generatedBy: 'master-orchestrator',
    });
    artifactId = artifact.id;
    await recordRunEvent({
      runId: run.id, type: 'artifact.created', source: 'artifact-system',
      data: { artifactId, name: artifact.name, type: artifact.type, size: artifact.size, checksum: artifact.checksum },
    });
  } catch (error) {
    // Artifact assembly is best-effort; the run result must still finalize.
    console.error('[AgentOS] artifact assembly failed:', error);
  }

  await db.agentOSRun.update({
    where: { id: run.id },
    data: {
      status,
      summary,
      ...(error ? { error: error.slice(0, 2000) } : {}),
      ...(TERMINAL_STATUSES.includes(status) ? { completedAt: new Date() } : {}),
    },
  });
  await recordRunEvent({
    runId: run.id,
    type: status === 'completed' ? 'run.completed' : status === 'failed' ? 'run.failed' : status === 'waiting_approval' ? 'approval.requested' : 'run.cancelled',
    source: 'orchestrator',
    data: { summary: summary.slice(0, 1000), ...(error ? { error: error.slice(0, 1000) } : {}), artifactId, stepCount: outcomes.length, status },
  });

  // Episodic memory (best-effort).
  //
  // The tenant comes from the run row itself. An earlier change referenced a
  // `companyId` that only exists in `executeRun`'s scope; the ReferenceError was
  // swallowed by this catch, so memory silently stopped being written and no
  // test failed loudly. Best-effort must still mean *correct* — hence the
  // explicit guard and a warning instead of total silence.
  if (isUsableTenantId(run.companyId)) {
    try {
      const memory = getMemoryStore();
      await memory.addEpisodic({
        agentId: 'master-orchestrator',
        companyId: run.companyId,
        userId: run.userId ?? 'anonymous',
        content: `Run ${run.id} (${status}): ${run.objective.slice(0, 200)} — ${summary.slice(0, 300)}`,
        metadata: { runId: run.id, status, artifactId },
      });
    } catch (error) {
      console.warn('[AgentOS] episodic memory write failed for run', run.id, error);
    }
  }
}

async function loadPlan(runId: string): Promise<PlanStep[]> {
  const run = await db.agentOSRun.findUnique({ where: { id: runId }, select: { plan: true } });
  if (!run) return [];
  try {
    const parsed = JSON.parse(run.plan) as { steps?: PlanStep[] };
    return Array.isArray(parsed.steps) ? parsed.steps : [];
  } catch {
    return [];
  }
}

// ─── Command entry point ─────────────────────────────────────────────────────

/**
 * Create a run from a Command record (the classic /api/commands flow).
 */
export async function createRunFromCommand(commandId: string): Promise<{ runId: string } | null> {
  const command = await db.command.findUnique({ where: { id: commandId } });
  if (!command) return null;

  // A command has no company of its own; its tenant is the issuer's. Resolve it
  // rather than letting the run be created unowned (T-2). A command whose user
  // belongs to no company cannot produce a run.
  const issuer = command.userId
    ? await db.companyUser.findFirst({ where: { userId: command.userId }, select: { companyId: true } })
    : null;
  if (!isUsableTenantId(issuer?.companyId)) {
    console.warn('[AgentOS] command has no resolvable tenant; refusing to create a run', commandId);
    return null;
  }

  const { runId } = await createRun({
    objective: command.rawCommand,
    companyId: issuer!.companyId,
    ...(command.userId ? { userId: command.userId } : {}),
    commandId: command.id,
  });
  await db.command.update({ where: { id: commandId }, data: { status: 'processing' } });
  return { runId };
}
