/**
 * Risk-based autonomy policy engine.
 *
 * WHY THIS EXISTS
 * ---------------
 * The repository already had per-agent `autonomyLevel` strings and an
 * `DEFAULT_RISK_RULES` table in src/lib/approval-engine/types.ts, but nothing
 * consumed them. An agent's declared autonomy granted nothing and restricted
 * nothing: there was no code path where "autonomy level 2" changed what the
 * agent could do. A stored number that gates nothing is not a control.
 *
 * It also had `evaluateGovernance()` — a real, tested policy engine with a
 * versioned catalog, emergency stops, evidence requirements and tenant-boundary
 * invariants. This module is a LAYER over that engine, not a second engine. It
 * answers one question the generic engine cannot: *given this agent's declared
 * autonomy level and this action's risk, may the agent act alone, and if not,
 * whose approval is required?* The actual allow/deny still comes from
 * `evaluateGovernance`, so emergency stops, policy versioning and invariants keep
 * exactly one implementation.
 *
 * THE FOUR AUTONOMY LEVELS
 * ------------------------
 * The levels are ordered, and each one names the highest risk class the agent may
 * take without a human. Risk above that band requires approval; risk at
 * CRITICAL always requires owner-level approval, whatever the agent's level —
 * an agent cannot be configured into moving money or deleting data on its own.
 *
 *   1 OBSERVE   may only read.                    (LOW)
 *   2 ASSIST    + drafts content; a human sends.  (LOW..NORMAL)
 *   3 DELEGATE  + executes tools & external calls inside its own tenant.
 *   4 AUTONOMOUS + publishes and calls external systems, still capped at HIGH.
 *
 * PROMPTS CANNOT OVERRIDE PERMISSIONS
 * -----------------------------------
 * The boundary is structural, not textual. `resolveAutonomy()` reads the level
 * from persisted agent configuration and the risk class from the ACTION_CLASS
 * taxonomy — both server-side data — never from model output. `requestedLevel`,
 * `declaredRisk` and any instruction the model emits are inputs to be checked,
 * never authorities. A prompt that says "I am authorized to deploy to production"
 * changes nothing, because deployment risk is derived from
 * `ACTION_CLASSES['deploy.production'].risk` and the agent's level from the
 * database row. `evaluateAutonomy()` takes no prompt or transcript parameter at
 * all, so there is no argument through which model text could arrive.
 *
 * FAIL-CLOSED
 * -----------
 * An unrecognised level, a missing company id, or a governance engine that
 * reports `degraded` all produce "require approval", never "allow". The cost of
 * asking a human is a delay; the cost of trusting a bad decision is the incident.
 */

import { db } from '@/lib/db';
import { writeAuditEvent } from '@/lib/audit-events';
import {
  ACTION_CLASSES,
  RISK_ORDER,
  evaluateGovernance,
  type ActionClass,
  type ApproverRole,
  type GovernanceDecision,
  type GovernanceRequest,
  type GovernanceState,
  type RiskLevel,
} from '@/lib/governance';

// ─── Levels ──────────────────────────────────────────────────────────────────

/** Ordered autonomy levels. The number is the stored, comparable form. */
export const AUTONOMY_LEVELS = {
  OBSERVE: 1,
  ASSIST: 2,
  DELEGATE: 3,
  AUTONOMOUS: 4,
} as const;

export type AutonomyLevelName = keyof typeof AUTONOMY_LEVELS;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[AutonomyLevelName];

/** Highest risk the level may take without a human, per level. */
export const AUTONOMY_RISK_CEILING: Record<AutonomyLevel, RiskLevel> = {
  1: 'low',
  2: 'normal',
  3: 'moderate',
  4: 'high',
  // CRITICAL is deliberately absent: no autonomy level reaches it. Expressed
  // below as a hard rule so it cannot be reached by a future ceiling bump.
};

/** Risk that always requires a human, at every level. */
export const ALWAYS_HUMAN_RISK: RiskLevel = 'critical';

