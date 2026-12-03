/**
 * Technology Innovation Studio — pure, fail-closed input validation.
 *
 * No database or network access lives here so the rules are unit-testable and
 * identical for every caller. Reference URLs are checked structurally with
 * the existing SSRF policy; fetching a reference is a separate, explicitly
 * isolated operation.
 */

import { validateExternalUrlSyntax, SsrfError } from '@/lib/security/ssrf';
import {
  STUDIO_ASSIGNMENT_ROLES,
  STUDIO_COMMIT_SHA_PATTERN,
  STUDIO_DEFAULT_LIMITS,
  STUDIO_PROJECT_MODES,
  STUDIO_SLUG_PATTERN,
  STUDIO_TASK_STATUSES,
  STUDIO_VERSION_PATTERN,
  isStudioAssignmentRole,
  isStudioProjectMode,
  isStudioRunType,
  isStudioTaskStatus,
  slugifyStudioName,
} from './constants';

export interface StudioProjectInput {
  name: string;
  mode: string;
  objective?: string;
  referenceUrl?: string;
  referenceNotes?: string;
  repositoryUrl?: string;
  defaultBranch?: string;
  slug?: string;
}

export interface ValidatedStudioProjectInput {
  name: string;
  slug: string;
  mode: 'reference' | 'original';
  objective: string;
  referenceUrl: string | null;
  referenceNotes: string | null;
  repositoryUrl: string | null;
  defaultBranch: string;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function optionalText(value: unknown, max: number): string | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > max) return undefined;
  return trimmed;
}

/**
 * A reference repository/URL may be registered, but it is never executed by
 * the application server. Only http(s) public targets pass syntax policy.
 * Private, loopback, metadata and credential-bearing URLs fail closed.
 */
export function validateReferenceUrl(raw: unknown): { ok: true; url: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, url: '' };
  if (typeof raw !== 'string') return { ok: false, error: 'referenceUrl must be a string' };
  const trimmed = raw.trim();
  if (trimmed.length > STUDIO_DEFAULT_LIMITS.maxReferenceUrlLength) {
    return { ok: false, error: `referenceUrl must be at most ${STUDIO_DEFAULT_LIMITS.maxReferenceUrlLength} characters` };
  }
  try {
    const parsed = validateExternalUrlSyntax(trimmed, { allowHttp: false });
    // Reference sources must be explicit HTTPS. The syntax helper also allows
    // http in development; reference intake is production-safe by contract.
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: 'referenceUrl must use https' };
    }
    return { ok: true, url: parsed.toString() };
  } catch (error) {
    if (error instanceof SsrfError) {
      return { ok: false, error: `referenceUrl rejected by outbound policy: ${error.reason}` };
    }
    return { ok: false, error: 'referenceUrl must be a valid https URL' };
  }
}

export function validateRepositoryUrl(raw: unknown): { ok: true; url: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, url: '' };
  if (typeof raw !== 'string') return { ok: false, error: 'repositoryUrl must be a string' };
  const trimmed = raw.trim();
  if (trimmed.length > STUDIO_DEFAULT_LIMITS.maxReferenceUrlLength) {
    return { ok: false, error: 'repositoryUrl is too long' };
  }
  // Git SSH URLs are intentionally not accepted in this phase: no server-side
  // clone of arbitrary remotes is performed. Only HTTPS syntax is recorded.
  try {
    const parsed = validateExternalUrlSyntax(trimmed, { allowHttp: false });
    if (parsed.protocol !== 'https:') return { ok: false, error: 'repositoryUrl must use https' };
    return { ok: true, url: parsed.toString() };
  } catch (error) {
    if (error instanceof SsrfError) {
      return { ok: false, error: `repositoryUrl rejected by outbound policy: ${error.reason}` };
    }
    return { ok: false, error: 'repositoryUrl must be a valid https URL' };
  }
}

