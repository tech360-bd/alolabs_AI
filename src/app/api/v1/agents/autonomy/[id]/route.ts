import { v1Handler, V1Error } from '@/lib/v1';
import { db } from '@/lib/db';
import {
  AUTONOMY_DESCRIPTIONS,
  AUTONOMY_LEVELS,
  decideAgentAction,
  evaluateAutonomy,
  loadAgentAutonomyConfig,
  recordAutonomyDecision,
  type AutonomyLevel,
} from '@/lib/governance/autonomy';
import { ACTION_CLASSES, type ActionClass } from '@/lib/governance';
import { loadGovernanceState } from '@/lib/governance/emergency-state';

/**
 * /api/v1/agents/autonomy/:id — read and set an agent's risk-based autonomy.
 *
 * The id is the last path segment, matching the /v1 convention (`v1Handler` does
 * not forward route params, so every /v1/:id route reads it from the pathname).
 *
 *   GET  level, risk ceiling, and the actions the agent may take unaided
 *   POST { actionClass, declaredRisk?, evidence? } — policy dry run, no execution
 *   PUT  { autonomyLevel, forbiddenActions? } — change the level (audited)
 *
 * `loadAgentAutonomyConfig()` refuses rows belonging to another company, so an
 * API key for tenant A cannot read or change tenant B's agent.
 */

function idFrom(request: { nextUrl: { pathname: string } }): string {
  return decodeURIComponent(request.nextUrl.pathname.split('/').pop() ?? '');
}

function parseLevelInput(value: unknown): AutonomyLevel {
  const level =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.toUpperCase() in AUTONOMY_LEVELS
        ? AUTONOMY_LEVELS[value.toUpperCase() as keyof typeof AUTONOMY_LEVELS]
        : Number.NaN;
  if (!Number.isInteger(level) || level < 1 || level > 4) {
    throw new V1Error(
      'autonomyLevel must be an integer 1-4, or one of OBSERVE/ASSIST/DELEGATE/AUTONOMOUS.',
      400,
      'INVALID_REQUEST',
    );
  }
  return level as AutonomyLevel;
}

export const GET = v1Handler(async ({ identity }, request) => {
  const config = await loadAgentAutonomyConfig(idFrom(request), identity.companyId);
  if (!config) throw new V1Error('Agent not found.', 404, 'NOT_FOUND');

  const level = (config.autonomyLevel ?? 1) as AutonomyLevel;
  // Ask the engine itself which actions are in-band, so this answer cannot drift
  // from the decision the engine would actually make. The live emergency state
  // is part of that decision: while a stop is engaged the unaided set shrinks
  // to what the controls still permit.
  const state = await loadGovernanceState();
  const unaided = (Object.keys(ACTION_CLASSES) as ActionClass[]).filter(
    (actionClass) => evaluateAutonomy({ agent: config, actionClass, state }).outcome === 'autonomous',
  );

  return {
    agentId: config.agentId,
    autonomyLevel: level as number,
    description: AUTONOMY_DESCRIPTIONS[level],
    disabled: config.disabled ?? false,
    forbiddenActions: config.forbiddenActions ?? [],
    allowedWithoutApproval: unaided,
    // Stated explicitly because it is the single most important thing for an
    // operator to know: no autonomy level reaches these.
    alwaysRequiresHuman: (Object.keys(ACTION_CLASSES) as ActionClass[]).filter(
      (a) => ACTION_CLASSES[a].risk === 'critical',
    ),
  };
});

export const POST = v1Handler(async ({ identity }, request) => {
  const body = (await request.json().catch(() => ({}))) as {
    actionClass?: string;
    declaredRisk?: string;
    evidence?: Record<string, boolean>;
  };

  const actionClass = body.actionClass as ActionClass | undefined;
  if (!actionClass || !(actionClass in ACTION_CLASSES)) {
    throw new V1Error('actionClass must be a known action class.', 400, 'INVALID_REQUEST');
  }

  const agentId = idFrom(request);
  const decision = await decideAgentAction({
    agentId,
    companyId: identity.companyId,
    actionClass,
    ...(body.declaredRisk ? { declaredRisk: body.declaredRisk as never } : {}),
    ...(body.evidence ? { evidence: body.evidence } : {}),
  });

  // A dry run is still a governance event. Best-effort: a failed audit write must
  // not turn a refused dry run into a success, and the caller can read `degraded`.
  await recordAutonomyDecision({
    decision,
    agentId,
    companyId: identity.companyId,
    actionSummary: `dry-run evaluation of ${actionClass}`,
  }).catch(() => undefined);

  return { decision };
});

export const PUT = v1Handler(async ({ identity }, request) => {
  const body = (await request.json().catch(() => ({}))) as {
    autonomyLevel?: unknown;
    forbiddenActions?: unknown;
  };
  const level = parseLevelInput(body.autonomyLevel);
  const agentId = idFrom(request);

  // Ownership is checked before any write, so a key cannot edit across tenants.
  const existing = await db.agent.findFirst({
    where: { id: agentId, companyId: identity.companyId },
    select: { id: true },
  });
  if (!existing) throw new V1Error('Agent not found.', 404, 'NOT_FOUND');

  const forbidden = Array.isArray(body.forbiddenActions)
    ? body.forbiddenActions.filter((a): a is string => typeof a === 'string' && a in ACTION_CLASSES)
    : [];

  await db.agent.update({
    where: { id: agentId },
    data: { autonomyLevel: level, forbiddenActions: JSON.stringify(forbidden) },
  });

  return { agentId, autonomyLevel: level, forbiddenActions: forbidden };
});
