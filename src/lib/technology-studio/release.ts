/**
 * Technology Innovation Studio — release candidates, gates and approvals.
 *
 * Approval is bound to the exact (commit SHA, artifact id + checksum,
 * deployment target, deployment plan hash). Any material change invalidates
 * outstanding approvals. Release itself is intentionally NOT implemented:
 * this module prepares the release candidate and approval package, then stops
 * before production deployment.
 */

import { randomUUID } from 'node:crypto';
import { db } from '@/lib/db';
import { writeAuditEvent } from '@/lib/audit-events';
import { createArtifact, getArtifact, verifyChecksum } from '@/lib/artifacts';
import {
  STUDIO_DEFAULT_LIMITS,
  STUDIO_REQUIRED_RELEASE_GATES,
  type StudioGateStatus,
} from './constants';
import {
  computeApprovalBinding,
  computePlanHash,
  evaluateReleaseReadiness,
  isApprovalBindingCurrent,
  stableStringify,
} from './lifecycle';
import { validateApprovalReview, validateCandidateInput } from './validation';
import type { StudioActor, StudioResult } from './service';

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

type StudioEvidenceArtifact = NonNullable<Awaited<ReturnType<typeof getArtifact>>>;

async function getVerifiedProjectEvidenceArtifact(
  actor: StudioActor,
  studioProjectId: string,
  artifactId: string,
): Promise<StudioEvidenceArtifact | null> {
  const [project, artifact] = await Promise.all([
    db.technologyStudioProject.findFirst({
      where: { id: studioProjectId, companyId: actor.companyId },
      select: { projectId: true },
    }),
    getArtifact(artifactId),
  ]);
  if (
    !project?.projectId ||
    !artifact ||
    artifact.companyId !== actor.companyId ||
    artifact.projectId !== project.projectId ||
    !verifyChecksum(artifact)
  ) return null;
  return artifact;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function recordEvent(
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

/**
 * Create a release candidate from an existing, checksummed Artifact. The
 * candidate is not approvable until staging is healthy and all gates pass.
 */
export async function createReleaseCandidate(
  actorInput: StudioActor,
  projectId: string,
  raw: unknown,
): Promise<StudioResult<{ id: string; version: string; planHash: string }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const project = await db.technologyStudioProject.findFirst({
    where: { id: projectId, companyId: actor.companyId },
  });
  if (!project) return fail(404, 'Studio project not found');
  if (project.status === 'archived') return fail(409, 'Archived projects cannot create release candidates');
  const parsed = validateCandidateInput(raw);
  if (!parsed.ok) return fail(400, 'Validation failed', parsed.errors);

  const count = await db.technologyStudioReleaseCandidate.count({
    where: { companyId: actor.companyId, projectId },
  });
  if (count >= STUDIO_DEFAULT_LIMITS.maxCandidatesPerProject) {
    return fail(409, 'Release candidate limit reached for this project');
  }
  const duplicate = await db.technologyStudioReleaseCandidate.findFirst({
    where: { companyId: actor.companyId, projectId, version: parsed.value.version },
    select: { id: true },
  });
  if (duplicate) return fail(409, 'A release candidate with this version already exists');

  const artifact = await getArtifact(parsed.value.artifactId);
  if (!artifact || artifact.companyId !== actor.companyId) {
    return fail(404, 'Artifact not found in this tenant');
  }
  if (!project.projectId || artifact.projectId !== project.projectId) {
    return fail(409, 'Candidate artifact must belong to this Studio project\'s generic Project record');
  }
  if (!verifyChecksum(artifact)) {
    return fail(409, 'Artifact checksum verification failed; refusing to build a release candidate');
  }

  if (project.latestCommitSha && project.latestCommitSha !== parsed.value.commitSha) {
    const priorCandidates = await db.technologyStudioReleaseCandidate.findMany({
      where: {
        companyId: actor.companyId,
        projectId,
        commitSha: { not: parsed.value.commitSha },
        status: { in: ['staging', 'awaiting_approval', 'approved'] },
      },
      select: { id: true },
    });
    for (const prior of priorCandidates) {
      await invalidateCandidateApprovals(actor, prior.id, 'commit_changed');
      await db.technologyStudioReleaseCandidate.updateMany({
        where: { id: prior.id, companyId: actor.companyId, status: { in: ['staging', 'awaiting_approval', 'approved'] } },
        data: { status: 'invalidated', invalidatedAt: new Date(), invalidationReason: 'commit_changed' },
      });
    }
  }

  const planHash = computePlanHash(parsed.value.deploymentPlan);
  const candidate = await db.technologyStudioReleaseCandidate.create({
    data: {
      id: randomUUID(),
      companyId: actor.companyId,
      projectId,
      version: parsed.value.version,
      commitSha: parsed.value.commitSha,
      artifactId: artifact.id,
      artifactChecksum: artifact.checksum,
      status: 'draft',
      stagingStatus: 'not_started',
      deploymentTarget: parsed.value.deploymentTarget,
      deploymentPlanJson: stableStringify(parsed.value.deploymentPlan),
      planHash,
      createdByUserId: actor.userId,
      gatesJson: JSON.stringify({}),
    },
  });

  await db.technologyStudioProject.update({
    where: { id: project.id },
    data: {
      latestCommitSha: parsed.value.commitSha,
      releaseStatus: 'candidate',
      currentPhase: 'release_candidate',
      status: 'verification',
    },
  });
  await recordEvent(actor, projectId, 'candidate.created', `Release candidate ${candidate.version} created`, {
    candidateId: candidate.id,
    version: candidate.version,
    commitSha: candidate.commitSha,
    artifactId: candidate.artifactId,
    artifactChecksum: candidate.artifactChecksum,
    planHash,
  });
  await writeAuditEvent({
    actorUserId: actor.userId,
    companyId: actor.companyId,
    action: 'technology_studio.candidate.create',
    resource: 'TechnologyStudioReleaseCandidate',
    resourceId: candidate.id,
    details: { projectId, version: candidate.version, commitSha: candidate.commitSha, artifactId: artifact.id },
  });
  return { ok: true, value: { id: candidate.id, version: candidate.version, planHash } };
}

/**
 * Record a staging verification result. Staging is healthy only when the
 * caller supplies an explicit health status; absence is NOT VERIFIED.
 */
export async function recordStagingResult(
  actorInput: StudioActor,
  candidateId: string,
  raw: unknown,
): Promise<StudioResult<{ id: string; stagingStatus: string }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const candidate = await db.technologyStudioReleaseCandidate.findFirst({
    where: { id: candidateId, companyId: actor.companyId },
  });
  if (!candidate) return fail(404, 'Release candidate not found');
  if (['approved', 'released'].includes(candidate.status)) {
    return fail(409, `Candidate is ${candidate.status} and cannot change staging state`);
  }

  const input = (raw ?? {}) as { status?: unknown; url?: unknown; evidence?: unknown };
  const status = input.status;
  if (status !== 'healthy' && status !== 'failed' && status !== 'not_verified' && status !== 'running') {
    return fail(400, 'status must be healthy, failed, running, or not_verified');
  }
  let stagingUrl: string | null = candidate.stagingUrl;
  if (input.url !== undefined && input.url !== null && input.url !== '') {
    if (typeof input.url !== 'string' || input.url.length > 2_000) return fail(400, 'url must be a short string');
    try {
      const parsed = new URL(input.url);
      if (parsed.protocol !== 'https:') return fail(400, 'staging url must use https');
      stagingUrl = parsed.toString();
    } catch {
      return fail(400, 'url must be a valid https URL');
    }
  }
  const evidenceInput =
    input.evidence && typeof input.evidence === 'object' && !Array.isArray(input.evidence)
      ? input.evidence as Record<string, unknown>
      : {};
  let verifiedEvidence: { id: string; checksum: string } | null = null;
  if (status === 'healthy') {
    const evidenceArtifactId = typeof evidenceInput.artifactId === 'string' ? evidenceInput.artifactId : '';
    const evidenceArtifact = evidenceArtifactId
      ? await getVerifiedProjectEvidenceArtifact(actor, candidate.projectId, evidenceArtifactId)
      : null;
    if (!evidenceArtifact) {
      return fail(400, 'Healthy staging requires an existing project-owned checksum-verified evidence artifact');
    }
    verifiedEvidence = { id: evidenceArtifact.id, checksum: evidenceArtifact.checksum };
  }

  const nextStatus = status === 'healthy'
    ? (candidate.status === 'awaiting_approval' ? candidate.status : 'staging')
    : status === 'failed'
      ? 'invalidated'
      : candidate.status;
  await db.technologyStudioReleaseCandidate.update({
    where: { id: candidate.id },
    data: {
      stagingStatus: status,
      stagingUrl,
      status: nextStatus,
      ...(status === 'failed'
        ? { invalidatedAt: new Date(), invalidationReason: 'staging_failed' }
        : {}),
    },
  });

  await db.technologyStudioGate.create({
    data: {
      id: randomUUID(),
      companyId: actor.companyId,
      projectId: candidate.projectId,
      candidateId: candidate.id,
      // Staging is its own evidence type; it must never silently satisfy the
      // separate quality gate required for release.
      gateType: 'staging',
      status: status === 'healthy' ? 'passed' : status === 'failed' ? 'failed' : 'not_verified',
      summary: `Staging ${status}`,
      evidenceJson: JSON.stringify({
        stagingUrl,
        commitSha: candidate.commitSha,
        ...(verifiedEvidence
          ? { evidenceArtifactId: verifiedEvidence.id, evidenceArtifactChecksum: verifiedEvidence.checksum, evidenceSource: 'operator_attested' }
          : {}),
      }),
    },
  });

  await invalidateCandidateApprovals(
    actor,
    candidate.id,
    status === 'failed' ? 'staging_failed' : 'staging_changed',
  );
  if (status === 'healthy') {
    await db.technologyStudioProject.update({
      where: { id: candidate.projectId },
      data: { status: 'staging', currentPhase: 'staging' },
    });
  }
  await recordEvent(actor, candidate.projectId, 'staging.updated', `Staging ${status} for ${candidate.version}`, {
    candidateId: candidate.id,
    status,
    stagingUrl,
  });
  return { ok: true, value: { id: candidate.id, stagingStatus: status } };
}

