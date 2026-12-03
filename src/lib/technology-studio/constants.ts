/**
 * Technology Innovation Studio — shared vocabulary and lifecycle rules.
 *
 * The studio is an additive capability inside ALO LABS. It has no workforce,
 * AgentOS, AI gateway, approval store or dashboard of its own: agents are
 * existing `Agent` records, runs are evidence records, and release approvals
 * are linked to the existing `Approval` model.
 *
 * Every execution claim must be backed by a persisted evidence record. A
 * configured agent, queued run or generated artifact is not proof of execution.
 */

export const STUDIO_PROJECT_MODES = ['reference', 'original'] as const;
export type StudioProjectMode = (typeof STUDIO_PROJECT_MODES)[number];

export const STUDIO_PROJECT_STATUSES = [
  'draft',
  'discovery',
  'planning',
  'in_progress',
  'verification',
  'staging',
  'awaiting_approval',
  'approved_pending_deployment',
  'released',
  'blocked',
  'archived',
] as const;
export type StudioProjectStatus = (typeof STUDIO_PROJECT_STATUSES)[number];

/**
 * One shared engineering lifecycle for both Reference-Based Engineering and
 * Original Innovation. Reference mode can record operator notes in its
 * reference-analysis phase; the current slice does not fetch or analyze source
 * code. Mode never changes verification, staging or release gates.
 */
export const STUDIO_PHASES = [
  'intake',
  'reference_analysis',
  'discovery',
  'architecture',
  'planning',
  'implementation',
  'verification',
  'staging',
  'release_candidate',
  'approval',
  'approved_pending_deployment',
  'released',
] as const;
export type StudioPhase = (typeof STUDIO_PHASES)[number];

export const STUDIO_ASSIGNMENT_ROLES = ['lead', 'engineer', 'reviewer', 'security', 'qa', 'release'] as const;
export type StudioAssignmentRole = (typeof STUDIO_ASSIGNMENT_ROLES)[number];

/**
 * Configured records are not operational evidence. An assignment only becomes
 * `operational` after a completed execution is linked to it.
 */
export const STUDIO_ASSIGNMENT_STATUSES = [
  'configured',
  'provisioned',
  'available',
  'executing',
  'operational',
  'blocked',
] as const;
export type StudioAssignmentStatus = (typeof STUDIO_ASSIGNMENT_STATUSES)[number];

export const STUDIO_TASK_STATUSES = ['pending', 'in_progress', 'blocked', 'completed', 'failed', 'cancelled'] as const;
export type StudioTaskStatus = (typeof STUDIO_TASK_STATUSES)[number];

export const STUDIO_WORKSPACE_STATUSES = ['provisioning', 'ready', 'running', 'completed', 'failed', 'destroyed'] as const;
export type StudioWorkspaceStatus = (typeof STUDIO_WORKSPACE_STATUSES)[number];

export const STUDIO_RUN_TYPES = [
  'reference_analysis',
  'git',
  'syntax',
  'build',
  'test',
  'security',
  'quality',
  'staging',
  'release',
] as const;
export type StudioRunType = (typeof STUDIO_RUN_TYPES)[number];

export const STUDIO_RUN_STATUSES = ['queued', 'running', 'passed', 'failed', 'blocked', 'not_verified'] as const;
export type StudioRunStatus = (typeof STUDIO_RUN_STATUSES)[number];

export const STUDIO_GATE_TYPES = ['security', 'quality', 'tests', 'build', 'license', 'approval', 'staging'] as const;
export type StudioGateType = (typeof STUDIO_GATE_TYPES)[number];

export const STUDIO_GATE_STATUSES = ['passed', 'failed', 'blocked', 'not_verified'] as const;
export type StudioGateStatus = (typeof STUDIO_GATE_STATUSES)[number];

export const STUDIO_CANDIDATE_STATUSES = [
  'draft',
  'staging',
  'awaiting_approval',
  'approved',
  'released',
  'invalidated',
  'rejected',
] as const;
export type StudioCandidateStatus = (typeof STUDIO_CANDIDATE_STATUSES)[number];

export const STUDIO_APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'expired', 'invalidated'] as const;
export type StudioApprovalStatus = (typeof STUDIO_APPROVAL_STATUSES)[number];

/** Material changes invalidate an approval bound to an earlier state. */
export const STUDIO_MATERIAL_CHANGE_REASONS = [
  'commit_changed',
  'artifact_changed',
  'deployment_target_changed',
  'deployment_plan_changed',
  'staging_failed',
  'staging_changed',
  'gate_failed',
  'gate_changed',
  'approval_expired',
] as const;
export type StudioMaterialChangeReason = (typeof STUDIO_MATERIAL_CHANGE_REASONS)[number];

export const STUDIO_DEFAULT_LIMITS = {
  maxProjectsPerTenant: 200,
  maxAssignmentsPerProject: 20,
  maxConversationsPerProject: 100,
  maxMessagesPerConversation: 500,
  maxTasksPerProject: 500,
  maxWorkspacesPerProject: 50,
  maxActiveWorkspacesPerProject: 3,
  maxRunsPerProject: 1_000,
  maxCandidatesPerProject: 100,
  maxReferenceUrlLength: 2_000,
  maxObjectiveLength: 10_000,
  maxMessageLength: 20_000,
  maxExecutionLogEntries: 200,
  workspaceTimeoutSeconds: 900,
  workspaceMaxOutputBytes: 1_000_000,
} as const;

/** Only these run types may produce execution evidence. */
export const STUDIO_EXECUTABLE_RUN_TYPES: readonly StudioRunType[] = [
  'git',
  'syntax',
  'build',
  'test',
  'security',
  'quality',
  'staging',
];

/** A candidate can only be released when every one of these gates passed. */
export const STUDIO_REQUIRED_RELEASE_GATES: readonly StudioGateType[] = [
  'build',
  'tests',
  'security',
  'quality',
  'license',
];

export const STUDIO_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/;
export const STUDIO_COMMIT_SHA_PATTERN = /^[a-f0-9]{7,64}$/i;
export const STUDIO_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

export function isStudioProjectMode(value: unknown): value is StudioProjectMode {
  return typeof value === 'string' && (STUDIO_PROJECT_MODES as readonly string[]).includes(value);
}

export function isStudioAssignmentRole(value: unknown): value is StudioAssignmentRole {
  return typeof value === 'string' && (STUDIO_ASSIGNMENT_ROLES as readonly string[]).includes(value);
}

export function isStudioTaskStatus(value: unknown): value is StudioTaskStatus {
  return typeof value === 'string' && (STUDIO_TASK_STATUSES as readonly string[]).includes(value);
}

export function isStudioRunType(value: unknown): value is StudioRunType {
  return typeof value === 'string' && (STUDIO_RUN_TYPES as readonly string[]).includes(value);
}

export function isStudioPhase(value: unknown): value is StudioPhase {
  return typeof value === 'string' && (STUDIO_PHASES as readonly string[]).includes(value);
}

export function slugifyStudioName(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}