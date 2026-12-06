/**
 * Technology Innovation Studio — persistence and orchestration service.
 *
 * This is the single write path for studio state. It reuses existing ALO LABS
 * records instead of duplicating them:
 *   - `Agent` / `Department` / `AIEmployeeIdentity` for workforce selection
 *   - `Project` / `Artifact` for the generic deliverable container
 *   - `AgentHarness` / `AgentSession` for isolated coding workspaces
 *   - `Approval` / `AuditEvent` for human gates and history
 *
 * Nothing here provisions agents, executes untrusted reference code on the
 * application server, or treats configured records as operational evidence.
 */

import { randomUUID } from 'node:crypto';
import { db } from '@/lib/db';
import { writeAuditEvent } from '@/lib/audit-events';
import { createArtifact, getArtifact, verifyChecksum } from '@/lib/artifacts';
import { getProject } from '@/lib/projects';
import {
  STUDIO_DEFAULT_LIMITS,
  STUDIO_REQUIRED_RELEASE_GATES,
  type StudioAssignmentStatus,
  type StudioGateStatus,
  type StudioMaterialChangeReason,
  type StudioProjectMode,
  type StudioTaskStatus,
} from './constants';
import {
  computeApprovalBinding,
  computePlanHash,
  evaluateReleaseReadiness,
  isApprovalBindingCurrent,
  stableStringify,
} from './lifecycle';
import {
  validateApprovalReview,
  validateAssignmentInput,
  validateCandidateInput,
  validateMessageInput,
  validateRunInput,
  validateRepositoryUrl,
  validateStudioProjectInput,
  validateTaskInput,
  validateTaskTransition,
  validateWorkspaceInput,
} from './validation';

export interface StudioActor {
  userId: string;
  role: string;
  companyId: string;
}

export type StudioResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string; errors?: string[] };

function fail(status: number, error: string, errors?: string[]): StudioResult<never> {
  return { ok: false, status, error, ...(errors ? { errors } : {}) };
}

function isSuperRole(role: string): boolean {
  return role === 'super_admin' || role === 'platform_super_admin';
}

/**
 * Every studio read/write is tenant-scoped. Super admins may act in the tenant
 * selected by their authenticated session (the auth layer already restricts
 * `x-company-id` to a real company for super admins). No cross-tenant query is
 * exposed by this service.
 */
function requireActor(actor: StudioActor | null): StudioResult<StudioActor> {
  if (!actor || !actor.userId || !actor.companyId) {
    return fail(403, 'Company context required');
  }
  if (!isSuperRole(actor.role)) {
    return fail(403, 'Only Super Admin roles may use Technology Innovation Studio');
  }
  return { ok: true, value: actor };
}