/**
 * Record an operator-attested gate result backed by a project-linked
 * checksum-verified evidence artifact. This path does not automatically
 * interpret the artifact or claim an external check was executed.
 */
export async function recordGateResult(
  actorInput: StudioActor,
  candidateId: string,
  raw: unknown,
): Promise<StudioResult<{ id: string; gateType: string; status: string }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const candidate = await db.technologyStudioReleaseCandidate.findFirst({
    where: { id: candidateId, companyId: actor.companyId },
  });
  if (!candidate) return fail(404, 'Release candidate not found');
  if (['approved', 'released'].includes(candidate.status)) {
    return fail(409, `Candidate is ${candidate.status} and cannot change gates`);
  }
  const input = (raw ?? {}) as { gateType?: unknown; status?: unknown; summary?: unknown; evidence?: unknown; commitSha?: unknown };
  if (typeof input.gateType !== 'string' || !['security', 'quality', 'tests', 'build', 'license', 'approval'].includes(input.gateType)) {
    return fail(400, 'gateType must be security, quality, tests, build, license, or approval');
  }
  if (typeof input.status !== 'string' || !['passed', 'failed', 'blocked', 'not_verified'].includes(input.status)) {
    return fail(400, 'status must be passed, failed, blocked, or not_verified');
  }
  if (input.commitSha !== undefined && input.commitSha !== candidate.commitSha) {
    return fail(409, 'Gate commitSha does not match the candidate commit; re-run verification');
  }
  const summary = typeof input.summary === 'string' && input.summary.trim() ? input.summary.trim().slice(0, 2_000) : null;
  const evidenceInput =
    input.evidence && typeof input.evidence === 'object' && !Array.isArray(input.evidence)
      ? input.evidence as Record<string, unknown>
      : {};
  let verifiedEvidence: { id: string; checksum: string } | null = null;
  if (input.status === 'passed') {
    const evidenceArtifactId = typeof evidenceInput.artifactId === 'string' ? evidenceInput.artifactId : '';
    const evidenceArtifact = evidenceArtifactId
      ? await getVerifiedProjectEvidenceArtifact(actor, candidate.projectId, evidenceArtifactId)
      : null;
    if (!evidenceArtifact) {
      return fail(400, 'A passed gate requires an existing project-owned checksum-verified evidence artifact');
    }
    verifiedEvidence = { id: evidenceArtifact.id, checksum: evidenceArtifact.checksum };
  }
  const gate = await db.technologyStudioGate.create({
    data: {
      id: randomUUID(),
      companyId: actor.companyId,
      projectId: candidate.projectId,
      candidateId: candidate.id,
      gateType: input.gateType,
      status: input.status,
      summary,
      evidenceJson: JSON.stringify({
        commitSha: candidate.commitSha,
        ...(verifiedEvidence
          ? { evidenceArtifactId: verifiedEvidence.id, evidenceArtifactChecksum: verifiedEvidence.checksum, evidenceSource: 'operator_attested' }
          : {}),
      }),
    },
  });
  await invalidateCandidateApprovals(
    actor,
    candidate.id,
    input.status === 'failed' || input.status === 'blocked' ? 'gate_failed' : 'gate_changed',
  );
  if (input.status === 'failed' || input.status === 'blocked') {
    await db.technologyStudioReleaseCandidate.update({
      where: { id: candidate.id },
      data: { status: 'invalidated', invalidatedAt: new Date(), invalidationReason: 'gate_failed' },
    });
  }
  await recordEvent(actor, candidate.projectId, 'gate.recorded', `${input.gateType} gate ${input.status}`, {
    candidateId: candidate.id,
    gateType: input.gateType,
    status: input.status,
  });
  return { ok: true, value: { id: gate.id, gateType: gate.gateType, status: gate.status } };
}