export function validateBranchName(raw: unknown): { ok: true; branch: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, branch: 'main' };
  if (typeof raw !== 'string') return { ok: false, error: 'defaultBranch must be a string' };
  const branch = raw.trim();
  if (branch.length === 0 || branch.length > 120) return { ok: false, error: 'defaultBranch must be 1-120 characters' };
  // Reject option injection and malformed refs. This mirrors the strict Git
  // ref rules needed before any future sandboxed git operation.
  const components = branch.split('/');
  if (
    branch === '@' ||
    branch.startsWith('-') ||
    branch.startsWith('/') ||
    branch.endsWith('/') ||
    branch.includes('//') ||
    branch.includes('..') ||
    branch.includes('@{') ||
    /[\x00-\x20\x7f~^:?*\[\]\\]/.test(branch) ||
    components.some((component) =>
      !component ||
      component.startsWith('.') ||
      component.endsWith('.') ||
      component.toLowerCase().endsWith('.lock'),
    )
  ) {
    return { ok: false, error: 'defaultBranch is not a valid Git branch name' };
  }
  return { ok: true, branch };
}

export function validateStudioProjectInput(raw: unknown): ValidationResult<ValidatedStudioProjectInput> {
  const input = (raw ?? {}) as Partial<StudioProjectInput>;
  const errors: string[] = [];

  const name = text(input.name, 160);
  if (!name) errors.push('name is required and must be at most 160 characters');

  if (!isStudioProjectMode(input.mode)) {
    errors.push(`mode must be one of: ${STUDIO_PROJECT_MODES.join(', ')}`);
  }

  const objective = optionalText(input.objective, STUDIO_DEFAULT_LIMITS.maxObjectiveLength);
  if (objective === undefined) errors.push(`objective must be at most ${STUDIO_DEFAULT_LIMITS.maxObjectiveLength} characters`);

  const referenceUrl = validateReferenceUrl(input.referenceUrl);
  if (!referenceUrl.ok) errors.push(referenceUrl.error);

  const referenceNotes = optionalText(input.referenceNotes, 20_000);
  if (referenceNotes === undefined) errors.push('referenceNotes must be at most 20000 characters');

  const repositoryUrl = validateRepositoryUrl(input.repositoryUrl);
  if (!repositoryUrl.ok) errors.push(repositoryUrl.error);

  const branch = validateBranchName(input.defaultBranch);
  if (!branch.ok) errors.push(branch.error);

  let slug = typeof input.slug === 'string' ? input.slug.trim() : '';
  if (!slug && name) slug = slugifyStudioName(name);
  if (!STUDIO_SLUG_PATTERN.test(slug)) {
    errors.push('slug must be 3-80 lowercase letters, digits or dashes, starting and ending alphanumeric');
  }

  // Reference-Based Engineering must name a reference. Original Innovation
  // must not be silently reclassified as reference work.
  if (input.mode === 'reference' && !referenceUrl.ok) {
    errors.push('referenceUrl is required for Reference-Based Engineering');
  } else if (input.mode === 'reference' && referenceUrl.ok && !referenceUrl.url) {
    errors.push('referenceUrl is required for Reference-Based Engineering');
  }

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      name: name!,
      slug,
      mode: input.mode as 'reference' | 'original',
      objective: objective ?? '',
      referenceUrl: referenceUrl.ok && referenceUrl.url ? referenceUrl.url : null,
      referenceNotes: referenceNotes ?? null,
      repositoryUrl: repositoryUrl.ok && repositoryUrl.url ? repositoryUrl.url : null,
      defaultBranch: branch.ok ? branch.branch : 'main',
    },
  };
}

export function validateAssignmentInput(raw: unknown): ValidationResult<{ agentId: string; role: string; selectionReason: string | null }> {
  const input = (raw ?? {}) as { agentId?: unknown; role?: unknown; selectionReason?: unknown };
  const errors: string[] = [];
  const agentId = text(input.agentId, 191);
  if (!agentId) errors.push('agentId is required');
  const role = input.role === undefined ? 'engineer' : input.role;
  if (!isStudioAssignmentRole(role)) errors.push(`role must be one of: ${STUDIO_ASSIGNMENT_ROLES.join(', ')}`);
  const reason = optionalText(input.selectionReason, 2_000);
  if (reason === undefined) errors.push('selectionReason must be at most 2000 characters');
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { agentId: agentId!, role: role as string, selectionReason: reason ?? null } };
}