function audit(actor: StudioActor, action: string, resourceId: string, details: Record<string, unknown> = {}) {
  return writeAuditEvent({
    actorUserId: actor.userId,
    companyId: actor.companyId,
    action,
    resource: 'TechnologyStudioProject',
    resourceId,
    details,
  });
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function projectAccessWhere(actor: StudioActor, projectId: string) {
  return { id: projectId, companyId: actor.companyId };
}

export interface StudioProjectSummary {
  id: string;
  name: string;
  slug: string;
  mode: string;
  status: string;
  currentPhase: string;
  objective: string;
  referenceUrl: string | null;
  repositoryUrl: string | null;
  latestCommitSha: string | null;
  releaseStatus: string;
  createdAt: Date;
  updatedAt: Date;
  assignmentCount: number;
  taskCount: number;
  completedTaskCount: number;
  openTaskCount: number;
  candidateCount: number;
}

export async function createStudioProject(
  actorInput: StudioActor,
  raw: unknown,
): Promise<StudioResult<{ id: string; slug: string }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const parsed = validateStudioProjectInput(raw);
  if (!parsed.ok) return fail(400, 'Validation failed', parsed.errors);

  const existing = await db.technologyStudioProject.count({ where: { companyId: actor.companyId } });
  if (existing >= STUDIO_DEFAULT_LIMITS.maxProjectsPerTenant) {
    return fail(409, `Tenant has reached the ${STUDIO_DEFAULT_LIMITS.maxProjectsPerTenant}-project studio limit`);
  }
  const duplicate = await db.technologyStudioProject.findFirst({
    where: { companyId: actor.companyId, slug: parsed.value.slug },
    select: { id: true },
  });
  if (duplicate) return fail(409, 'A studio project with this slug already exists');

  // Create the generic Project and Studio domain record atomically so a
  // failed Studio write cannot orphan a platform project.
  const { project } = await db.$transaction(async (transaction) => {
    const genericProject = await transaction.project.create({
      data: {
        id: randomUUID(),
        name: parsed.value.name,
        objective: parsed.value.objective,
        description: parsed.value.mode === 'reference'
          ? `Reference-Based Engineering: ${parsed.value.referenceUrl}`
          : 'Original Innovation',
        companyId: actor.companyId,
        ownerId: actor.userId,
        settings: JSON.stringify({ source: 'technology-innovation-studio', mode: parsed.value.mode }),
      },
    });
    const project = await transaction.technologyStudioProject.create({
      data: {
        id: randomUUID(),
        companyId: actor.companyId,
        projectId: genericProject.id,
        name: parsed.value.name,
        slug: parsed.value.slug,
        mode: parsed.value.mode,
        objective: parsed.value.objective,
        referenceUrl: parsed.value.referenceUrl,
        referenceNotes: parsed.value.referenceNotes,
        repositoryUrl: parsed.value.repositoryUrl,
        defaultBranch: parsed.value.defaultBranch,
        status: 'draft',
        currentPhase: 'intake',
        createdByUserId: actor.userId,
      },
    });
    await transaction.technologyStudioEvent.create({
      data: {
        id: randomUUID(),
        companyId: actor.companyId,
        projectId: project.id,
        type: 'project.created',
        actorUserId: actor.userId,
        summary: `Studio project \"${project.name}\" created`,
        dataJson: JSON.stringify({ mode: project.mode, slug: project.slug }),
      },
    });
    return { project };
  });

  await audit(actor, 'technology_studio.project.create', project.id, {
    mode: project.mode,
    slug: project.slug,
  });
  return { ok: true, value: { id: project.id, slug: project.slug } };
}

export async function listStudioProjects(
  actorInput: StudioActor,
  filter: { status?: string; mode?: string } = {},
): Promise<StudioResult<StudioProjectSummary[]>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const where: Record<string, unknown> = { companyId: actor.companyId };
  if (filter.status) where.status = filter.status;
  if (filter.mode) where.mode = filter.mode;

  const projects = await db.technologyStudioProject.findMany({
    where,
    orderBy: { updatedAt: 'desc' },
    take: STUDIO_DEFAULT_LIMITS.maxProjectsPerTenant,
  });
  const ids = projects.map((project) => project.id);
  if (ids.length === 0) return { ok: true, value: [] };

  const [assignments, tasks, candidates] = await Promise.all([
    db.technologyStudioAgentAssignment.groupBy({
      by: ['projectId'],
      where: { companyId: actor.companyId, projectId: { in: ids } },
      _count: { _all: true },
    }),
    db.technologyStudioTask.groupBy({
      by: ['projectId', 'status'],
      where: { companyId: actor.companyId, projectId: { in: ids } },
      _count: { _all: true },
    }),
    db.technologyStudioReleaseCandidate.groupBy({
      by: ['projectId'],
      where: { companyId: actor.companyId, projectId: { in: ids } },
      _count: { _all: true },
    }),
  ]);

  const assignmentMap = new Map(assignments.map((row) => [row.projectId, row._count._all]));
  const candidateMap = new Map(candidates.map((row) => [row.projectId, row._count._all]));
  const taskMap = new Map<string, { total: number; completed: number; open: number }>();
  for (const row of tasks) {
    const entry = taskMap.get(row.projectId) ?? { total: 0, completed: 0, open: 0 };
    entry.total += row._count._all;
    if (row.status === 'completed') entry.completed += row._count._all;
    if (['pending', 'in_progress', 'blocked'].includes(row.status)) entry.open += row._count._all;
    taskMap.set(row.projectId, entry);
  }

  return {
    ok: true,
    value: projects.map((project) => ({
      id: project.id,
      name: project.name,
      slug: project.slug,
      mode: project.mode,
      status: project.status,
      currentPhase: project.currentPhase,
      objective: project.objective,
      referenceUrl: project.referenceUrl,
      repositoryUrl: project.repositoryUrl,
      latestCommitSha: project.latestCommitSha,
      releaseStatus: project.releaseStatus,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      assignmentCount: assignmentMap.get(project.id) ?? 0,
      taskCount: taskMap.get(project.id)?.total ?? 0,
      completedTaskCount: taskMap.get(project.id)?.completed ?? 0,
      openTaskCount: taskMap.get(project.id)?.open ?? 0,
      candidateCount: candidateMap.get(project.id) ?? 0,
    })),
  };
}