export async function getCandidateReadiness(
  actorInput: StudioActor,
  candidateId: string,
): Promise<StudioResult<{ ready: boolean; reasons: string[]; gates: Record<string, StudioGateStatus>; candidate: unknown }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const candidate = await db.technologyStudioReleaseCandidate.findFirst({
    where: { id: candidateId, companyId: actor.companyId },
  });
  if (!candidate) return fail(404, 'Release candidate not found');
  const gates = await db.technologyStudioGate.findMany({
    where: { companyId: actor.companyId, candidateId: candidate.id },
    orderBy: { checkedAt: 'asc' },
  });
  const verifiedGates = await Promise.all(gates.map(async (gate) => {
    const evidence = parseJson<{
      commitSha?: string;
      evidenceArtifactId?: string;
      evidenceArtifactChecksum?: string;
    }>(gate.evidenceJson, {});
    let status = gate.status;
    if (status === 'passed') {
      const evidenceArtifact = evidence.evidenceArtifactId
        ? await getVerifiedProjectEvidenceArtifact(actor, candidate.projectId, evidence.evidenceArtifactId)
        : null;
      if (
        !evidenceArtifact ||
        evidenceArtifact.checksum !== evidence.evidenceArtifactChecksum ||
        (gate.gateType === 'staging' && evidence.commitSha !== candidate.commitSha)
      ) {
        status = 'not_verified';
      }
    }
    return {
      gateType: gate.gateType,
      status,
      commitSha: evidence.commitSha ?? null,
    };
  }));
  const verifiedStaging = verifiedGates.some((gate) => gate.gateType === 'staging' && gate.status === 'passed');
  const effectiveStagingStatus = candidate.stagingStatus === 'healthy' && !verifiedStaging
    ? 'not_verified'
    : candidate.stagingStatus;
  const readiness = evaluateReleaseReadiness({
    status: candidate.status,
    commitSha: candidate.commitSha,
    artifactId: candidate.artifactId,
    artifactChecksum: candidate.artifactChecksum,
    stagingStatus: effectiveStagingStatus,
    deploymentTarget: candidate.deploymentTarget,
    deploymentPlanJson: candidate.deploymentPlanJson,
    planHash: candidate.planHash,
    gates: verifiedGates,
  });
  return { ok: true, value: { ...readiness, candidate } };
}