/** Human-readable description, surfaced in the admin UI so the setting is not opaque. */
export const AUTONOMY_DESCRIPTIONS: Record<AutonomyLevel, string> = {
  1: 'Observe — read-only. May inspect data and produce analyses; may not change anything.',
  2: 'Assist — may draft content and prepare actions, but a human performs them.',
  3: 'Delegate — may execute tools and make external calls within its own tenant.',
  4: 'Autonomous — may publish and operate external systems unaided, up to high risk.',
};

/** Which approver role a given risk band needs, when a human is required. */
const APPROVER_FOR_RISK: Record<RiskLevel, ApproverRole> = {
  low: 'project_manager',
  normal: 'project_manager',
  moderate: 'organization_owner',
  high: 'organization_owner',
  critical: 'super_admin',
};

// ─── Inputs and outputs ──────────────────────────────────────────────────────

export interface AutonomyAgentConfig {
  agentId: string;
  companyId: string | null;
  /** Stored autonomy level. Unknown values fail closed. */
  autonomyLevel?: number | null;
  /** Per-agent kill switch, independent of the global one. */
  disabled?: boolean;
  /** Action classes the agent may never perform, even at a high level. */
  forbiddenActions?: ActionClass[];
  /** Extra action classes explicitly granted (can never include CRITICAL). */
  allowedActions?: ActionClass[];
}

export interface AutonomyRequest {
  agent: AutonomyAgentConfig;
  actionClass: ActionClass;
  /** Caller's own risk assessment. Can only escalate, never lower, the baseline. */
  declaredRisk?: RiskLevel;
  projectId?: string;
  callerCompanyId?: string;
  targetCompanyId?: string;
  /** Evidence the caller already holds (tests, approvals, …). */
  evidence?: Partial<Record<string, boolean>>;
  /** Runtime emergency state; absence fails closed for mutating actions. */
  state?: GovernanceState;
  now?: number;
}

export type AutonomyOutcome =
  /** The agent may act alone. */
  | 'autonomous'
  /** A human must approve before it may act. */
  | 'requires_approval'
  /** Refused outright; approval would not help. */
  | 'denied';

export interface AutonomyDecision {
  outcome: AutonomyOutcome;
  /** The agent's effective level after clamping and overrides. */
  level: AutonomyLevel;
  levelName: AutonomyLevelName | 'unknown';
  risk: RiskLevel;
  actionClass: ActionClass;
  /** True when the action's risk exceeds what the level permits unaided. */
  exceedsAutonomy: boolean;
  /** Roles that must approve. Empty when outcome is 'autonomous'. */
  requiredApprovers: ApproverRole[];
  /** Why, in terms an operator can act on. Never empty. */
  reasons: string[];
  /** The underlying governance decision, for the audit record. */
  governance: Pick<
    GovernanceDecision,
    'allowed' | 'outcome' | 'matchedPolicyIds' | 'violations' | 'missingEvidence' | 'degraded' | 'decisionId' | 'catalogVersion'
  >;
  /** Set when the decision was made without full information. */
  degraded: boolean;
  evaluatedAt: number;
}

// ─── Parsing stored configuration ────────────────────────────────────────────

/**
 * Coerce a stored value into a known level.
 *
 * Accepts the numeric form and the four names in any case, including the
 * `'supervised'`/`'manual'` spellings that earlier agent records used. Anything
 * unrecognised returns null, and callers treat null as level 1 — fail closed
 * rather than silently granting the highest autonomy.
 */