export async function getStudioProject(actorInput: StudioActor, projectId: string) {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const project = await db.technologyStudioProject.findFirst({
    where: projectAccessWhere(actor, projectId),
  });
  if (!project) return fail(404, 'Studio project not found');

  const [assignments, conversations, tasks, workspaces, runs, candidates, gates, approvals, events] = await Promise.all([
    db.technologyStudioAgentAssignment.findMany({
      where: { companyId: actor.companyId, projectId },
      orderBy: { createdAt: 'asc' },
    }),
    db.technologyStudioConversation.findMany({
      where: { companyId: actor.companyId, projectId },
      orderBy: { updatedAt: 'desc' },
      take: STUDIO_DEFAULT_LIMITS.maxConversationsPerProject,
    }),
    db.technologyStudioTask.findMany({
      where: { companyId: actor.companyId, projectId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      take: STUDIO_DEFAULT_LIMITS.maxTasksPerProject,
    }),
    db.technologyStudioWorkspace.findMany({
      where: { companyId: actor.companyId, projectId },
      orderBy: { createdAt: 'desc' },
      take: STUDIO_DEFAULT_LIMITS.maxWorkspacesPerProject,
    }),
    db.technologyStudioRun.findMany({
      where: { companyId: actor.companyId, projectId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    }),
    db.technologyStudioReleaseCandidate.findMany({
      where: { companyId: actor.companyId, projectId },
      orderBy: { createdAt: 'desc' },
      take: STUDIO_DEFAULT_LIMITS.maxCandidatesPerProject,
    }),
    db.technologyStudioGate.findMany({
      where: { companyId: actor.companyId, projectId },
      orderBy: { checkedAt: 'desc' },
      take: 200,
    }),
    db.technologyStudioApproval.findMany({
      where: { companyId: actor.companyId, projectId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    db.technologyStudioEvent.findMany({
      where: { companyId: actor.companyId, projectId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
  ]);

  // Re-validate every approval binding against the current candidate state.
  const candidateMap = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const approvalsWithValidity = approvals.map((approval) => {
    const candidate = candidateMap.get(approval.candidateId);
    const current = candidate
      ? isApprovalBindingCurrent({
          bindingHash: approval.bindingHash,
          companyId: approval.companyId,
          projectId: approval.projectId,
          candidateId: approval.candidateId,
          commitSha: candidate.commitSha,
          artifactId: candidate.artifactId,
          artifactChecksum: candidate.artifactChecksum,
          deploymentTarget: candidate.deploymentTarget,
          planHash: candidate.planHash,
        }) &&
        approval.commitSha === candidate.commitSha &&
        approval.artifactId === candidate.artifactId &&
        approval.deploymentTarget === candidate.deploymentTarget &&
        approval.artifactChecksum === candidate.artifactChecksum
      : false;
    return { ...approval, bindingCurrent: current };
  });

  const genericProject = project.projectId ? await getProject(project.projectId) : null;

  return {
    ok: true as const,
    value: {
      project,
      genericProject,
      assignments,
      conversations,
      tasks,
      workspaces,
      runs,
      candidates,
      gates,
      approvals: approvalsWithValidity,
      events,
    },
  };
}

export async function updateStudioProject(
  actorInput: StudioActor,
  projectId: string,
  raw: unknown,
): Promise<StudioResult<{ id: string }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const project = await db.technologyStudioProject.findFirst({
    where: projectAccessWhere(actor, projectId),
  });
  if (!project) return fail(404, 'Studio project not found');
  if (project.status === 'released') {
    return fail(409, 'Released projects cannot be modified; create a new release candidate instead');
  }

  const input = (raw ?? {}) as {
    name?: unknown;
    objective?: unknown;
    status?: unknown;
    currentPhase?: unknown;
    latestCommitSha?: unknown;
    referenceNotes?: unknown;
    repositoryUrl?: unknown;
  };
  const data: Record<string, unknown> = {};
  if (input.name !== undefined) {
    if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 160) {
      return fail(400, 'name must be 1-160 characters');
    }
    data.name = input.name.trim();
  }
  if (input.objective !== undefined) {
    if (typeof input.objective !== 'string' || input.objective.length > STUDIO_DEFAULT_LIMITS.maxObjectiveLength) {
      return fail(400, 'objective is too long');
    }
    data.objective = input.objective;
  }
  if (input.status !== undefined) {
    // Lifecycle statuses are written by workflow operations, never asserted
    // through a generic patch. Only an explicit block/archive action is allowed.
    const allowed = ['blocked', 'archived'];
    if (typeof input.status !== 'string' || !allowed.includes(input.status)) {
      return fail(400, `status may only be set to: ${allowed.join(', ')}`);
    }
    data.status = input.status;
    if (input.status === 'archived') data.archivedAt = new Date();
  }
  if (input.currentPhase !== undefined) {
    return fail(400, 'currentPhase is managed by workflow evidence and cannot be patched directly');
  }
  if (input.latestCommitSha !== undefined) {
    if (typeof input.latestCommitSha !== 'string' || !/^[a-f0-9]{7,64}$/i.test(input.latestCommitSha)) {
      return fail(400, 'latestCommitSha must be a hexadecimal Git object id');
    }
    data.latestCommitSha = input.latestCommitSha.toLowerCase();
  }
  if (input.referenceNotes !== undefined) {
    if (typeof input.referenceNotes !== 'string' || input.referenceNotes.length > 20_000) {
      return fail(400, 'referenceNotes is too long');
    }
    data.referenceNotes = input.referenceNotes;
  }
  if (input.repositoryUrl !== undefined) {
    const repo = validateRepositoryUrlForUpdate(input.repositoryUrl);
    if (!repo.ok) return fail(400, repo.error);
    data.repositoryUrl = repo.url || null;
  }
  if (Object.keys(data).length === 0) return fail(400, 'No supported fields to update');

  // A new commit invalidates any outstanding approval bound to a prior state.
  if (typeof data.latestCommitSha === 'string' && data.latestCommitSha !== project.latestCommitSha) {
    await invalidateProjectApprovals(actor, projectId, 'commit_changed');
    data.releaseStatus = 'invalidated';
  }

  await db.technologyStudioProject.update({ where: { id: project.id }, data });
  await recordStudioEvent(actor, projectId, 'project.updated', 'Studio project updated', { fields: Object.keys(data) });
  return { ok: true, value: { id: project.id } };
}

function validateRepositoryUrlForUpdate(raw: unknown): { ok: true; url: string } | { ok: false; error: string } {
  if (raw === null || raw === '') return { ok: true, url: '' };
  if (typeof raw !== 'string') return { ok: false, error: 'repositoryUrl must be a string' };
  return validateRepositoryUrl(raw);
}

// ─── Agent selection (reuse existing workforce) ──────────────────────────────

export interface EligibleAgent {
  id: string;
  agentId: string;
  name: string;
  slug: string;
  role: string;
  status: string;
  departmentId: string;
  departmentName: string;
  allowedSkills: string[];
  allowedTools: string[];
  employeeStatus: string | null;
  employeeTitle: string | null;
  assignable: boolean;
  assignmentStatus: StudioAssignmentStatus;
  reason: string | null;
}

/**
 * List existing tenant agents. A configured/provisioned record is not
 * operational: assignment starts at `configured` and only becomes
 * `operational` after linked execution evidence exists.
 */
export async function listEligibleAgents(actorInput: StudioActor): Promise<StudioResult<EligibleAgent[]>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;

  const agents = await db.agent.findMany({
    where: { companyId: actor.companyId },
    orderBy: [{ departmentName: 'asc' }, { name: 'asc' }],
    take: 500,
  });
  if (agents.length === 0) return { ok: true, value: [] };

  const agentIds = agents.map((agent) => agent.id);
  const [identities, executions] = await Promise.all([
    db.aIEmployeeIdentity.findMany({
      where: { companyId: actor.companyId, agentDbId: { in: agentIds } },
      select: { agentDbId: true, status: true, title: true, departmentId: true },
    }),
    db.agentExecution.findMany({
      where: {
        companyId: actor.companyId,
        assignedAgentId: { in: agentIds },
        status: 'completed',
      },
      select: { assignedAgentId: true, completedAt: true },
      orderBy: { completedAt: 'desc' },
      take: 1_000,
    }),
  ]);
  const identityMap = new Map(identities.map((identity) => [identity.agentDbId, identity]));
  const executedAgents = new Set(
    executions
      .map((execution) => execution.assignedAgentId)
      .filter((agentId): agentId is string => agentId !== null),
  );

  return {
    ok: true,
    value: agents.map((agent) => {
      const identity = identityMap.get(agent.id);
      const skills = parseJson<string[]>(agent.allowedSkills, []);
      const tools = parseJson<string[]>(agent.allowedTools, []);
      const active = agent.status === 'active';
      const departmentMatch = !identity || identity.departmentId === agent.departmentId;
      const identityUsable = !identity || ['provisioned', 'tested', 'active'].includes(identity.status);
      const assignable = active && departmentMatch && identityUsable;
      let assignmentStatus: StudioAssignmentStatus = 'configured';
      let reason: string | null = null;
      if (!active) {
        assignmentStatus = 'blocked';
        reason = `Agent status is ${agent.status}`;
      } else if (!departmentMatch) {
        assignmentStatus = 'blocked';
        reason = 'AI employee department assignment is inconsistent';
      } else if (!identityUsable) {
        assignmentStatus = 'blocked';
        reason = `AI employee identity is ${identity?.status}`;
      } else if (identity?.status === 'active' || executedAgents.has(agent.id)) {
        assignmentStatus = 'provisioned';
      }
      return {
        id: agent.id,
        agentId: agent.agentId,
        name: agent.name,
        slug: agent.slug,
        role: agent.role,
        status: agent.status,
        departmentId: agent.departmentId,
        departmentName: agent.departmentName,
        allowedSkills: skills,
        allowedTools: tools,
        employeeStatus: identity?.status ?? null,
        employeeTitle: identity?.title ?? null,
        assignable,
        assignmentStatus,
        reason,
      };
    }),
  };
}

export async function assignStudioAgent(
  actorInput: StudioActor,
  projectId: string,
  raw: unknown,
): Promise<StudioResult<{ id: string }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const project = await db.technologyStudioProject.findFirst({
    where: projectAccessWhere(actor, projectId),
  });
  if (!project) return fail(404, 'Studio project not found');
  const parsed = validateAssignmentInput(raw);
  if (!parsed.ok) return fail(400, 'Validation failed', parsed.errors);

  const count = await db.technologyStudioAgentAssignment.count({
    where: { companyId: actor.companyId, projectId },
  });
  if (count >= STUDIO_DEFAULT_LIMITS.maxAssignmentsPerProject) {
    return fail(409, `A project may have at most ${STUDIO_DEFAULT_LIMITS.maxAssignmentsPerProject} assignments`);
  }

  // Assignment references an existing Agent. It never creates one.
  const agent = await db.agent.findFirst({
    where: { id: parsed.value.agentId, companyId: actor.companyId },
    select: { id: true, name: true, status: true, departmentId: true },
  });
  if (!agent) return fail(404, 'Agent not found in this tenant');
  if (agent.status !== 'active') return fail(409, `Agent is not active (${agent.status})`);

  const identity = await db.aIEmployeeIdentity.findFirst({
    where: { companyId: actor.companyId, agentDbId: agent.id },
    select: { status: true, departmentId: true },
  });
  if (identity && identity.departmentId !== agent.departmentId) {
    return fail(409, 'AI employee department assignment is inconsistent; assignment blocked');
  }
  if (identity && ['suspended', 'retired'].includes(identity.status)) {
    return fail(409, `AI employee identity is ${identity.status}; assignment blocked`);
  }

  const existing = await db.technologyStudioAgentAssignment.findFirst({
    where: { projectId, agentId: agent.id, role: parsed.value.role },
  });
  if (existing) return fail(409, 'This agent already has that role on the project');

  const status: StudioAssignmentStatus = identity?.status === 'active' ? 'provisioned' : 'configured';
  const assignment = await db.technologyStudioAgentAssignment.create({
    data: {
      id: randomUUID(),
      companyId: actor.companyId,
      projectId,
      agentId: agent.id,
      role: parsed.value.role,
      status,
      selectionReason: parsed.value.selectionReason,
      assignedByUserId: actor.userId,
    },
  });
  await recordStudioEvent(actor, projectId, 'agent.assigned', `Assigned existing agent "${agent.name}" as ${parsed.value.role}`, {
    agentId: agent.id,
    role: parsed.value.role,
    assignmentStatus: status,
  });
  return { ok: true, value: { id: assignment.id } };
}

export async function removeStudioAssignment(
  actorInput: StudioActor,
  projectId: string,
  assignmentId: string,
): Promise<StudioResult<{ id: string }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const assignment = await db.technologyStudioAgentAssignment.findFirst({
    where: { id: assignmentId, companyId: actor.companyId, projectId },
  });
  if (!assignment) return fail(404, 'Assignment not found');
  await db.technologyStudioAgentAssignment.delete({ where: { id: assignment.id } });
  await recordStudioEvent(actor, projectId, 'agent.unassigned', 'Agent assignment removed', {
    agentId: assignment.agentId,
    role: assignment.role,
  });
  return { ok: true, value: { id: assignment.id } };
}

// ─── Conversations (agent selection and communication) ──────────────────────

export async function createStudioConversation(
  actorInput: StudioActor,
  projectId: string,
  raw: unknown,
): Promise<StudioResult<{ id: string }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const project = await db.technologyStudioProject.findFirst({
    where: projectAccessWhere(actor, projectId),
  });
  if (!project) return fail(404, 'Studio project not found');
  const input = (raw ?? {}) as { title?: unknown; agentId?: unknown };
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : 'Engineering conversation';
  if (title.length > 200) return fail(400, 'title must be at most 200 characters');

  let agentId: string | null = null;
  if (input.agentId !== undefined && input.agentId !== null && input.agentId !== '') {
    if (typeof input.agentId !== 'string') return fail(400, 'agentId must be a string');
    const assignment = await db.technologyStudioAgentAssignment.findFirst({
      where: { companyId: actor.companyId, projectId, agentId: input.agentId },
    });
    if (!assignment) return fail(409, 'Only an agent assigned to this project can join the conversation');
    agentId = input.agentId;
  }

  const count = await db.technologyStudioConversation.count({ where: { companyId: actor.companyId, projectId } });
  if (count >= STUDIO_DEFAULT_LIMITS.maxConversationsPerProject) {
    return fail(409, 'Conversation limit reached for this project');
  }

  const conversation = await db.technologyStudioConversation.create({
    data: {
      id: randomUUID(),
      companyId: actor.companyId,
      projectId,
      agentId,
      title,
      createdByUserId: actor.userId,
    },
  });
  return { ok: true, value: { id: conversation.id } };
}

export async function listStudioMessages(
  actorInput: StudioActor,
  projectId: string,
  conversationId: string,
): Promise<StudioResult<unknown[]>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const conversation = await db.technologyStudioConversation.findFirst({
    where: { id: conversationId, companyId: actor.companyId, projectId },
  });
  if (!conversation) return fail(404, 'Conversation not found');
  const messages = await db.technologyStudioMessage.findMany({
    where: { companyId: actor.companyId, conversationId },
    orderBy: { createdAt: 'asc' },
    take: STUDIO_DEFAULT_LIMITS.maxMessagesPerConversation,
  });
  return { ok: true, value: messages };
}

/**
 * Persist a user message and an honest system acknowledgement. No AI execution
 * is claimed here: the existing runtime must execute the agent and append the
 * resulting evidence. This prevents a fake "agent replied" state.
 */
export async function postStudioMessage(
  actorInput: StudioActor,
  projectId: string,
  conversationId: string,
  raw: unknown,
): Promise<StudioResult<{ userMessageId: string; systemMessageId: string }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const conversation = await db.technologyStudioConversation.findFirst({
    where: { id: conversationId, companyId: actor.companyId, projectId },
  });
  if (!conversation) return fail(404, 'Conversation not found');
  if (conversation.status !== 'active') return fail(409, 'Conversation is not active');
  const parsed = validateMessageInput(raw);
  if (!parsed.ok) return fail(400, 'Validation failed', parsed.errors);

  const count = await db.technologyStudioMessage.count({ where: { conversationId } });
  if (count >= STUDIO_DEFAULT_LIMITS.maxMessagesPerConversation) {
    return fail(409, 'Conversation message limit reached');
  }

  const { userMessage, systemMessage } = await db.$transaction(async (transaction) => {
    const userMessage = await transaction.technologyStudioMessage.create({
      data: {
        id: randomUUID(),
        companyId: actor.companyId,
        conversationId,
        role: 'user',
        authorUserId: actor.userId,
        agentId: parsed.value.agentId,
        content: parsed.value.content,
      },
    });

    // Honest no-execution acknowledgement. An operational agent response must
    // come from the existing agent runtime and carry execution evidence.
    const systemMessage = await transaction.technologyStudioMessage.create({
      data: {
        id: randomUUID(),
        companyId: actor.companyId,
        conversationId,
        role: 'system',
        agentId: parsed.value.agentId,
        content:
          'Message recorded. No AI execution is claimed by this write. Dispatch through the existing AgentOS/agent runtime to produce an execution-backed response.',
      },
    });
    await transaction.technologyStudioConversation.update({
      where: { id: conversationId },
      data: { updatedAt: new Date() },
    });
    return { userMessage, systemMessage };
  });
  return { ok: true, value: { userMessageId: userMessage.id, systemMessageId: systemMessage.id } };
}