export function validateMessageInput(raw: unknown): ValidationResult<{ content: string; agentId: string | null }> {
  const input = (raw ?? {}) as { content?: unknown; agentId?: unknown };
  const content = text(input.content, STUDIO_DEFAULT_LIMITS.maxMessageLength);
  if (!content) {
    return { ok: false, errors: [`content is required and must be at most ${STUDIO_DEFAULT_LIMITS.maxMessageLength} characters`] };
  }
  const agentId = optionalText(input.agentId, 191);
  if (agentId === undefined) return { ok: false, errors: ['agentId must be a string'] };
  return { ok: true, value: { content, agentId: agentId ?? null } };
}

export function validateTaskInput(raw: unknown): ValidationResult<{
  title: string;
  description: string | null;
  phase: string;
  assignmentId: string | null;
  sortOrder: number;
}> {
  const input = (raw ?? {}) as {
    title?: unknown;
    description?: unknown;
    phase?: unknown;
    assignmentId?: unknown;
    sortOrder?: unknown;
  };
  const errors: string[] = [];
  const title = text(input.title, 300);
  if (!title) errors.push('title is required and must be at most 300 characters');
  const description = optionalText(input.description, 10_000);
  if (description === undefined) errors.push('description must be at most 10000 characters');
  const phase = typeof input.phase === 'string' && input.phase.trim() ? input.phase.trim() : 'planning';
  if (phase.length > 80) errors.push('phase must be at most 80 characters');
  const assignmentId = optionalText(input.assignmentId, 191);
  if (assignmentId === undefined) errors.push('assignmentId must be a string');
  let sortOrder = 0;
  if (input.sortOrder !== undefined) {
    if (!Number.isInteger(input.sortOrder) || (input.sortOrder as number) < 0 || (input.sortOrder as number) > 100_000) {
      errors.push('sortOrder must be an integer between 0 and 100000');
    } else {
      sortOrder = input.sortOrder as number;
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { title: title!, description: description ?? null, phase, assignmentId: assignmentId ?? null, sortOrder } };
}

export function validateTaskTransition(raw: unknown): ValidationResult<{ status: string; progress: number; blockedReason: string | null }> {
  const input = (raw ?? {}) as { status?: unknown; progress?: unknown; blockedReason?: unknown };
  const errors: string[] = [];
  if (!isStudioTaskStatus(input.status)) {
    errors.push(`status must be one of: ${STUDIO_TASK_STATUSES.join(', ')}`);
  }
  let progress = 0;
  if (input.progress !== undefined) {
    if (!Number.isInteger(input.progress) || (input.progress as number) < 0 || (input.progress as number) > 100) {
      errors.push('progress must be an integer between 0 and 100');
    } else {
      progress = input.progress as number;
    }
  }
  const blockedReason = optionalText(input.blockedReason, 2_000);
  if (blockedReason === undefined) errors.push('blockedReason must be at most 2000 characters');
  if (input.status === 'blocked' && !blockedReason) errors.push('blockedReason is required when status is blocked');
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      status: input.status as string,
      progress: input.status === 'completed' ? 100 : progress,
      blockedReason: blockedReason ?? null,
    },
  };
}

export function validateWorkspaceInput(raw: unknown): ValidationResult<{
  harnessId: string;
  branchName: string;
  sandboxMode: string;
  resourceLimits: { timeoutSeconds: number; maxOutputBytes: number };
}> {
  const input = (raw ?? {}) as {
    harnessId?: unknown;
    branchName?: unknown;
    sandboxMode?: unknown;
    timeoutSeconds?: unknown;
  };
  const errors: string[] = [];
  const harnessId = text(input.harnessId, 191);
  if (!harnessId) errors.push('harnessId is required');
  const branch = validateBranchName(input.branchName ?? 'studio/workspace');
  if (!branch.ok) errors.push(branch.error);
  const sandboxMode = typeof input.sandboxMode === 'string' && input.sandboxMode.trim() ? input.sandboxMode.trim() : 'temporary_directory';
  if (sandboxMode !== 'temporary_directory') {
    errors.push('sandboxMode must be temporary_directory; process isolation is not provided by this slice');
  }
  let timeoutSeconds: number = STUDIO_DEFAULT_LIMITS.workspaceTimeoutSeconds;
  if (input.timeoutSeconds !== undefined) {
    if (!Number.isInteger(input.timeoutSeconds) || (input.timeoutSeconds as number) < 30 || (input.timeoutSeconds as number) > 3_600) {
      errors.push('timeoutSeconds must be an integer between 30 and 3600');
    } else {
      timeoutSeconds = input.timeoutSeconds as number;
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      harnessId: harnessId!,
      branchName: branch.ok ? branch.branch : 'studio/workspace',
      sandboxMode,
      resourceLimits: { timeoutSeconds, maxOutputBytes: STUDIO_DEFAULT_LIMITS.workspaceMaxOutputBytes },
    },
  };
}