/**
 * Request Super Admin approval. The approval row and the existing `Approval`
 * row both carry the exact binding hash; review re-checks it before accepting.
 */
export async function requestReleaseApproval(
  actorInput: StudioActor,
  projectId: string,
  candidateId: string,
): Promise<StudioResult<{ id: string; approvalId: string; bindingHash: string }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const candidate = await db.technologyStudioReleaseCandidate.findFirst({
    where: { id: candidateId, companyId: actor.companyId, projectId },
  });
  if (!candidate) return fail(404, 'Release candidate not found');
  if (candidate.status === 'approved' || candidate.status === 'released') {
    return fail(409, `Candidate is already ${candidate.status}`);
  }
  if (candidate.status === 'invalidated') {
    return fail(409, 'Candidate was invalidated; create a new release candidate');
  }

  const readinessResult = await getCandidateReadiness(actor, candidate.id);
  if (!readinessResult.ok) return readinessResult;
  if (!readinessResult.value.ready) {
    return fail(409, 'Release gates are not satisfied', readinessResult.value.reasons);
  }

  const artifact = await getArtifact(candidate.artifactId);
  if (!artifact || artifact.companyId !== actor.companyId) {
    return fail(404, 'Candidate artifact no longer exists in this tenant');
  }
  if (!verifyChecksum(artifact) || artifact.checksum !== candidate.artifactChecksum) {
    await invalidateCandidateApprovals(actor, candidate.id, 'artifact_changed');
    return fail(409, 'Candidate artifact checksum changed; approval invalidated');
  }

  const bindingHash = computeApprovalBinding({
    companyId: actor.companyId,
    projectId,
    candidateId: candidate.id,
    commitSha: candidate.commitSha,
    artifactId: candidate.artifactId,
    artifactChecksum: candidate.artifactChecksum,
    deploymentTarget: candidate.deploymentTarget,
    planHash: candidate.planHash,
  });

  const existing = await db.technologyStudioApproval.findFirst({
    where: {
      companyId: actor.companyId,
      candidateId: candidate.id,
      bindingHash,
      status: 'pending',
    },
  });
  if (existing) {
    return { ok: true, value: { id: existing.id, approvalId: existing.approvalId ?? '', bindingHash } };
  }

  const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000);
  const { approval, studioApproval } = await db.$transaction(async (transaction) => {
    const approval = await transaction.approval.create({
      data: {
        type: 'deployment',
        title: `Release ${candidate.version} — ${candidate.deploymentTarget}`.slice(0, 200),
        description: `Technology Innovation Studio release candidate ${candidate.version} at commit ${candidate.commitSha}`,
        requestJson: JSON.stringify({
          studioProjectId: projectId,
          candidateId: candidate.id,
          version: candidate.version,
          commitSha: candidate.commitSha,
          artifactId: candidate.artifactId,
          artifactChecksum: candidate.artifactChecksum,
          deploymentTarget: candidate.deploymentTarget,
          planHash: candidate.planHash,
          bindingHash,
        }),
        status: 'pending',
        riskLevel: 'critical',
        requestedBy: actor.userId,
        companyId: actor.companyId,
        expiresAt,
      },
    });

    const studioApproval = await transaction.technologyStudioApproval.create({
      data: {
        id: randomUUID(),
        companyId: actor.companyId,
        projectId,
        candidateId: candidate.id,
        approvalId: approval.id,
        status: 'pending',
        commitSha: candidate.commitSha,
        artifactId: candidate.artifactId,
        artifactChecksum: candidate.artifactChecksum,
        deploymentTarget: candidate.deploymentTarget,
        deploymentPlanJson: candidate.deploymentPlanJson,
        planHash: candidate.planHash,
        bindingHash,
        requestedByUserId: actor.userId,
        expiresAt,
      },
    });

    const candidateUpdate = await transaction.technologyStudioReleaseCandidate.updateMany({
      where: { id: candidate.id, companyId: actor.companyId, status: candidate.status },
      data: { status: 'awaiting_approval' },
    });
    if (candidateUpdate.count !== 1) throw new Error('Release candidate changed while approval was being requested');
    const projectUpdate = await transaction.technologyStudioProject.updateMany({
      where: { id: projectId, companyId: actor.companyId },
      data: { status: 'awaiting_approval', currentPhase: 'approval', releaseStatus: 'awaiting_approval' },
    });
    if (projectUpdate.count !== 1) throw new Error('Studio project changed while approval was being requested');

    return { approval, studioApproval };
  });

  await recordEvent(actor, projectId, 'approval.requested', `Approval requested for ${candidate.version}`, {
    candidateId: candidate.id,
    approvalId: approval.id,
    bindingHash,
  });
  await writeAuditEvent({
    actorUserId: actor.userId,
    companyId: actor.companyId,
    action: 'technology_studio.approval.request',
    resource: 'TechnologyStudioApproval',
    resourceId: studioApproval.id,
    details: { projectId, candidateId: candidate.id, bindingHash, approvalId: approval.id },
  });

  return { ok: true, value: { id: studioApproval.id, approvalId: approval.id, bindingHash } };
}