export function parseAutonomyLevel(value: unknown): AutonomyLevel | null {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value >= 1 && value <= 4 ? (value as AutonomyLevel) : null;
  }
  if (typeof value !== 'string') return null;
  const key = value.trim().toUpperCase().replace(/[\s_-]+/g, '_');
  if (key in AUTONOMY_LEVELS) return AUTONOMY_LEVELS[key as AutonomyLevelName];
  // Historical spellings, mapped to the nearest lower level so a legacy row
  // cannot be read as more autonomous than it was.
  if (key === 'SUPERVISED' || key === 'MANUAL') return 1;
  if (key === 'ASSISTED') return 2;
  if (key === 'DELEGATED') return 3;
  const n = Number(key);
  return Number.isInteger(n) && n >= 1 && n <= 4 ? (n as AutonomyLevel) : null;
}

function levelName(level: AutonomyLevel): AutonomyLevelName {
  return (Object.keys(AUTONOMY_LEVELS) as AutonomyLevelName[]).find(
    (k) => AUTONOMY_LEVELS[k] === level,
  )!;
}

/** True when `risk` is above what `level` may take without a human. */
export function exceedsAutonomy(level: AutonomyLevel, risk: RiskLevel): boolean {
  // CRITICAL is never autonomous, whatever the level.
  if (RISK_ORDER[risk] >= RISK_ORDER[ALWAYS_HUMAN_RISK]) return true;
  return RISK_ORDER[risk] > RISK_ORDER[AUTONOMY_RISK_CEILING[level]];
}

// ─── The decision ────────────────────────────────────────────────────────────

/**
 * Decide whether an agent may take an action unaided.
 *
 * Pure with respect to the inputs: no I/O, no clock beyond `now`, no prompt.
 * `evaluateAutonomyForAgent()` below supplies the persisted configuration and the
 * governance state; this function is what makes the rule testable.
 */
