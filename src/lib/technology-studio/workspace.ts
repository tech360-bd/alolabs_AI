/**
 * Technology Innovation Studio — temporary verification workspaces and evidence.
 *
 * Safety contract:
 *  - Reference code is NEVER executed on the production application server.
 *  - Workspaces are created through existing coding-agent harness/session
 *    records and live under the existing sandbox root, never the app repo.
 *  - Commands are NOT accepted from clients. Only a server-owned allowlist of
 *    non-destructive verification steps may run, each in the isolated
 *    workspace with a scrubbed environment, timeout and output cap.
 *  - Every run persists evidence (command, exit code, output hash/summary,
 *    timestamps). Missing evidence is NOT VERIFIED, never a pass.
 */

import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { db } from '@/lib/db';
import { writeAuditEvent } from '@/lib/audit-events';
import { createArtifact } from '@/lib/artifacts';
import {
  isProtectedBranch,
  validateSandboxWorkspacePath,
} from '@/lib/coding-agents/harness-registry';
import {
  STUDIO_DEFAULT_LIMITS,
  type StudioRunStatus,
} from './constants';
import { gateStatusFromEvidence } from './lifecycle';
import { sanitizeStudioOutput } from './evidence';
import { validateRunInput, validateWorkspaceInput } from './validation';
import type { StudioActor, StudioResult } from './service';

const execFileAsync = promisify(execFile);

/** Server-owned verification steps. Client command strings are never run. */
export const STUDIO_VERIFICATION_STEPS = {
  git_status: {
    label: 'Git status',
    argv: ['git', 'status', '--porcelain=v1'],
    runType: 'git',
  },
  git_diff_check: {
    label: 'Git whitespace check',
    argv: ['git', 'diff', '--check'],
    runType: 'git',
  },
  node_syntax: {
    label: 'Node syntax check',
    argv: ['node', '--check', 'index.mjs'],
    runType: 'syntax',
  },
} as const;

export type StudioVerificationStep = keyof typeof STUDIO_VERIFICATION_STEPS;

export function isStudioVerificationStep(value: unknown): value is StudioVerificationStep {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(STUDIO_VERIFICATION_STEPS, value);
}

function fail(status: number, error: string, errors?: string[]): StudioResult<never> {
  return { ok: false, status, error, ...(errors ? { errors } : {}) };
}

function isSuperRole(role: string): boolean {
  return role === 'super_admin' || role === 'platform_super_admin';
}

function requireActor(actor: StudioActor | null): StudioResult<StudioActor> {
  if (!actor || !actor.userId || !actor.companyId) return fail(403, 'Company context required');
  if (!isSuperRole(actor.role)) return fail(403, 'Only Super Admin roles may use Technology Innovation Studio');
  return { ok: true, value: actor };
}

function sanitizedEnv(): NodeJS.ProcessEnv {
  // Do not inherit arbitrary application-process environment variables. A
  // denylist is brittle because credentials use many naming conventions.
  return {
    NODE_ENV: 'production',
    PATH: process.env.PATH ?? '',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  };
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'default';
}