// ─── Tasks and progress ─────────────────────────────────────────────────────

export async function createStudioTask(
  actorInput: StudioActor,
  projectId: string,
  raw: unknown,
): Promise<StudioResult<{ id: string }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const project = await db.technologyStudioProject.findFirst({
    where: projectAccessWhere(actor, projectId),
  });
  if (!project) return fail(404, 'Studio project not found');
  const parsed = validateTaskInput(raw);
  if (!parsed.ok) return fail(400, 'Validation failed', parsed.errors);

  const count = await db.technologyStudioTask.count({ where: { companyId: actor.companyId, projectId } });
  if (count >= STUDIO_DEFAULT_LIMITS.maxTasksPerProject) {
    return fail(409, 'Task limit reached for this project');
  }
  if (parsed.value.assignmentId) {
    const assignment = await db.technologyStudioAgentAssignment.findFirst({
      where: { id: parsed.value.assignmentId, companyId: actor.companyId, projectId },
    });
    if (!assignment) return fail(404, 'Assignment not found in this project');
  }

  const task = await db.technologyStudioTask.create({
    data: {
      id: randomUUID(),
      companyId: actor.companyId,
      projectId,
      assignmentId: parsed.value.assignmentId,
      phase: parsed.value.phase,
      title: parsed.value.title,
      description: parsed.value.description,
      sortOrder: parsed.value.sortOrder,
      status: 'pending',
      progress: 0,
    },
  });
  await recordStudioEvent(actor, projectId, 'task.created', `Task "${task.title}" created`, {
    taskId: task.id,
    phase: task.phase,
  });
  return { ok: true, value: { id: task.id } };
}