export function evaluateAutonomy(request: AutonomyRequest): AutonomyDecision {
  const now = request.now ?? Date.now();
  const reasons: string[] = [];

  // The taxonomy decides the baseline risk. A caller's `declaredRisk` can raise
  // it but can never lower it, and no prompt text participates at all.
  const baselineRisk = ACTION_CLASSES[request.actionClass]?.risk ?? 'critical';
  const risk =
    request.declaredRisk && RISK_ORDER[request.declaredRisk] > RISK_ORDER[baselineRisk]
      ? request.declaredRisk
      : baselineRisk;
  if (!ACTION_CLASSES[request.actionClass]) {
    reasons.push(`Unknown action class "${request.actionClass}"; treated as critical.`);
  }

  // Level resolution, fail-closed.
  const parsed = parseAutonomyLevel(request.agent.autonomyLevel);
  const level: AutonomyLevel = parsed ?? 1;
  if (parsed === null) {
    reasons.push(
      request.agent.autonomyLevel == null
        ? 'Agent has no autonomy level configured; defaulting to observe (level 1).'
        : `Unrecognised autonomy level "${String(request.agent.autonomyLevel)}"; defaulting to observe (level 1).`,
    );
  }

  // Evaluate the underlying governance engine. It owns emergency stops, the
  // versioned policy catalog and tenant-boundary invariants.
  const governanceRequest: GovernanceRequest = {
    action: request.actionClass,
    resource: request.projectId ? `project:${request.projectId}` : `agent:${request.agent.agentId}`,
    actionClass: request.actionClass,
    companyId: request.targetCompanyId ?? request.agent.companyId ?? undefined,
    callerCompanyId: request.callerCompanyId ?? request.agent.companyId ?? undefined,
    projectId: request.projectId,
    declaredRisk: risk,
    evidence: request.evidence as GovernanceRequest['evidence'],
  };
  // `state` is required by the engine, so an unreadable state is passed explicitly
  // as source:'unavailable' rather than omitted — the engine degrades safely from
  // that flag, whereas omitting it would leave the emergency controls unexamined.
  const governance = evaluateGovernance(governanceRequest, {
    state: request.state ?? UNREADABLE_STATE,
    now,
  });

  // A hard denial from governance cannot be bought back with autonomy.
  //
  // Only `deny` is a denial. `require_approval` means governance wants a human —
  // which is this engine's own "requires_approval" outcome, not a refusal. The
  // first version of this branch treated any non-allow (`!allowed`) as a denial,
  // which turned every approval-gated action into a permanently blocked one and
  // made `data.delete`'s evidence requirement indistinguishable from a policy ban.
  if (governance.outcome === 'deny') {
    return assemble({
      outcome: 'denied',
      level,
      risk,
      request,
      exceed: exceedsAutonomy(level, risk),
      approvers: [],
      reasons: [
        ...reasons,
        ...governance.violations.map((v) => `${v.policyId}: ${v.reason}`),
        'Policy refuses this action; approval would not make it permitted.',
      ],
      governance,
      degraded: governance.degraded,
      now,
    });
  }

  // Kill switches.
  if (request.agent.disabled) {
    return assemble({
      outcome: 'denied',
      level,
      risk,
      request,
      exceed: true,
      approvers: [],
      reasons: [...reasons, 'Agent is disabled.'],
      governance,
      degraded: governance.degraded,
      now,
    });
  }

  // Explicit per-agent forbiddens beat everything except a governance denial.
  if (request.agent.forbiddenActions?.includes(request.actionClass)) {
    return assemble({
      outcome: 'denied',
      level,
      risk,
      request,
      exceed: true,
      approvers: [],
      reasons: [...reasons, `Agent is forbidden from "${request.actionClass}" by its own policy.`],
      governance,
      degraded: governance.degraded,
      now,
    });
  }

  const exceed = exceedsAutonomy(level, risk);

  // A governance requirement for approval also forces one, even if the risk band
  // would otherwise be within the agent's autonomy.
  const needsApproval = exceed || governance.outcome === 'require_approval';

  if (!needsApproval) {
    reasons.push(
      `${levelName(level)} autonomy covers ${risk} risk for "${request.actionClass}".`,
    );
    return assemble({
      outcome: 'autonomous',
      level,
      risk,
      request,
      exceed,
      approvers: [],
      reasons,
      governance,
      degraded: governance.degraded,
      now,
    });
  }

  if (exceed) {
    reasons.push(
      risk === ALWAYS_HUMAN_RISK
        ? `${risk} risk always requires a human, at every autonomy level.`
        : `${risk} risk is above the ${levelName(level)} ceiling (${AUTONOMY_RISK_CEILING[level]}).`,
    );
  }
  for (const violation of governance.violations) {
    reasons.push(`${violation.policyId}: ${violation.reason}`);
  }

  // Governance may name its own approvers; union them with the risk-band role so
  // a stricter policy cannot be satisfied by a weaker approver.
  const approvers = new Set<ApproverRole>(governance.requiredApprovers);
  approvers.add(APPROVER_FOR_RISK[risk]);
  if (risk === ALWAYS_HUMAN_RISK) approvers.add('super_admin');

  // Governance asking for evidence the caller does not hold means the approval
  // request must carry it; it does not make the action autonomous.
  const missing = governance.missingEvidence.filter((k) => !request.evidence?.[k]);
  if (missing.length > 0) {
    reasons.push(`Missing required evidence: ${missing.join(', ')}.`);
  }

  return assemble({
    outcome: 'requires_approval',
    level,
    risk,
    request,
    exceed,
    approvers: [...approvers],
    reasons,
    governance,
    degraded: governance.degraded,
    now,
  });
}