async function ensurePrivateWorkspaceDirectory(target: string): Promise<void> {
  const root = path.resolve('/tmp/alo-sandboxes');
  const tenantDirectory = path.dirname(target);
  if (!target.startsWith(`${root}${path.sep}`) || path.dirname(tenantDirectory) !== root) {
    throw new Error('Workspace path is outside the expected sandbox layout');
  }
  if (typeof process.getuid !== 'function') throw new Error('Workspace runner requires a POSIX process owner check');
  const owner = process.getuid();

  await mkdir(root, { recursive: true, mode: 0o700 });
  const rootStat = await lstat(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory() || rootStat.uid !== owner) {
    throw new Error('Sandbox root is not a private directory owned by the application process');
  }
  await chmod(root, 0o700);
  if (await realpath(root) !== root) throw new Error('Sandbox root resolves through a symlink');

  await mkdir(tenantDirectory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  const tenantStat = await lstat(tenantDirectory);
  if (tenantStat.isSymbolicLink() || !tenantStat.isDirectory() || tenantStat.uid !== owner) {
    throw new Error('Tenant workspace parent is not a private directory owned by the application process');
  }
  await chmod(tenantDirectory, 0o700);
  const resolvedTenant = await realpath(tenantDirectory);
  if (!resolvedTenant.startsWith(`${root}${path.sep}`)) {
    throw new Error('Tenant workspace parent resolves outside the sandbox root');
  }

  // Exclusive mkdir: never follow or reuse an existing target/symlink.
  await mkdir(target, { mode: 0o700 });
  const targetStat = await lstat(target);
  if (targetStat.isSymbolicLink() || !targetStat.isDirectory() || targetStat.uid !== owner) {
    throw new Error('Workspace target is not a private directory owned by the application process');
  }
  await chmod(target, 0o700);
}

/**
 * Create a temporary workspace record and an existing AgentSession link. No
 * repository clone is performed; a fresh disposable directory is initialized
 * only when a bounded check starts. This is not an OS/container isolation boundary.
 */
export async function createStudioWorkspace(
  actorInput: StudioActor,
  projectId: string,
  raw: unknown,
): Promise<StudioResult<{ id: string; path: string; branchName: string }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const project = await db.technologyStudioProject.findFirst({
    where: { id: projectId, companyId: actor.companyId },
  });
  if (!project) return fail(404, 'Studio project not found');
  const parsed = validateWorkspaceInput(raw);
  if (!parsed.ok) return fail(400, 'Validation failed', parsed.errors);
  if (isProtectedBranch(parsed.value.branchName)) {
    return fail(400, `Branch "${parsed.value.branchName}" is protected; use a feature branch`);
  }

  const total = await db.technologyStudioWorkspace.count({
    where: { companyId: actor.companyId, projectId },
  });
  if (total >= STUDIO_DEFAULT_LIMITS.maxWorkspacesPerProject) {
    return fail(409, 'Workspace limit reached for this project');
  }
  const active = await db.technologyStudioWorkspace.count({
    where: {
      companyId: actor.companyId,
      projectId,
      status: { in: ['provisioning', 'ready', 'running'] },
    },
  });
  if (active >= STUDIO_DEFAULT_LIMITS.maxActiveWorkspacesPerProject) {
    return fail(409, `At most ${STUDIO_DEFAULT_LIMITS.maxActiveWorkspacesPerProject} active workspaces are allowed`);
  }

  const harness = await db.agentHarness.findFirst({
    where: {
      id: parsed.value.harnessId,
      isEnabled: true,
      OR: [{ companyId: actor.companyId }, { companyId: null }],
    },
  });
  if (!harness) return fail(404, 'Enabled coding-agent harness not found');
  if (harness.harnessType !== 'coding') return fail(409, 'Selected harness is not a coding harness');

  const sandboxRoot = path.resolve('/tmp/alo-sandboxes');
  const workspacePath = path.resolve(
    sandboxRoot,
    safeSegment(actor.companyId),
    `studio-${safeSegment(project.id)}-${randomUUID().slice(0, 8)}`,
  );
  if (!workspacePath.startsWith(`${sandboxRoot}${path.sep}`)) {
    return fail(500, 'Invalid workspace path');
  }
  const pathCheck = validateSandboxWorkspacePath(workspacePath);
  if (!pathCheck.ok) return fail(400, pathCheck.reason ?? 'Invalid workspace path');

  const { workspace } = await db.$transaction(async (transaction) => {
    const session = await transaction.agentSession.create({
      data: {
        harnessId: harness.id,
        companyId: actor.companyId,
        userId: actor.userId,
        workspacePath,
        branchName: parsed.value.branchName,
        sandboxMode: parsed.value.sandboxMode,
        status: harness.requiresApproval ? 'awaiting_approval' : 'approved',
        requiresApproval: harness.requiresApproval,
        promptSummary: `Technology Innovation Studio workspace for ${project.name}`.slice(0, 500),
      },
    });

    const workspace = await transaction.technologyStudioWorkspace.create({
      data: {
        id: randomUUID(),
        companyId: actor.companyId,
        projectId,
        agentSessionId: session.id,
        path: workspacePath,
        branchName: parsed.value.branchName,
        status: 'provisioning',
        sandboxMode: parsed.value.sandboxMode,
        resourceLimitsJson: JSON.stringify(parsed.value.resourceLimits),
        networkPolicy: 'not_enforced',
        executionLogJson: JSON.stringify([
          {
            at: new Date().toISOString(),
            event: 'workspace.registered',
            detail: 'Temporary workspace registered; no project code executed.',
          },
        ]),
        createdByUserId: actor.userId,
      },
    });

    await transaction.technologyStudioEvent.create({
      data: {
        id: randomUUID(),
        companyId: actor.companyId,
        projectId,
        type: 'workspace.created',
        actorUserId: actor.userId,
        summary: `Temporary workspace registered on ${parsed.value.branchName}`,
        dataJson: JSON.stringify({ workspaceId: workspace.id, harness: harness.slug, sandboxMode: workspace.sandboxMode }),
      },
    });
    return { workspace };
  });

  await writeAuditEvent({
    actorUserId: actor.userId,
    companyId: actor.companyId,
    action: 'technology_studio.workspace.create',
    resource: 'TechnologyStudioWorkspace',
    resourceId: workspace.id,
    details: { projectId, harness: harness.slug, branch: workspace.branchName },
  });

  return { ok: true, value: { id: workspace.id, path: workspace.path, branchName: workspace.branchName } };
}

