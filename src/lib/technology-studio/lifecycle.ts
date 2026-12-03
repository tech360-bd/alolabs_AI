/**
 * Technology Innovation Studio — one shared engineering lifecycle.
 *
 * Reference-Based Engineering and Original Innovation intentionally share the
 * same phases and gates. Reference mode may record operator notes but current
 * code does not fetch or automatically analyze a source; it cannot skip
 * verification, staging, release-candidate or approval controls.
 */

import {
  STUDIO_PHASES,
  STUDIO_REQUIRED_RELEASE_GATES,
  type StudioGateStatus,
  type StudioGateType,
  type StudioPhase,
} from './constants';

export interface LifecycleGateSnapshot {
  gateType: string;
  status: string;
  commitSha?: string | null;
}

export interface LifecycleCandidateSnapshot {
  status: string;
  commitSha: string;
  artifactId: string;
  artifactChecksum: string;
  stagingStatus: string;
  deploymentTarget: string;
  deploymentPlanJson: string;
  planHash: string;
  gates: LifecycleGateSnapshot[];
}

const NEXT_PHASE: Record<StudioPhase, StudioPhase | null> = {
  intake: 'reference_analysis',
  reference_analysis: 'discovery',
  discovery: 'architecture',
  architecture: 'planning',
  planning: 'implementation',
  implementation: 'verification',
  verification: 'staging',
  staging: 'release_candidate',
  release_candidate: 'approval',
  approval: 'approved_pending_deployment',
  approved_pending_deployment: 'released',
  released: null,
};

export function nextStudioPhase(phase: string): StudioPhase | null {
  return NEXT_PHASE[phase as StudioPhase] ?? null;
}

export function isTerminalPhase(phase: string): boolean {
  return phase === 'released';
}

/** Gate status is derived from evidence; absent evidence is NOT VERIFIED. */
export function gateStatusFromEvidence(input: {
  exitCode?: number | null;
  passed?: boolean;
  blocked?: boolean;
}): StudioGateStatus {
  if (input.blocked) return 'blocked';
  if (input.passed === true) return 'passed';
  if (input.passed === false) return 'failed';
  if (input.exitCode === 0) return 'passed';
  if (typeof input.exitCode === 'number') return 'failed';
  return 'not_verified';
}

/**
 * A candidate is releasable only when all required gates passed for the exact
 * candidate commit and staging is healthy. Anything else is fail-closed.
 */
export function evaluateReleaseReadiness(candidate: LifecycleCandidateSnapshot): {
  ready: boolean;
  reasons: string[];
  gates: Record<string, StudioGateStatus>;
} {
  const reasons: string[] = [];
  const gates: Record<string, StudioGateStatus> = {};
  const byType = new Map<string, LifecycleGateSnapshot>();
  for (const gate of candidate.gates) {
    // Latest gate for a type wins. The caller supplies gates in any order.
    byType.set(gate.gateType, gate);
  }

  for (const required of STUDIO_REQUIRED_RELEASE_GATES) {
    const gate = byType.get(required);
    const status = (gate?.status ?? 'not_verified') as StudioGateStatus;
    gates[required] = status;
    if (status !== 'passed') {
      reasons.push(`gate ${required} is ${status}`);
    }
    if (gate?.commitSha && gate.commitSha !== candidate.commitSha) {
      reasons.push(`gate ${required} evidence is for a different commit`);
      gates[required] = 'failed';
    }
  }

  if (candidate.stagingStatus !== 'healthy') {
    reasons.push(`staging is ${candidate.stagingStatus}`);
  }
  if (!candidate.artifactChecksum) {
    reasons.push('artifact checksum is missing');
  }
  if (!candidate.deploymentTarget.trim()) {
    reasons.push('deployment target is missing');
  }
  if (!candidate.deploymentPlanJson || candidate.deploymentPlanJson === '{}') {
    reasons.push('deployment plan is missing');
  }

  return { ready: reasons.length === 0, reasons, gates };
}

/**
 * Canonical approval binding. Any material change produces a different hash
 * and invalidates a previously approved binding.
 */
export function computeApprovalBinding(input: {
  companyId: string;
  projectId: string;
  candidateId: string;
  commitSha: string;
  artifactId: string;
  artifactChecksum: string;
  deploymentTarget: string;
  planHash: string;
}): string {
  const canonical = [
    input.companyId,
    input.projectId,
    input.candidateId,
    input.commitSha.toLowerCase(),
    input.artifactId,
    input.artifactChecksum.toLowerCase(),
    input.deploymentTarget,
    input.planHash.toLowerCase(),
  ].join('\u0000');
  return sha256Hex(canonical);
}

export function computePlanHash(deploymentPlan: unknown): string {
  return sha256Hex(stableStringify(deploymentPlan ?? {}));
}

export function isApprovalBindingCurrent(input: {
  bindingHash: string;
  companyId: string;
  projectId: string;
  candidateId: string;
  commitSha: string;
  artifactId: string;
  artifactChecksum: string;
  deploymentTarget: string;
  planHash: string;
}): boolean {
  const expected = computeApprovalBinding(input);
  return timingSafeEqualHex(expected, input.bindingHash);
}

/**
 * Deterministic JSON: object keys are sorted recursively so the same plan
 * always produces the same hash regardless of property insertion order.
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(',')}}`;
}

function sha256Hex(value: string): string {
  // Node runtime only (server module). Imported lazily to keep the module
  // testable in the node environment used by vitest.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const crypto = require('node:crypto') as typeof import('node:crypto');
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeEqualHex(a: string, b: string): boolean {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const crypto = require('node:crypto') as typeof import('node:crypto');
  if (!/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) return false;
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}