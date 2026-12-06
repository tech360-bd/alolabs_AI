// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  computeApprovalBinding,
  computePlanHash,
  evaluateReleaseReadiness,
  gateStatusFromEvidence,
  isApprovalBindingCurrent,
  nextStudioPhase,
  stableStringify,
} from '@/lib/technology-studio/lifecycle';

const baseCandidate = {
  status: 'staging',
  commitSha: 'abcdef1234567890',
  artifactId: 'artifact-1',
  artifactChecksum: 'a'.repeat(64),
  stagingStatus: 'healthy',
  deploymentTarget: 'staging-eu',
  deploymentPlanJson: '{"steps":["review"],"strategy":"manual"}',
  planHash: 'b'.repeat(64),
  gates: [
    { gateType: 'build', status: 'passed', commitSha: 'abcdef1234567890' },
    { gateType: 'tests', status: 'passed', commitSha: 'abcdef1234567890' },
    { gateType: 'security', status: 'passed', commitSha: 'abcdef1234567890' },
    { gateType: 'quality', status: 'passed', commitSha: 'abcdef1234567890' },
    { gateType: 'license', status: 'passed', commitSha: 'abcdef1234567890' },
  ],
};

describe('Technology Innovation Studio lifecycle', () => {
  it('uses the same phase sequence for both modes', () => {
    expect(nextStudioPhase('intake')).toBe('reference_analysis');
    expect(nextStudioPhase('release_candidate')).toBe('approval');
    expect(nextStudioPhase('approval')).toBe('approved_pending_deployment');
    expect(nextStudioPhase('approved_pending_deployment')).toBe('released');
    expect(nextStudioPhase('released')).toBeNull();
  });

  it('treats missing execution evidence as NOT VERIFIED', () => {
    expect(gateStatusFromEvidence({})).toBe('not_verified');
    expect(gateStatusFromEvidence({ exitCode: 0 })).toBe('passed');
    expect(gateStatusFromEvidence({ exitCode: 1 })).toBe('failed');
    expect(gateStatusFromEvidence({ blocked: true })).toBe('blocked');
  });

  it('is ready only when all required gates passed for the candidate commit', () => {
    expect(evaluateReleaseReadiness(baseCandidate).ready).toBe(true);
    const missing = { ...baseCandidate, gates: baseCandidate.gates.filter((g) => g.gateType !== 'security') };
    const result = evaluateReleaseReadiness(missing);
    expect(result.ready).toBe(false);
    expect(result.gates.security).toBe('not_verified');
  });

  it('fails closed when staging is not healthy', () => {
    const result = evaluateReleaseReadiness({ ...baseCandidate, stagingStatus: 'not_verified' });
    expect(result.ready).toBe(false);
    expect(result.reasons.join(' ')).toContain('staging');
  });

  it('fails when gate evidence belongs to another commit', () => {
    const result = evaluateReleaseReadiness({
      ...baseCandidate,
      gates: baseCandidate.gates.map((gate) =>
        gate.gateType === 'build' ? { ...gate, commitSha: 'deadbeef' } : gate,
      ),
    });
    expect(result.ready).toBe(false);
    expect(result.gates.build).toBe('failed');
  });

  it('produces stable plan hashes independent of key order', () => {
    expect(computePlanHash({ a: 1, b: { c: 2, d: 3 } })).toBe(computePlanHash({ b: { d: 3, c: 2 }, a: 1 }));
    expect(stableStringify({ b: 2, a: 1 })).toBe('{"a":1,"b":2}');
  });

  it('binds approval to commit, artifact, target and plan', () => {
    const input = {
      companyId: 'company-1',
      projectId: 'project-1',
      candidateId: 'candidate-1',
      commitSha: 'abcdef1234567890',
      artifactId: 'artifact-1',
      artifactChecksum: 'a'.repeat(64),
      deploymentTarget: 'staging-eu',
      planHash: computePlanHash({ strategy: 'manual' }),
    };
    const bindingHash = computeApprovalBinding(input);
    expect(bindingHash).toMatch(/^[a-f0-9]{64}$/);
    expect(isApprovalBindingCurrent({ ...input, bindingHash })).toBe(true);
    expect(
      isApprovalBindingCurrent({ ...input, bindingHash, commitSha: 'deadbeef' }),
    ).toBe(false);
    expect(
      isApprovalBindingCurrent({ ...input, bindingHash, deploymentTarget: 'production' }),
    ).toBe(false);
    expect(
      isApprovalBindingCurrent({ ...input, bindingHash, artifactChecksum: 'c'.repeat(64) }),
    ).toBe(false);
  });

  it('rejects malformed binding hashes', () => {
    const input = {
      bindingHash: 'not-a-hash',
      companyId: 'company-1',
      projectId: 'project-1',
      candidateId: 'candidate-1',
      commitSha: 'abcdef1',
      artifactId: 'artifact-1',
      artifactChecksum: 'a'.repeat(64),
      deploymentTarget: 'staging-eu',
      planHash: 'b'.repeat(64),
    };
    expect(isApprovalBindingCurrent(input)).toBe(false);
  });
});
