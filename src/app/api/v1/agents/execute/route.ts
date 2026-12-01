import { z } from 'zod';
import { getExecutionEngine } from '@/lib/agent-runtime';
import { db } from '@/lib/db';
import { agentCompanyScope } from '@/lib/agent-access';
import { forbidden, jsonResponse, notFound, secureRoute } from '@/lib/api/secure-route';
import { decideAgentAction, recordAutonomyDecision } from '@/lib/governance/autonomy';

/**
 * V1 agent execution — authenticated, tenant-aware, validated and rate limited.
 *
 * Previously: a bare inline token check, `companyId: user.userId` (a user id
 * used as a tenant id), no tenant check on the agent lookup and a `deleteMany`
 * keyed only on the agent id. This version keeps the public v1 response shape
 * but executes under the caller's real tenant.
 */

const executeSchema = z.object({
  agentId: z.string().min(1, 'agentId is required'),
  task: z.string().min(1, 'task is required'),
  maxTokens: z.number().int().positive().max(128000).optional(),
  timeoutMs: z.number().int().positive().max(600000).optional(),
});

export const POST = secureRoute(
  {
    resource: 'agent-runtime.execute.v1',
    action: 'execute',
    scope: 'agents:execute',
    roles: ['super_admin', 'admin', 'manager', 'operator'],
    rateLimit: { limit: 60, windowMs: 60_000 },
    body: executeSchema,
    bodyStatus: 400, // unchanged from the previous contract
  },
  async (context) => {
    const { agentId, task, maxTokens, timeoutMs } = context.body;

    const agent = await db.agent.findFirst({
      where: { agentId, ...agentCompanyScope(context.companyId, 'execute') },
      select: { id: true },
    });
    if (!agent) throw notFound('Agent not found');

    // Risk-based autonomy. `agent.execute` is a moderate-risk action, so an agent
    // configured at OBSERVE or ASSIST may not perform it unaided even though the
    // caller is authorised to call this endpoint. The caller's permission and the
    // agent's autonomy are different questions: the first is "may this user invoke
    // the agent", the second is "may this agent act without its operator".
    //
    // This runs BEFORE the engine so a refused agent has no side effects. The
    // decision is recorded either way — a permitted autonomous run is exactly what
    // a risk review needs to see afterwards.
    const decision = await decideAgentAction({
      agentId: agent.id,
      companyId: context.companyId,
      actionClass: 'agent.execute',
    });

    await recordAutonomyDecision({
      decision,
      agentId: agent.id,
      companyId: context.companyId,
      actorUserId: context.principal.userId,
      requestId: context.requestId ?? null,
      actionSummary: 'agent execution requested via /v1/agents/execute',
    }).catch(() => {
      // Best-effort: a failed audit write must not turn a refusal into a success.
      // The decision is still enforced below.
    });

    if (decision.outcome !== 'autonomous') {
      // 403 rather than 500: the request is understood and refused. The body names
      // the required approver so the operator knows who to ask instead of guessing.
      throw forbidden(
        decision.outcome === 'denied'
          ? `Agent is not permitted to execute: ${decision.reasons.join('; ')}`
          : `Agent requires approval before executing (${decision.requiredApprovers.join(', ')}).`,
      );
    }

    const engine = getExecutionEngine();
    const result = await engine.execute({
      agentId,
      companyId: context.companyId,
      userId: context.principal.userId,
      task,
      maxTokens,
      timeoutMs,
    });

    return jsonResponse({ success: true, data: result }, context.requestId);
  },
);

export const DELETE = secureRoute(
  {
    resource: 'agent-runtime.execute.v1',
    action: 'delete',
    scope: 'agents:write',
    roles: ['super_admin', 'admin', 'manager', 'operator'],
    body: z.object({ agentId: z.string().min(1, 'agentId is required') }),
    bodyStatus: 400,
  },
  async (context) => {
    const { agentId } = context.body;
    const result = await db.agentRun.deleteMany({ where: { agentId, companyId: context.companyId } });
    return jsonResponse({ success: true, data: { deleted: result.count } }, context.requestId);
  },
);