/**
 * Execute one server-owned metadata/syntax check in a temporary directory.
 *
 * This is deliberately narrow. It initializes a disposable Git repository when
 * needed, writes an optional caller-supplied syntax fixture, and runs one fixed
 * command. It never executes the fixture or a project test suite. Network and
 * OS-level process isolation are not enforced; do not use this as an untrusted
 * code execution environment. The directory is removed in a finally block.
 */
export async function runStudioVerification(
  actorInput: StudioActor,
  projectId: string,
  raw: unknown,
): Promise<StudioResult<{ runId: string; status: StudioRunStatus; exitCode: number | null; output: string }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const project = await db.technologyStudioProject.findFirst({
    where: { id: projectId, companyId: actor.companyId },
  });
  if (!project) return fail(404, 'Studio project not found');

  const parsed = validateRunInput(raw);
  if (!parsed.ok) return fail(400, 'Validation failed', parsed.errors);

  const input = (raw ?? {}) as { step?: unknown; fixtureContent?: unknown; workspaceId?: unknown };
  if (!isStudioVerificationStep(input.step)) {
    return fail(400, `step must be one of: ${Object.keys(STUDIO_VERIFICATION_STEPS).join(', ')}`);
  }
  const step = STUDIO_VERIFICATION_STEPS[input.step];
  if (parsed.value.runType !== step.runType) {
    return fail(400, `runType must match the selected step (${step.runType})`);
  }

  const workspace = await db.technologyStudioWorkspace.findFirst({
    where: { id: parsed.value.workspaceId ?? '', companyId: actor.companyId, projectId },
  });
  if (!workspace) return fail(404, 'Workspace not found');
  if (workspace.status === 'destroyed') return fail(409, 'Workspace has been destroyed');
  if (isProtectedBranch(workspace.branchName)) {
    return fail(409, 'Protected workspace branch cannot execute');
  }

  // Reuse the existing AgentSession approval gate when the harness requires it.
  const session = workspace.agentSessionId
    ? await db.agentSession.findFirst({
        where: { id: workspace.agentSessionId, companyId: actor.companyId },
      })
    : null;
  if (session?.requiresApproval && session.status !== 'approved' && session.status !== 'running') {
    return fail(409, `Workspace session is "${session.status}" and must be approved before execution`);
  }

  const run = await db.technologyStudioRun.create({
    data: {
      id: randomUUID(),
      companyId: actor.companyId,
      projectId,
      workspaceId: workspace.id,
      runType: step.runType,
      status: 'running',
      command: step.argv.join(' '),
      summary: `Running ${step.label}`,
      startedAt: new Date(),
      evidenceJson: JSON.stringify({ step: input.step, allowlisted: true }),
    },
  });

  await db.technologyStudioWorkspace.update({
    where: { id: workspace.id },
    data: { status: 'running' },
  });
  if (session) {
    await db.agentSession.update({
      where: { id: session.id },
      data: { status: 'running' },
    });
  }

  const startedAt = Date.now();
  let workspaceDirectoryCreated = false;
  let exitCode: number | null = null;
  let output = '';
  let runStatus: StudioRunStatus = 'not_verified';
  let errorMessage: string | null = null;

  try {
    const sandboxRoot = path.resolve('/tmp/alo-sandboxes');
    const target = path.resolve(workspace.path);
    if (!target.startsWith(`${sandboxRoot}${path.sep}`)) {
      throw new Error('Workspace escapes the sandbox root');
    }
    const check = validateSandboxWorkspacePath(target);
    if (!check.ok) throw new Error(check.reason ?? 'Invalid workspace');

    await ensurePrivateWorkspaceDirectory(target);
    workspaceDirectoryCreated = true;
    const env = sanitizedEnv();
    const git = async (args: string[]) => execFileAsync('git', args, { cwd: target, env, timeout: 10_000 });

    // Initialize a disposable repository if the workspace has none. This is
    // intentionally detached from any production repository or remote.
    try {
      await git(['rev-parse', '--is-inside-work-tree']);
    } catch {
      await git(['init', '-b', 'main']);
      await git(['config', 'user.email', 'studio-sandbox@alolabs.local']);
      await git(['config', 'user.name', 'ALO Studio Sandbox']);
      await writeFile(path.join(target, 'README.md'), '# Temporary Technology Innovation Studio workspace\n', 'utf8');
      await git(['add', 'README.md']);
      await git(['commit', '-m', 'chore: temporary workspace baseline']);
      await git(['checkout', '-b', workspace.branchName]);
    }

    if (input.fixtureContent !== undefined) {
      if (typeof input.fixtureContent !== 'string' || input.fixtureContent.length > 100_000) {
        throw new Error('fixtureContent must be a string of at most 100000 characters');
      }
      const fixturePath = path.resolve(target, 'index.mjs');
      if (!fixturePath.startsWith(`${target}${path.sep}`)) throw new Error('Fixture path escapes workspace');
      await writeFile(fixturePath, input.fixtureContent, 'utf8');
    }

    const [binary, ...args] = step.argv;
    const result = await execFileAsync(binary, args, {
      cwd: target,
      env,
      timeout: STUDIO_DEFAULT_LIMITS.workspaceTimeoutSeconds * 1_000,
      maxBuffer: STUDIO_DEFAULT_LIMITS.workspaceMaxOutputBytes,
      windowsHide: true,
    });
    output = `${result.stdout ?? ''}${result.stderr ?? ''}`.slice(0, 20_000);
    exitCode = 0;
    runStatus = 'passed';
  } catch (error) {
    const err = error as { code?: number | string; stdout?: string; stderr?: string; message?: string; killed?: boolean };
    output = `${err.stdout ?? ''}${err.stderr ?? err.message ?? ''}`.slice(0, 20_000);
    if (typeof err.code === 'number') exitCode = err.code;
    errorMessage = err.killed ? 'Execution timed out or exceeded output limits' : (err.message ?? 'Execution failed');
    runStatus = exitCode === null ? 'failed' : gateStatusFromEvidence({ exitCode }) === 'passed' ? 'passed' : 'failed';
  }

  const durationMs = Date.now() - startedAt;
  output = sanitizeStudioOutput(output).slice(0, 20_000);
  const outputChecksum = sha256(output);
  const evidence = {
    step: input.step,
    allowlisted: true,
    command: step.argv.join(' '),
    exitCode,
    durationMs,
    outputChecksum,
    outputPreview: output.slice(0, 4_000),
    networkPolicy: 'not_enforced',
    childEnvironment: 'minimal_allowlist',
    sandbox: 'temporary_directory_not_os_isolated',
    referenceCodeExecutedOnAppServer: false,
  };

  try {
    const artifact = await createArtifact({
      name: `studio-${input.step}-${run.id}.log`,
      type: 'text',
      content: output || '(no output)',
      projectId: project.projectId ?? undefined,
      companyId: actor.companyId,
      createdBy: actor.userId,
      metadata: {
        studioProjectId: project.id,
        studioRunId: run.id,
        step: input.step,
        exitCode,
        outputChecksum,
        durationMs,
      },
    });

    await db.technologyStudioRun.update({
      where: { id: run.id },
      data: {
        status: runStatus,
        summary: `${step.label}: ${runStatus}${exitCode === null ? '' : ` (exit ${exitCode})`}`,
        exitCode,
        artifactId: artifact.id,
        evidenceJson: JSON.stringify(evidence),
        completedAt: new Date(),
      },
    });

    await db.technologyStudioWorkspace.update({
      where: { id: workspace.id },
      data: {
        status: runStatus === 'passed' ? 'completed' : 'failed',
        lastVerifiedAt: new Date(),
        executionLogJson: JSON.stringify([
          ...parseLog(workspace.executionLogJson),
          {
            at: new Date().toISOString(),
            event: 'verification.completed',
            step: input.step,
            status: runStatus,
            exitCode,
            runId: run.id,
          },
        ].slice(-STUDIO_DEFAULT_LIMITS.maxExecutionLogEntries)),
      },
    });
    if (session) {
      await db.agentSession.update({
        where: { id: session.id },
        data: {
          status: runStatus === 'passed' ? 'completed' : 'failed',
          endedAt: new Date(),
          diffSummaryJson: JSON.stringify({ studioRunId: run.id, step: input.step, exitCode, outputChecksum }),
        },
      });
    }

    await db.technologyStudioEvent.create({
      data: {
        id: randomUUID(),
        companyId: actor.companyId,
        projectId,
        type: `run.${runStatus}`,
        actorUserId: actor.userId,
        runId: run.id,
        summary: `${step.label} ${runStatus}${exitCode === null ? '' : ` (exit ${exitCode})`}`,
        dataJson: JSON.stringify({ step: input.step, artifactId: artifact.id, outputChecksum }),
      },
    });
    await writeAuditEvent({
      actorUserId: actor.userId,
      companyId: actor.companyId,
      action: 'technology_studio.workspace.execute',
      resource: 'TechnologyStudioRun',
      resourceId: run.id,
      details: { projectId, step: input.step, status: runStatus, exitCode, workspaceId: workspace.id },
    });

  } finally {
    // The directory is disposable; cleanup must still happen if artifact,
    // event, or audit persistence fails after the command has completed.
    if (workspaceDirectoryCreated) {
      await rm(workspace.path, { recursive: true, force: true }).catch(() => undefined);
    }
    await db.technologyStudioWorkspace.update({
      where: { id: workspace.id },
      data: { status: 'destroyed', destroyedAt: new Date() },
    }).catch(() => undefined);
  }


  return {
    ok: true,
    value: {
      runId: run.id,
      status: runStatus,
      exitCode,
      output: errorMessage ? `${sanitizeStudioOutput(errorMessage)}
${output}`.slice(0, 20_000) : output,
    },
  };
}

function parseLog(raw: string | null | undefined): unknown[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function listStudioWorkspaces(
  actorInput: StudioActor,
  projectId: string,
): Promise<StudioResult<unknown[]>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const project = await db.technologyStudioProject.findFirst({
    where: { id: projectId, companyId: actor.companyId },
    select: { id: true },
  });
  if (!project) return fail(404, 'Studio project not found');
  const workspaces = await db.technologyStudioWorkspace.findMany({
    where: { companyId: actor.companyId, projectId },
    orderBy: { createdAt: 'desc' },
    take: STUDIO_DEFAULT_LIMITS.maxWorkspacesPerProject,
  });
  return { ok: true, value: workspaces };
}