export async function updateStudioTask(
  actorInput: StudioActor,
  projectId: string,
  taskId: string,
  raw: unknown,
): Promise<StudioResult<{ id: string; status: string }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const task = await db.technologyStudioTask.findFirst({
    where: { id: taskId, companyId: actor.companyId, projectId },
  });
  if (!task) return fail(404, 'Task not found');
  const parsed = validateTaskTransition(raw);
  if (!parsed.ok) return fail(400, 'Validation failed', parsed.errors);

  const terminal = ['completed', 'failed', 'cancelled'].includes(task.status);
  if (terminal && parsed.value.status !== task.status) {
    return fail(409, `Task is already ${task.status} and cannot transition`);
  }

  const data: Record<string, unknown> = {
    status: parsed.value.status,
    progress: parsed.value.progress,
    blockedReason: parsed.value.blockedReason,
  };
  if (parsed.value.status === 'completed') data.completedAt = new Date();
  if (parsed.value.status === 'in_progress' && !task.completedAt) data.completedAt = null;

  await db.technologyStudioTask.update({ where: { id: task.id }, data });
  await recordStudioEvent(actor, projectId, 'task.updated', `Task "${task.title}" is ${parsed.value.status}`, {
    taskId: task.id,
    status: parsed.value.status,
    progress: parsed.value.progress,
  });
  return { ok: true, value: { id: task.id, status: parsed.value.status } };
}