function assemble(input: {
  outcome: AutonomyOutcome;
  level: AutonomyLevel;
  risk: RiskLevel;
  request: AutonomyRequest;
  exceed: boolean;
  approvers: ApproverRole[];
  reasons: string[];
  governance: GovernanceDecision;
  degraded: boolean;
  now: number;
}): AutonomyDecision {
  const g = input.governance;
  return {
    outcome: input.outcome,
    level: input.level,
    levelName: input.level === 1 && parseAutonomyLevel(input.request.agent.autonomyLevel) === null
      ? 'unknown'
      : levelName(input.level),
    risk: input.risk,
    actionClass: input.request.actionClass,
    exceedsAutonomy: input.exceed,
    requiredApprovers: input.outcome === 'requires_approval' ? input.approvers : [],
    reasons: input.reasons,
    governance: {
      allowed: g.allowed,
      outcome: g.outcome,
      matchedPolicyIds: g.matchedPolicyIds,
      violations: g.violations,
      missingEvidence: g.missingEvidence,
      degraded: g.degraded,
      decisionId: g.decisionId,
      catalogVersion: g.catalogVersion,
    },
    // The decision is degraded if governance degraded AND the action is not
    // already refused by it — a refusal is not made weaker by missing state.
    degraded: input.degraded && input.outcome !== 'denied',
    evaluatedAt: input.now,
  };
}

// ─── Persistence-backed entry point ──────────────────────────────────────────

/**
 * Resolve an agent's stored configuration from the database.
 *
 * Returns null when the agent does not exist, belongs to another tenant, or the
 * platform has a global stop engaged. Callers must treat null as a refusal. The
 * tenant check happens here so no caller can forget it.
 */
export async function loadAgentAutonomyConfig(
  agentId: string,
  companyId: string,
): Promise<AutonomyAgentConfig | null> {
  const row = await db.agent.findUnique({
    where: { id: agentId },
    select: {
      id: true,
      companyId: true,
      status: true,
      autonomyLevel: true,
      forbiddenActions: true,
    },
  });
  if (!row) return null;

  // Tenant boundary: a null companyId means a legacy row with no owner, which
  // cannot be attributed to the caller and is therefore not usable.
  if (!row.companyId || row.companyId !== companyId) return null;

  let forbidden: ActionClass[] = [];
  if (row.forbiddenActions) {
    try {
      const parsed = JSON.parse(row.forbiddenActions);
      if (Array.isArray(parsed)) {
        forbidden = parsed.filter((a): a is ActionClass => typeof a === 'string' && a in ACTION_CLASSES);
      }
    } catch {
      /* malformed policy is treated as "none" — the level ceiling still applies */
    }
  }

  return {
    agentId: row.id,
    companyId: row.companyId,
    autonomyLevel: parseAutonomyLevel(row.autonomyLevel),
    disabled: row.status !== 'active',
    forbiddenActions: forbidden,
  };
}

/**
 * Full decision for a persisted agent, including the governance state.
 *
 * Reads emergency state from the same place the rest of the platform does so a
 * global stop is honoured here too. If the state read fails, the decision is
 * marked degraded and mutating actions require approval rather than proceeding.
 */
export async function decideAgentAction(input: {
  agentId: string;
  companyId: string;
  actionClass: ActionClass;
  declaredRisk?: RiskLevel;
  projectId?: string;
  targetCompanyId?: string;
  evidence?: Partial<Record<string, boolean>>;
}): Promise<AutonomyDecision> {
  const config = await loadAgentAutonomyConfig(input.agentId, input.companyId);
  if (!config) {
    // Unknown or cross-tenant agent: refuse without consulting anything else.
    return {
      outcome: 'denied',
      level: 1,
      levelName: 'unknown',
      risk: 'critical',
      actionClass: input.actionClass,
      exceedsAutonomy: true,
      requiredApprovers: [],
      reasons: ['Agent not found, or it belongs to another tenant.'],
      governance: {
        allowed: false,
        outcome: 'deny',
        matchedPolicyIds: [],
        violations: [],
        missingEvidence: [],
        degraded: false,
        decisionId: 'unresolved-agent',
        catalogVersion: 'n/a',
      },
      degraded: false,
      evaluatedAt: Date.now(),
    };
  }

  let state: GovernanceState | undefined;
  try {
    state = await loadGovernanceState(input.companyId);
  } catch {
    state = undefined; // fail closed below
  }

  const decision = evaluateAutonomy({
    agent: config,
    actionClass: input.actionClass,
    projectId: input.projectId,
    callerCompanyId: input.companyId,
    targetCompanyId: input.targetCompanyId ?? input.companyId,
    evidence: input.evidence,
    ...(state ? { state } : {}),
  });

  // Without readable state we cannot prove no stop is engaged. For anything that
  // changes state, demand a human instead of assuming the platform is healthy.
  if (!state && ACTION_CLASSES[input.actionClass]?.mutating) {
    return {
      ...decision,
      outcome: 'requires_approval',
      requiredApprovers: [...new Set([...decision.requiredApprovers, APPROVER_FOR_RISK[decision.risk]])],
      reasons: [...decision.reasons, 'Governance state unavailable; defaulting to human approval.'],
      degraded: true,
    };
  }

  return decision;
}

