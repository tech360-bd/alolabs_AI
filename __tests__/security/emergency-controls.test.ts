// @vitest-environment node
/**
 * Emergency controls — the mutation service and its real side effects.
 *
 * Every test runs against a real SQLite database created from
 * `prisma/schema.prisma` (see `__tests__/helpers/real-db.ts`) and imports the
 * production modules: the control service, the state loader, session
 * verification, API-key authentication, the job queue, the policy engine and
 * the autonomy engine. Nothing is mocked except the clock-independent
 * boundaries the code itself owns.
 *
 * The properties under test are the ones an incident depends on:
 *   - only the platform owner can engage or lift a control;
 *   - lifting requires a recorded reason;
 *   - "revoke sessions", "block API keys", "stop queues" and "stop GPU jobs"
 *     actually do something;
 *   - every change is audited;
 *   - the policy engine and agent autonomy read the same state the console
 *     writes.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { createRealDb, seedAgent, seedCompany, type RealDb } from '../helpers/real-db';
import { createSessionToken, verifySessionToken } from '@/lib/auth';
import { sessionKey } from '@/lib/session-token';
import { authenticateV1 } from '@/lib/v1-auth';
import { QueueStoppedError, dequeue, enqueue, processQueue } from '@/lib/job-queue';
import {
  EMERGENCY_CONTROLS,
  EmergencyControlError,
  resolveEmergencyControl,
  setAllEmergencyControls,
  setEmergencyControl,
} from '@/lib/governance/emergency';
import {
  isGpuJobType,
  loadGovernanceState,
  resetGovernanceStateCache,
} from '@/lib/governance/emergency-state';
// Imported statically so the spy below replaces the very module instance the
// control service calls, not a fresh one created after `createRealDb()`.
import * as databaseTime from '@/lib/governance/database-time';
import { evaluateGovernance } from '@/lib/governance/engine';
import { decideAgentAction } from '@/lib/governance/autonomy';
import type { GovernanceRequest } from '@/lib/governance/types';

let real: RealDb;
let db: PrismaClient;

const OWNER = { userId: 'owner-1', role: 'super_admin', name: 'Platform Owner' };
const ADMIN = { userId: 'admin-1', role: 'admin', name: 'Platform Admin' };

let companyId: string;
let memberId: string;
let agentId: string;

function request(overrides: Partial<GovernanceRequest> = {}): GovernanceRequest {
  return {
    action: 'test action',
    actionClass: 'write.project',
    resource: 'project:p1',
    companyId,
    callerCompanyId: companyId,
    actor: { userId: memberId, role: 'developer', companyId },
    surface: 'customer_workspace',
    ...overrides,
  };
}

beforeAll(async () => {
  real = await createRealDb('emergency-controls');
  db = real.db;

  await db.user.create({
    data: { id: OWNER.userId, email: 'owner@alolabs.test', passwordHash: 'x', name: 'Owner', role: 'super_admin' },
  });
  await db.user.create({
    data: { id: ADMIN.userId, email: 'admin@alolabs.test', passwordHash: 'x', name: 'Admin', role: 'admin' },
  });
  memberId = 'member-1';
  await db.user.create({
    data: { id: memberId, email: 'member@alolabs.test', passwordHash: 'x', name: 'Member', role: 'admin' },
  });

  const company = await seedCompany(db, 'Emergency Co');
  companyId = company.id;
  await db.company.update({ where: { id: companyId }, data: { accountType: 'internal' } });
  await db.companyUser.create({ data: { companyId, userId: memberId, role: 'admin' } });

  const agent = await seedAgent(db, 'AGENT-EMERG-1', { companyId });
  await db.agent.update({ where: { id: agent.id }, data: { autonomyLevel: 4 } });
  agentId = agent.id;
});

afterAll(async () => {
  await real.cleanup();
});

beforeEach(async () => {
  // Start every test from "no control engaged" with no residue from the last.
  await db.settings.deleteMany({ where: { key: { startsWith: 'emergency' } } });
  await db.settings.deleteMany({ where: { key: { startsWith: 'session:' } } });
  await db.settings.deleteMany({ where: { key: { startsWith: 'user:sessions:' } } });
  await db.queueItem.deleteMany({});
  await db.jobQueue.deleteMany({});
  await db.auditEvent.deleteMany({});
  await db.securityEvent.deleteMany({});
  await db.session.deleteMany({});
  resetGovernanceStateCache();
});

describe('authority and recovery', () => {
  it('refuses a non-owner and writes nothing', async () => {
    await expect(
      setEmergencyControl({ control: 'global_stop', enabled: true, actor: ADMIN }),
    ).rejects.toMatchObject({ status: 403, code: 'EMERGENCY_OWNER_ONLY' });

    const state = await loadGovernanceState({ refresh: true });
    expect(state.globalStop).toBe(false);
    expect(state.source).toBe('database');
    expect(await db.settings.count({ where: { key: { startsWith: 'emergency' } } })).toBe(0);
    expect(await db.auditEvent.count()).toBe(0);
  });

  it('requires a reason to lift a control and records it', async () => {
    await setEmergencyControl({ control: 'read_only', enabled: true, actor: OWNER });
    expect((await loadGovernanceState({ refresh: true })).readOnly).toBe(true);

    await expect(
      setEmergencyControl({ control: 'read_only', enabled: false, actor: OWNER }),
    ).rejects.toMatchObject({ status: 400, code: 'REASON_REQUIRED' });
    await expect(
      setEmergencyControl({ control: 'read_only', enabled: false, reason: 'ok', actor: OWNER }),
    ).rejects.toBeInstanceOf(EmergencyControlError);
    expect((await loadGovernanceState({ refresh: true })).readOnly).toBe(true);

    await setEmergencyControl({
      control: 'read_only',
      enabled: false,
      reason: 'Incident INC-204 resolved; writes verified safe',
      actor: OWNER,
    });
    expect((await loadGovernanceState({ refresh: true })).readOnly).toBe(false);

    const lift = await db.auditEvent.findFirst({ where: { action: 'emergency.lift' } });
    expect(lift?.actorUserId).toBe(OWNER.userId);
    expect(JSON.parse(lift?.details ?? '{}')).toMatchObject({
      control: 'read_only',
      enabled: false,
      reason: 'Incident INC-204 resolved; writes verified safe',
    });
  });

  it('rejects an unknown control without side effects', async () => {
    await expect(
      setEmergencyControl({ control: 'not_a_control', enabled: true, actor: OWNER }),
    ).rejects.toMatchObject({ status: 400, code: 'UNKNOWN_CONTROL' });

    expect(await db.settings.count({ where: { key: { startsWith: 'emergency' } } })).toBe(0);
    expect(await db.auditEvent.count()).toBe(0);

    // The names both consoles use resolve to the same control.
    expect(resolveEmergencyControl('emergency_stop_queues')?.id).toBe('stop_queues');
    expect(resolveEmergencyControl('stop_queues')?.id).toBe('stop_queues');
    expect(resolveEmergencyControl('emergency:stop_queues')?.id).toBe('stop_queues');
    expect(resolveEmergencyControl('stop_all_communication')?.id).toBe('stop_communication');
    expect(resolveEmergencyControl('nope')).toBeNull();
  });
});

describe('real side effects', () => {
  it('revoke_sessions invalidates database and legacy sessions and sets the floor', async () => {
    const jwtToken = await createSessionToken(memberId);
    const legacyToken = 'legacy-opaque-token-emergency-test';
    const now = new Date();
    await db.settings.create({
      data: {
        key: sessionKey(legacyToken),
        type: 'json',
        value: JSON.stringify({
          userId: memberId,
          createdAt: now.toISOString(),
          lastUsedAt: now.toISOString(),
          expiresAt: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
          aud: 'internal',
          method: 'password',
        }),
      },
    });

    // Both credentials work before the control is engaged.
    expect(await verifySessionToken(jwtToken)).not.toBeNull();
    expect(await verifySessionToken(legacyToken)).not.toBeNull();

    const result = await setEmergencyControl({ control: 'revoke_sessions', enabled: true, actor: OWNER });
    expect(result.effects.sessionsRevoked).toBe(1);
    expect(result.effects.legacySessionRowsRemoved).toBe(1);

    expect(await verifySessionToken(jwtToken)).toBeNull();
    expect(await verifySessionToken(legacyToken)).toBeNull();
    expect(await db.session.count({ where: { revokedAt: null } })).toBe(0);

    const state = await loadGovernanceState({ refresh: true });
    expect(state.sessionsRevokedAt).toEqual(expect.any(String));
    expect(Date.parse(state.sessionsRevokedAt!)).toBeLessThanOrEqual(Date.now());

    // A session issued after the revocation is valid.
    const freshToken = await createSessionToken(memberId);
    expect(await verifySessionToken(freshToken)).not.toBeNull();
  });

  it('the revocation floor refuses a session that survived the row update', async () => {
    const jwtToken = await createSessionToken(memberId);
    const legacyToken = 'legacy-survivor-emergency-test';
    const issuedAt = new Date(Date.now() - 60_000);
    const legacyRow = {
      key: sessionKey(legacyToken),
      type: 'json',
      value: JSON.stringify({
        userId: memberId,
        createdAt: issuedAt.toISOString(),
        lastUsedAt: issuedAt.toISOString(),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        aud: 'internal',
        method: 'password',
      }),
    };
    await db.settings.create({ data: legacyRow });

    await setEmergencyControl({ control: 'revoke_sessions', enabled: true, actor: OWNER });
    expect(await verifySessionToken(jwtToken)).toBeNull();
    expect(await verifySessionToken(legacyToken)).toBeNull();

    // Put both credentials back exactly as they were before the revocation —
    // the shape of a race, a partial failure or a restore from backup. The
    // recorded floor still refuses them.
    await db.session.updateMany({ where: { revokedAt: { not: null } }, data: { revokedAt: null } });
    await db.settings.create({ data: legacyRow });
    resetGovernanceStateCache();

    expect(await verifySessionToken(jwtToken)).toBeNull();
    expect(await db.session.count({ where: { revokedAt: null } })).toBe(0);
    expect(await verifySessionToken(legacyToken)).toBeNull();
    expect(await db.settings.count({ where: { key: legacyRow.key } })).toBe(0);
  });

  it('block_apikeys refuses a valid company API key and records the attempt', async () => {
    const plainKey = 'alo_live_emergency_test_key_0123456789';
    await db.companyApiKey.create({
      data: {
        companyId,
        keyHash: createHash('sha256').update(plainKey).digest('hex'),
        keyPrefix: plainKey.slice(0, 12),
        name: 'Emergency test key',
        scopes: JSON.stringify(['*']),
      },
    });
    const apiRequest = () =>
      new NextRequest('https://alolabs.test/api/v1/ai/chat', {
        method: 'POST',
        headers: { 'x-api-key': plainKey },
      });

    const before = await authenticateV1(apiRequest());
    expect(before?.kind).toBe('apiKey');

    const result = await setEmergencyControl({ control: 'block_apikeys', enabled: true, actor: OWNER });
    expect(result.effects.companyKeysBlocked).toBe(1);

    expect(await authenticateV1(apiRequest())).toBeNull();
    const event = await db.securityEvent.findFirst({ where: { type: 'emergency_api_key_blocked' } });
    expect(event).not.toBeNull();
    expect(event?.severity).toBe('high');
    // The key is blocked, not deleted.
    expect(await db.companyApiKey.count({ where: { isActive: true } })).toBe(1);

    await setEmergencyControl({
      control: 'block_apikeys',
      enabled: false,
      reason: 'Key compromise contained; rotation completed',
      actor: OWNER,
    });
    expect((await authenticateV1(apiRequest()))?.kind).toBe('apiKey');
  });

  it('stop_queues cancels queued and running jobs and refuses new ones', async () => {
    const queued = await enqueue('emergency-q', 'agentos.run', { runId: 'run-queued' });
    const claimed = await enqueue('emergency-q', 'agentos.run', { runId: 'run-running' }, { priority: 10 });
    const running = await dequeue('emergency-q', { workerId: 'worker-1' });
    expect(running?.id).toBe(claimed.id);
    expect(running?.status).toBe('processing');

    const result = await setEmergencyControl({ control: 'stop_queues', enabled: true, actor: OWNER });
    expect(result.effects.queueItemsCancelled).toBe(2);

    const statuses = await db.queueItem.findMany({ orderBy: { createdAt: 'asc' } });
    expect(statuses.map((item) => item.status)).toEqual(['cancelled', 'cancelled']);
    expect(statuses.every((item) => item.error === 'Cancelled by emergency control stop_queues')).toBe(true);
    expect(queued.status).toBe('queued'); // the returned snapshot predates the cancellation

    await expect(enqueue('emergency-q', 'agentos.run', { runId: 'run-after' })).rejects.toBeInstanceOf(
      QueueStoppedError,
    );

    let handlerCalls = 0;
    const results = await processQueue('emergency-q', async () => {
      handlerCalls += 1;
      return { ok: true };
    });
    expect(results).toEqual([]);
    expect(handlerCalls).toBe(0);

    await setEmergencyControl({
      control: 'stop_queues',
      enabled: false,
      reason: 'Queue backlog cleared; workers restarted',
      actor: OWNER,
    });
    const accepted = await enqueue('emergency-q', 'agentos.run', { runId: 'run-after' });
    expect(accepted.status).toBe('queued');
  });

  it('stop_gpu cancels only GPU-class jobs', async () => {
    expect(isGpuJobType('gpu.render')).toBe(true);
    expect(isGpuJobType('media.generate')).toBe(true);
    expect(isGpuJobType('agentos.run')).toBe(false);
    expect(isGpuJobType('voice.campaign.tick')).toBe(false);

    const gpuJob = await enqueue('emergency-q', 'gpu.render', { frame: 1 });
    const agentJob = await enqueue('emergency-q', 'agentos.run', { runId: 'run-1' });

    const result = await setEmergencyControl({ control: 'stop_gpu', enabled: true, actor: OWNER });
    expect(result.effects.queueItemsCancelled).toBe(1);

    expect((await db.queueItem.findUniqueOrThrow({ where: { id: gpuJob.id } })).status).toBe('cancelled');
    expect((await db.queueItem.findUniqueOrThrow({ where: { id: agentJob.id } })).status).toBe('queued');

    await expect(enqueue('emergency-q', 'gpu.train', {})).rejects.toBeInstanceOf(QueueStoppedError);
    const stillAccepted = await enqueue('emergency-q', 'agentos.workflow', { runId: 'run-2' });
    expect(stillAccepted.status).toBe('queued');
  });
});

describe('the revocation floor uses the database clock', () => {
  // F-10: the floor and every session's `createdAt` must come from one clock.
  // When they did not, the answer depended on how far the application host had
  // drifted from the database: a host that ran fast wrote a floor in the future
  // and locked everyone out, a host that ran slow left live sessions standing.

  it('stamps a new session with the database clock, not the application clock', async () => {
    const realNow = Date.now();

    // Move the application clock an hour ahead. Only `Date` is faked, so the
    // database still reports the real time.
    vi.useFakeTimers({ now: realNow + 3_600_000, toFake: ['Date'] });
    try {
      const token = await createSessionToken(memberId);
      const row = await db.session.findFirstOrThrow({ where: { userId: memberId } });

      expect(Math.abs(row.createdAt.getTime() - realNow)).toBeLessThan(10_000);
      // Expiry and idle tracking stay on the application clock, which is what
      // verifies them.
      expect(row.lastUsedAt.getTime()).toBeGreaterThan(realNow + 3_000_000);
      expect(await verifySessionToken(token)).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes the floor from the database clock, so a drifted host neither locks the owner out nor spares a session', async () => {
    const realNow = Date.now();
    const before = await createSessionToken(memberId);

    // The application host is an hour behind the database.
    vi.useFakeTimers({ now: realNow - 3_600_000, toFake: ['Date'] });
    try {
      await setEmergencyControl({ control: 'revoke_sessions', enabled: true, actor: OWNER });
      const state = await loadGovernanceState({ refresh: true });
      expect(Math.abs(Date.parse(state.sessionsRevokedAt!) - realNow)).toBeLessThan(10_000);

      // The session issued before the revocation is refused…
      expect(await verifySessionToken(before)).toBeNull();
      // …and one issued after it is accepted, although the application clock
      // says it was created an hour before the floor.
      const after = await createSessionToken(memberId);
      expect(await verifySessionToken(after)).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses to revoke sessions when the database clock cannot be read, and writes nothing', async () => {
    const token = await createSessionToken(memberId);
    // `db` is a lazy proxy, so the clock read is stubbed on the module that
    // owns it rather than on a client method.
    const clock = vi.spyOn(databaseTime, 'databaseNowMs').mockRejectedValue(new Error('clock unavailable'));
    try {
      await expect(
        setEmergencyControl({ control: 'revoke_sessions', enabled: true, actor: OWNER }),
      ).rejects.toMatchObject({ status: 500, code: 'DATABASE_CLOCK_UNAVAILABLE' });
    } finally {
      clock.mockRestore();
    }

    expect(await db.settings.count({ where: { key: { startsWith: 'emergency' } } })).toBe(0);
    expect(await db.auditEvent.count()).toBe(0);
    expect(await verifySessionToken(token)).not.toBeNull();
  });
});

describe('stop all is one transaction', () => {
  // F-09: the eight changes used to be a sequential loop. A failure on any one
  // of them left the platform in a state nobody asked for — for example the
  // global stop engaged and the sessions still valid — while the console showed
  // some controls on and others off.

  it('rolls back every control when one of them fails part-way through', async () => {
    const token = await createSessionToken(memberId);
    const logsBefore = await db.serverLog.count({ where: { message: { contains: 'emergency:' } } });

    // A real database-level failure on the third control: the activity-log row
    // for `block_apikeys` aborts.
    await db.$executeRawUnsafe(`
      CREATE TRIGGER inject_emergency_failure
      BEFORE INSERT ON ServerLog
      WHEN NEW.message LIKE '%emergency_block_apikeys%'
      BEGIN
        SELECT RAISE(ABORT, 'injected failure');
      END
    `);
    try {
      // Prisma reports the aborted insert as a constraint violation on the
      // activity-log write of the third control.
      await expect(setAllEmergencyControls({ enabled: true, actor: OWNER })).rejects.toThrow(/serverLog\.create/);
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS inject_emergency_failure');
    }

    // Nothing was committed: no flag, no audit event, no new activity row, and
    // the session revocation that would have come later did not happen.
    expect(await db.settings.count({ where: { key: { startsWith: 'emergency' } } })).toBe(0);
    expect(await db.auditEvent.count()).toBe(0);
    expect(await db.serverLog.count({ where: { message: { contains: 'emergency:' } } })).toBe(logsBefore);
    expect(await verifySessionToken(token)).not.toBeNull();

    const state = await loadGovernanceState({ refresh: true });
    expect(state).toMatchObject({
      globalStop: false,
      readOnly: false,
      paidDisabled: false,
      externalCommsStopped: false,
      queuesStopped: false,
      apiKeysBlocked: false,
      gpuJobsStopped: false,
      sessionsRevokedAt: null,
      source: 'database',
    });

    // With the trigger gone the same call succeeds, so the failure was the
    // injected one and not a permanent defect.
    const results = await setAllEmergencyControls({ enabled: true, actor: OWNER });
    expect(results).toHaveLength(EMERGENCY_CONTROLS.length);
    expect((await loadGovernanceState({ refresh: true })).globalStop).toBe(true);
  });

  it('rolls back the controls that already finished when the last one fails', async () => {
    // The failure above happens on the third control. This one happens on the
    // eighth and last: by then seven controls have each written two flag rows,
    // an activity row and a pair of audit events. If any of those writes did
    // not go through the transaction — an audit call that reached for the
    // shared client, an activity row written outside — they would survive the
    // rollback and the console would show a stop that the rest of the platform
    // never sees.
    const token = await createSessionToken(memberId);
    const logsBefore = await db.serverLog.count({ where: { message: { contains: 'emergency:' } } });

    const clock = vi.spyOn(databaseTime, 'databaseNowMs').mockRejectedValue(new Error('clock unavailable'));
    try {
      await expect(setAllEmergencyControls({ enabled: true, actor: OWNER })).rejects.toMatchObject({
        status: 500,
        code: 'DATABASE_CLOCK_UNAVAILABLE',
      });
    } finally {
      clock.mockRestore();
    }

    expect(await db.settings.count({ where: { key: { startsWith: 'emergency' } } })).toBe(0);
    expect(await db.auditEvent.count()).toBe(0);
    expect(await db.serverLog.count({ where: { message: { contains: 'emergency:' } } })).toBe(logsBefore);
    expect(await verifySessionToken(token)).not.toBeNull();

    const state = await loadGovernanceState({ refresh: true });
    expect(state).toMatchObject({ globalStop: false, readOnly: false, sessionsRevokedAt: null, source: 'database' });
  });
});

describe('policy engine rules', () => {
  it('the API-key block applies to API-key credentials only', async () => {
    await setEmergencyControl({ control: 'block_apikeys', enabled: true, actor: OWNER });
    const state = await loadGovernanceState({ refresh: true });
    expect(state.apiKeysBlocked).toBe(true);

    const viaKey = evaluateGovernance(
      request({ actionClass: 'write.project', credentialKind: 'api_key' }),
      { state, now: 1 },
    );
    expect(viaKey.outcome).toBe('deny');
    expect(viaKey.violations.map((violation) => violation.policyId)).toContain('EMERG-APIKEYS-BLOCKED');

    // A session is not an API key and keeps working.
    const viaSession = evaluateGovernance(
      request({ actionClass: 'write.project', credentialKind: 'session' }),
      { state, now: 1 },
    );
    expect(viaSession.violations.map((violation) => violation.policyId)).not.toContain('EMERG-APIKEYS-BLOCKED');

    // The credential itself is blocked, so even a read through it is refused.
    const readByKey = evaluateGovernance(
      request({ actionClass: 'status.read', credentialKind: 'api_key' }),
      { state, now: 1 },
    );
    expect(readByKey.outcome).toBe('deny');
    expect(readByKey.violations.map((violation) => violation.policyId)).toContain('EMERG-APIKEYS-BLOCKED');
  });

  it('the GPU stop applies to GPU workloads only', async () => {
    await setEmergencyControl({ control: 'stop_gpu', enabled: true, actor: OWNER });
    const state = await loadGovernanceState({ refresh: true });
    expect(state.gpuJobsStopped).toBe(true);

    const gpu = evaluateGovernance(request({ actionClass: 'write.project', gpu: true }), { state, now: 1 });
    expect(gpu.outcome).toBe('deny');
    expect(gpu.violations.map((violation) => violation.policyId)).toContain('EMERG-GPU-STOP');

    const media = evaluateGovernance(request({ actionClass: 'media.generate', gpu: true }), { state, now: 1 });
    expect(media.outcome).toBe('deny');

    const ordinary = evaluateGovernance(request({ actionClass: 'write.project' }), { state, now: 1 });
    expect(ordinary.violations.map((violation) => violation.policyId)).not.toContain('EMERG-GPU-STOP');
  });
});

describe('stop all and the audit trail', () => {
  it('engages every control in one call and audits each change', async () => {
    const results = await setAllEmergencyControls({ enabled: true, actor: OWNER });
    expect(results).toHaveLength(EMERGENCY_CONTROLS.length);
    // The global stop goes on first so the platform is never half-stopped.
    expect(results[0].control).toBe('global_stop');

    const state = await loadGovernanceState({ refresh: true });
    expect(state).toMatchObject({
      globalStop: true,
      readOnly: true,
      paidDisabled: true,
      externalCommsStopped: true,
      queuesStopped: true,
      apiKeysBlocked: true,
      gpuJobsStopped: true,
      source: 'database',
    });
    expect(state.sessionsRevokedAt).toEqual(expect.any(String));

    const activations = await db.auditEvent.findMany({ where: { action: 'emergency.activate' } });
    expect(activations).toHaveLength(EMERGENCY_CONTROLS.length);
    expect(activations.every((event) => event.actorUserId === OWNER.userId)).toBe(true);
    expect(activations.every((event) => event.resource === 'emergency-control')).toBe(true);
    const effects = await db.auditEvent.findMany({ where: { action: 'emergency.effects' } });
    expect(effects).toHaveLength(EMERGENCY_CONTROLS.length);
  });

  it('lifts every control with one reason and audits the recovery', async () => {
    await setAllEmergencyControls({ enabled: true, actor: OWNER });
    const reason = 'Incident INC-204 closed; all channels verified';

    const results = await setAllEmergencyControls({ enabled: false, reason, actor: OWNER });
    // The global stop comes off last.
    expect(results[results.length - 1].control).toBe('global_stop');

    const state = await loadGovernanceState({ refresh: true });
    expect(state).toMatchObject({
      globalStop: false,
      readOnly: false,
      paidDisabled: false,
      externalCommsStopped: false,
      queuesStopped: false,
      apiKeysBlocked: false,
      gpuJobsStopped: false,
      source: 'database',
    });

    const lifts = await db.auditEvent.findMany({ where: { action: 'emergency.lift' } });
    expect(lifts).toHaveLength(EMERGENCY_CONTROLS.length);
    expect(lifts.every((event) => JSON.parse(event.details).reason === reason)).toBe(true);
  });

  it('refuses to lift every control without a reason, and writes nothing', async () => {
    await setAllEmergencyControls({ enabled: true, actor: OWNER });
    const auditsBefore = await db.auditEvent.count();

    // The bulk path validates before it touches the first control, so a missing
    // or too-short reason can never leave the platform half-lifted. The message
    // is the bulk one: this is the "stop all" console, not a single control.
    await expect(setAllEmergencyControls({ enabled: false, actor: OWNER })).rejects.toMatchObject({
      status: 400,
      code: 'REASON_REQUIRED',
      message: 'Lifting emergency controls requires a reason of at least 8 characters.',
    });
    await expect(
      setAllEmergencyControls({ enabled: false, reason: 'ok', actor: OWNER }),
    ).rejects.toMatchObject({ status: 400, code: 'REASON_REQUIRED' });
    await expect(
      setAllEmergencyControls({ enabled: false, reason: '        ', actor: OWNER }),
    ).rejects.toMatchObject({ status: 400, code: 'REASON_REQUIRED' });

    // Nothing was written: no lift audit event, and every control is still on.
    expect(await db.auditEvent.count()).toBe(auditsBefore);
    expect(await db.auditEvent.count({ where: { action: 'emergency.lift' } })).toBe(0);
    const state = await loadGovernanceState({ refresh: true });
    expect(state).toMatchObject({
      globalStop: true,
      readOnly: true,
      paidDisabled: true,
      externalCommsStopped: true,
      queuesStopped: true,
      apiKeysBlocked: true,
      gpuJobsStopped: true,
      source: 'database',
    });

    // A non-owner cannot lift them either, whatever reason they give.
    await expect(
      setAllEmergencyControls({ enabled: false, reason: 'Trying to undo the stop', actor: ADMIN }),
    ).rejects.toMatchObject({ status: 403, code: 'EMERGENCY_OWNER_ONLY' });
    expect((await loadGovernanceState({ refresh: true })).globalStop).toBe(true);
  });
});

describe('one authoritative state', () => {
  it('the policy engine and agent autonomy both honour the console state', async () => {
    await setEmergencyControl({ control: 'read_only', enabled: true, actor: OWNER });
    const state = await loadGovernanceState({ refresh: true });

    const write = evaluateGovernance(request({ actionClass: 'write.project' }), { state, now: 1 });
    expect(write.outcome).toBe('deny');
    expect(write.violations.map((violation) => violation.policyId)).toContain('EMERG-READONLY');

    const read = evaluateGovernance(request({ actionClass: 'status.read' }), { state, now: 1 });
    expect(read.outcome).toBe('allow');

    // Autonomy reads the same `Settings` state. It used to re-derive a global
    // stop from `SecurityEvent` rows nothing writes, and reported every other
    // control as off.
    const denied = await decideAgentAction({ agentId, companyId, actionClass: 'agent.execute' });
    expect(denied.outcome).toBe('denied');
    expect(denied.reasons.join(' ')).toContain('EMERG-READONLY');

    const permitted = await decideAgentAction({ agentId, companyId, actionClass: 'status.read' });
    expect(permitted.outcome).toBe('autonomous');
  });

  it('an unrelated security event is not mistaken for an emergency stop', async () => {
    // The phantom row the old autonomy loader counted. With no control engaged
    // it must not block a level-4 agent from a moderate-risk action.
    await db.securityEvent.create({
      data: { type: 'governance.global_stop', severity: 'high', resolved: false, companyId },
    });

    const decision = await decideAgentAction({ agentId, companyId, actionClass: 'agent.execute' });
    expect(decision.outcome).toBe('autonomous');

    // Engaging the real control does block it.
    await setEmergencyControl({ control: 'global_stop', enabled: true, actor: OWNER });
    const stopped = await decideAgentAction({ agentId, companyId, actionClass: 'agent.execute' });
    expect(stopped.outcome).toBe('denied');
    expect(stopped.reasons.join(' ')).toContain('EMERG-GLOBAL-STOP');
  });
});