export async function listStudioEvents(
  actorInput: StudioActor,
  projectId: string,
  limit = 100,
): Promise<StudioResult<unknown[]>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const project = await db.technologyStudioProject.findFirst({
    where: projectAccessWhere(actor, projectId),
    select: { id: true },
  });
  if (!project) return fail(404, 'Studio project not found');
  const events = await db.technologyStudioEvent.findMany({
    where: { companyId: actor.companyId, projectId },
    orderBy: { createdAt: 'desc' },
    take: Math.min(Math.max(limit, 1), 500),
  });
  return { ok: true, value: events };
}

// ─── Internal helpers ───────────────────────────────────────────────────────

async function recordStudioEvent(
  actor: StudioActor,
  projectId: string,
  type: string,
  summary: string,
  data: Record<string, unknown> = {},
): Promise<void> {
  await db.technologyStudioEvent.create({
    data: {
      id: randomUUID(),
      companyId: actor.companyId,
      projectId,
      type,
      actorUserId: actor.userId,
      summary: summary.slice(0, 500),
      dataJson: JSON.stringify(data),
    },
  });
}

async function invalidateProjectApprovals(
  actor: StudioActor,
  projectId: string,
  reason: StudioMaterialChangeReason,
): Promise<void> {
  const now = new Date();
  const pending = await db.technologyStudioApproval.findMany({
    where: {
      companyId: actor.companyId,
      projectId,
      status: { in: ['pending', 'approved'] },
    },
  });
  for (const approval of pending) {
    await db.technologyStudioApproval.update({
      where: { id: approval.id },
      data: {
        status: 'invalidated',
        invalidatedAt: now,
        invalidationReason: reason,
      },
    });
    if (approval.approvalId) {
      await db.approval.updateMany({
        where: { id: approval.approvalId, status: 'pending' },
        data: { status: 'cancelled', reviewedAt: now },
      });
    }
  }
  if (pending.length > 0) {
    await recordStudioEvent(actor, projectId, 'approval.invalidated', `Invalidated ${pending.length} approval(s): ${reason}`, {
      reason,
      count: pending.length,
    });
  }
}

// Re-export validation-derived types used by API routes.
export type { StudioProjectMode, StudioTaskStatus };
export { validateCandidateInput, validateRunInput, validateWorkspaceInput, validateApprovalReview, getArtifact, verifyChecksum, computePlanHash, stableStringify, evaluateReleaseReadiness, STUDIO_REQUIRED_RELEASE_GATES };