/**
 * Authenticated Super Admin review. Approval requires an exact, current
 * binding. Any material change invalidates the request before it is reviewed.
 */
export async function reviewReleaseApproval(
  actorInput: StudioActor,
  approvalId: string,
  raw: unknown,
): Promise<StudioResult<{ id: string; status: string; deploymentExecuted: false }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const parsed = validateApprovalReview(raw);
  if (!parsed.ok) return fail(400, 'Validation failed', parsed.errors);

  const studioApproval = await db.technologyStudioApproval.findFirst({
    where: { id: approvalId, companyId: actor.companyId },
  });
  if (!studioApproval) return fail(404, 'Studio approval not found');
  if (studioApproval.status !== 'pending') {
    return fail(409, `Approval is ${studioApproval.status} and can no longer be reviewed`);
  }
  if (studioApproval.expiresAt && studioApproval.expiresAt.getTime() <= Date.now()) {
    await db.technologyStudioApproval.update({
      where: { id: studioApproval.id },
      data: { status: 'expired' },
    });
    return fail(409, 'Approval has expired');
  }

  const candidate = await db.technologyStudioReleaseCandidate.findFirst({
    where: { id: studioApproval.candidateId, companyId: actor.companyId },
  });
  if (!candidate) return fail(404, 'Release candidate not found');

  const bindingCurrent =
    isApprovalBindingCurrent({
      bindingHash: studioApproval.bindingHash,
      companyId: studioApproval.companyId,
      projectId: studioApproval.projectId,
      candidateId: studioApproval.candidateId,
      commitSha: candidate.commitSha,
      artifactId: candidate.artifactId,
      artifactChecksum: candidate.artifactChecksum,
      deploymentTarget: candidate.deploymentTarget,
      planHash: candidate.planHash,
    }) &&
    studioApproval.commitSha === candidate.commitSha &&
    studioApproval.artifactId === candidate.artifactId &&
    studioApproval.artifactChecksum === candidate.artifactChecksum &&
    studioApproval.deploymentTarget === candidate.deploymentTarget;

  if (!bindingCurrent) {
    await invalidateCandidateApprovals(actor, candidate.id, 'commit_changed');
    return fail(409, 'Approval binding no longer matches the candidate; invalidated');
  }

  const artifact = await getArtifact(candidate.artifactId);
  if (!artifact || artifact.companyId !== actor.companyId || !verifyChecksum(artifact) || artifact.checksum !== candidate.artifactChecksum) {
    await invalidateCandidateApprovals(actor, candidate.id, 'artifact_changed');
    return fail(409, 'Artifact changed after approval was requested; invalidated');
  }

  const readinessResult = await getCandidateReadiness(actor, candidate.id);
  if (!readinessResult.ok) return readinessResult;
  if (!readinessResult.value.ready) {
    await invalidateCandidateApprovals(actor, candidate.id, 'gate_failed');
    return fail(409, 'Release gates are no longer satisfied', readinessResult.value.reasons);
  }

  const nextStatus = parsed.value.action === 'approve' ? 'approved' : 'rejected';
  const now = new Date();
  await db.$transaction(async (transaction) => {
    const updated = await transaction.technologyStudioApproval.updateMany({
      where: { id: studioApproval.id, companyId: actor.companyId, status: 'pending' },
      data: {
        status: nextStatus,
        reviewedByUserId: actor.userId,
        reviewedAt: now,
        responseNote: parsed.value.note,
      },
    });
    if (updated.count !== 1) throw new Error('Approval is no longer pending');
    if (studioApproval.approvalId) {
      const existingApproval = await transaction.approval.updateMany({
        where: { id: studioApproval.approvalId, companyId: actor.companyId, status: 'pending' },
        data: {
          status: nextStatus,
          reviewedBy: actor.userId,
          reviewedAt: now,
          responseNote: parsed.value.note,
        },
      });
      if (existingApproval.count !== 1) throw new Error('Linked platform approval is no longer pending');
    }
    const candidateUpdate = await transaction.technologyStudioReleaseCandidate.updateMany({
      where: { id: candidate.id, companyId: actor.companyId, status: 'awaiting_approval' },
      data: { status: nextStatus },
    });
    if (candidateUpdate.count !== 1) throw new Error('Release candidate changed during approval review');
    const approved = parsed.value.action === 'approve';
    const projectUpdate = await transaction.technologyStudioProject.updateMany({
      where: { id: candidate.projectId, companyId: actor.companyId, status: 'awaiting_approval' },
      data: {
        // Approval authorizes a candidate only. The project remains distinct
        // from `released` until a future, separately reviewed deploy action.
        status: approved ? 'approved_pending_deployment' : 'blocked',
        currentPhase: approved ? 'approved_pending_deployment' : 'approval',
        releaseStatus: nextStatus,
      },
    });
    if (projectUpdate.count !== 1) throw new Error('Studio project changed during approval review');
  });

  await recordEvent(actor, candidate.projectId, `approval.${nextStatus}`, `Release ${candidate.version} ${nextStatus}`, {
    candidateId: candidate.id,
    approvalId: studioApproval.id,
    bindingHash: studioApproval.bindingHash,
  });
  await writeAuditEvent({
    actorUserId: actor.userId,
    companyId: actor.companyId,
    action: `technology_studio.approval.${nextStatus}`,
    resource: 'TechnologyStudioApproval',
    resourceId: studioApproval.id,
    details: {
      projectId: candidate.projectId,
      candidateId: candidate.id,
      bindingHash: studioApproval.bindingHash,
      // This is explicit: approval authorizes a release candidate; it does
      // not execute or claim a production deployment.
      deploymentExecuted: false,
    },
  });

  return { ok: true, value: { id: studioApproval.id, status: nextStatus, deploymentExecuted: false } };
}