export function validateRunInput(raw: unknown): ValidationResult<{
  runType: string;
  workspaceId: string | null;
  command: string | null;
  commitSha: string | null;
}> {
  const input = (raw ?? {}) as { runType?: unknown; workspaceId?: unknown; command?: unknown; commitSha?: unknown };
  const errors: string[] = [];
  if (!isStudioRunType(input.runType)) {
    errors.push('runType must be a supported Studio run type');
  }
  const workspaceId = optionalText(input.workspaceId, 191);
  if (workspaceId === undefined) errors.push('workspaceId must be a string');
  let command: string | null = null;
  if (input.command !== undefined && input.command !== null && input.command !== '') {
    errors.push('command is not accepted; select a server-owned verification step');
  }
  let commitSha: string | null = null;
  if (input.commitSha !== undefined && input.commitSha !== null && input.commitSha !== '') {
    if (typeof input.commitSha !== 'string' || !STUDIO_COMMIT_SHA_PATTERN.test(input.commitSha.trim())) {
      errors.push('commitSha must be a 7-64 character hexadecimal Git object id');
    } else {
      commitSha = input.commitSha.trim().toLowerCase();
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      runType: (input.runType as string).trim(),
      workspaceId: workspaceId ?? null,
      command,
      commitSha,
    },
  };
}

export function validateCandidateInput(raw: unknown): ValidationResult<{
  version: string;
  commitSha: string;
  artifactId: string;
  deploymentTarget: string;
  deploymentPlan: Record<string, unknown>;
}> {
  const input = (raw ?? {}) as {
    version?: unknown;
    commitSha?: unknown;
    artifactId?: unknown;
    deploymentTarget?: unknown;
    deploymentPlan?: unknown;
  };
  const errors: string[] = [];
  const version = text(input.version, 64);
  if (!version || !STUDIO_VERSION_PATTERN.test(version)) {
    errors.push('version is required and must be 1-64 characters of letters, digits, dot, underscore, plus or dash');
  }
  const commitSha = text(input.commitSha, 64);
  if (!commitSha || !STUDIO_COMMIT_SHA_PATTERN.test(commitSha)) {
    errors.push('commitSha must be a 7-64 character hexadecimal Git object id');
  }
  const artifactId = text(input.artifactId, 191);
  if (!artifactId) errors.push('artifactId is required');
  const deploymentTarget = text(input.deploymentTarget, 300);
  if (!deploymentTarget) errors.push('deploymentTarget is required and must be at most 300 characters');
  let deploymentPlan: Record<string, unknown> = {};
  if (input.deploymentPlan !== undefined) {
    if (input.deploymentPlan === null || typeof input.deploymentPlan !== 'object' || Array.isArray(input.deploymentPlan)) {
      errors.push('deploymentPlan must be a JSON object');
    } else {
      const serialized = JSON.stringify(input.deploymentPlan);
      if (serialized.length > 50_000) errors.push('deploymentPlan must be at most 50000 characters');
      else deploymentPlan = input.deploymentPlan as Record<string, unknown>;
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      version: version!,
      commitSha: commitSha!.toLowerCase(),
      artifactId: artifactId!,
      deploymentTarget: deploymentTarget!,
      deploymentPlan,
    },
  };
}

export function validateApprovalReview(raw: unknown): ValidationResult<{ action: 'approve' | 'reject'; note: string | null }> {
  const input = (raw ?? {}) as { action?: unknown; note?: unknown };
  if (input.action !== 'approve' && input.action !== 'reject') {
    return { ok: false, errors: ['action must be approve or reject'] };
  }
  const note = optionalText(input.note, 2_000);
  if (note === undefined) return { ok: false, errors: ['note must be at most 2000 characters'] };
  return { ok: true, value: { action: input.action, note: note ?? null } };
}