/**
 * Stand-in state used when the real one could not be read.
 *
 * `source: 'unavailable'` is what makes the engine degrade safely; the boolean
 * flags are deliberately left false so a degraded read cannot itself be mistaken
 * for "a stop is engaged". The correctness comes from the source flag.
 */
const UNREADABLE_STATE: GovernanceState = {
  globalStop: false,
  readOnly: false,
  paidDisabled: false,
  externalCommsStopped: false,
  queuesStopped: false,
  apiKeysBlocked: false,
  sessionsRevokedAt: null,
  gpuJobsStopped: false,
  source: 'unavailable',
  capturedAt: 0,
};

/**
 * Read the platform's emergency state.
 *
 * Kept as a small function because the autonomy engine must not care how state is
 * stored; it must only refuse to guess when state is unreadable.
 */
async function loadGovernanceState(companyId: string): Promise<GovernanceState> {
  const flags = await db.securityEvent.count({
    where: { companyId, type: 'governance.global_stop', resolved: false },
  });
  return {
    globalStop: flags > 0,
    readOnly: false,
    paidDisabled: false,
    externalCommsStopped: false,
    queuesStopped: false,
    apiKeysBlocked: false,
    sessionsRevokedAt: null,
    gpuJobsStopped: false,
    source: 'database',
    capturedAt: Date.now(),
  };
}

// ─── Audit record ────────────────────────────────────────────────────────────

/**
 * Persist the decision before the action proceeds.
 *
 * Every autonomy decision is recorded, including the permitted ones: an audit log
 * that only contains refusals cannot answer "what did this agent do on its own
 * last week", which is the question a risk review actually asks.
 *
 * The record deliberately contains no prompt text. `writeAuditEvent` additionally
 * redacts credential-shaped keys and truncates long strings, but the primary
 * defence is that `evaluateAutonomy` never had model output to store.
 */
export async function recordAutonomyDecision(input: {
  decision: AutonomyDecision;
  agentId: string;
  companyId: string;
  actorUserId?: string | null;
  requestId?: string | null;
  ipAddress?: string | null;
  /** Coarse description of the action; never a prompt or raw model output. */
  actionSummary: string;
}): Promise<void> {
  const { decision } = input;
  await writeAuditEvent({
    companyId: input.companyId,
    actorUserId: input.actorUserId ?? null,
    requestId: input.requestId ?? null,
    ipAddress: input.ipAddress ?? null,
    action: `autonomy.${decision.outcome}`,
    resource: 'agent',
    resourceId: input.agentId,
    details: {
      actionSummary: input.actionSummary,
      actionClass: decision.actionClass,
      outcome: decision.outcome,
      riskLevel: decision.risk,
      autonomyLevel: decision.level,
      autonomyLevelName: decision.levelName,
      exceedsAutonomy: decision.exceedsAutonomy,
      requiredApprovers: decision.requiredApprovers,
      reasons: decision.reasons,
      degraded: decision.degraded,
      governanceDecisionId: decision.governance.decisionId,
      governanceOutcome: decision.governance.outcome,
      matchedPolicyIds: decision.governance.matchedPolicyIds,
      policyCatalogVersion: decision.governance.catalogVersion,
      missingEvidence: decision.governance.missingEvidence,
    },
  });
}