async function invalidateCandidateApprovals(
  actor: StudioActor,
  candidateId: string,
  reason: string,
): Promise<void> {
  const now = new Date();
  const approvals = await db.technologyStudioApproval.findMany({
    where: { companyId: actor.companyId, candidateId, status: { in: ['pending', 'approved'] } },
  });
  for (const approval of approvals) {
    await db.technologyStudioApproval.update({
      where: { id: approval.id },
      data: { status: 'invalidated', invalidatedAt: now, invalidationReason: reason },
    });
    if (approval.approvalId) {
      await db.approval.updateMany({
        where: { id: approval.approvalId, status: 'pending' },
        data: { status: 'cancelled', reviewedAt: now },
      });
    }
  }
  if (approvals.length > 0) {
    await recordEvent(actor, approvals[0].projectId, 'approval.invalidated', `Invalidated ${approvals.length} approval(s): ${reason}`, {
      candidateId,
      reason,
      count: approvals.length,
    });
  }
}

/**
 * Reference handling currently captures the URL and operator notes only. It
 * does not fetch or automatically analyze the reference, so this record stays
 * not_verified and does not advance the engineering lifecycle.
 */
export async function recordReferenceAnalysis(
  actorInput: StudioActor,
  projectId: string,
  raw: unknown,
): Promise<StudioResult<{ runId: string; artifactId: string }>> {
  const actorCheck = requireActor(actorInput);
  if (!actorCheck.ok) return actorCheck;
  const actor = actorCheck.value;
  const project = await db.technologyStudioProject.findFirst({
    where: { id: projectId, companyId: actor.companyId },
  });
  if (!project) return fail(404, 'Studio project not found');
  if (project.mode !== 'reference') {
    return fail(409, 'Reference analysis applies only to Reference-Based Engineering projects');
  }
  if (!project.referenceUrl) return fail(409, 'Project has no reference URL');

  const input = (raw ?? {}) as { notes?: unknown; findings?: unknown };
  const notes = typeof input.notes === 'string' ? input.notes.slice(0, 20_000) : '';
  const findings =
    input.findings && typeof input.findings === 'object' && !Array.isArray(input.findings)
      ? input.findings
      : {};

  const content = [
    '# Reference Notes (automated analysis not performed)',
    '',
    `**Reference:** ${project.referenceUrl}`,
    `**Recorded:** ${new Date().toISOString()}`,
    '',
    '## Operator notes',
    '',
    notes || '_No notes supplied._',
    '',
    '## Findings',
    '',
    '```json',
    JSON.stringify(findings, null, 2),
    '```',
    '',
    'This note record does not fetch, analyze, clone, install or execute reference code.',
    'Execution of untrusted code requires a separately verified OS-isolated workspace and explicit evidence.',
  ].join('\n');

  const run = await db.technologyStudioRun.create({
    data: {
      id: randomUUID(),
      companyId: actor.companyId,
      projectId,
      runType: 'reference_analysis',
      status: 'not_verified',
      summary: 'Reference notes recorded; no automated analysis performed',
      evidenceJson: JSON.stringify({ referenceUrl: project.referenceUrl, executed: false }),
      startedAt: new Date(),
      completedAt: new Date(),
    },
  });
  const artifact = await createArtifact({
    name: `reference-notes-${project.slug}.md`,
    type: 'markdown',
    content,
    projectId: project.projectId ?? undefined,
    companyId: actor.companyId,
    createdBy: actor.userId,
    metadata: { studioProjectId: project.id, studioRunId: run.id, referenceUrl: project.referenceUrl },
  });
  await db.technologyStudioRun.update({
    where: { id: run.id },
    data: { artifactId: artifact.id },
  });
  await recordEvent(actor, projectId, 'reference_notes.recorded', 'Reference notes recorded; no automated analysis performed', {
    runId: run.id,
    artifactId: artifact.id,
    referenceUrl: project.referenceUrl,
  });
  return { ok: true, value: { runId: run.id, artifactId: artifact.id } };
}

export async function listStudioRuns(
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
  const runs = await db.technologyStudioRun.findMany({
    where: { companyId: actor.companyId, projectId },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  return { ok: true, value: runs };
}

export async function listStudioApprovals(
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
  const approvals = await db.technologyStudioApproval.findMany({
    where: { companyId: actor.companyId, projectId },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  return { ok: true, value: approvals };
}

export { STUDIO_REQUIRED_RELEASE_GATES };