// @vitest-environment node
/**
 * Emergency enforcement at the points of use.
 *
 * The control service (`emergency-controls.test.ts`) proves that engaging a
 * control changes state. This file proves the other half: that the code which
 * spends money, sends messages, runs jobs and mutates tenant data actually
 * reads that state — and refuses when it cannot.
 *
 * Real SQLite database, production modules, no mocked governance.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { NextRequest, NextResponse } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { createRealDb, seedCompany, type RealDb } from '../helpers/real-db';

// `authenticateBearerSession` reads the Authorization header through
// `next/headers`, which only exists inside a request scope.
const headerStore = vi.hoisted(() => ({ current: new Headers() }));
vi.mock('next/headers', () => ({
  headers: async () => headerStore.current,
  cookies: async () => ({ get: () => undefined }),
}));

import { createSessionToken } from '@/lib/auth';
import { authenticateBearerSession } from '@/lib/api/bearer-session';
import { secureRoute } from '@/lib/api/secure-route';
import { apiKeyBlockReason } from '@/lib/v1-auth';
import { QueueStoppedError, enqueue, type QueueItemData } from '@/lib/job-queue';
import { emergencyMutationResponse, evaluateHttpEmergency } from '@/lib/governance/http';
import { loadGovernanceState, resetGovernanceStateCache } from '@/lib/governance/emergency-state';
import { setEmergencyControl } from '@/lib/governance/emergency';
import { evaluateGovernance } from '@/lib/governance/engine';
import { AIRouter } from '@/lib/ai-router/router';
import { BaseAIProvider } from '@/lib/ai-router/provider-base';
import { AIProviderUnavailableError, AIRouterError } from '@/lib/ai-router/types';
import type {
  AIModel,
  AIProvider,
  AIProviderHealth,
  AIRequest,
  AIResponse,
  AIStreamChunk,
} from '@/lib/ai-router/types';
import { dispatchVoiceJob } from '@/lib/voice/queue-worker';
import { runCampaignTick } from '@/lib/voice/dialer';
// Imported statically on purpose: `createRealDb()` calls `vi.resetModules()`, so
// a route imported dynamically afterwards would get its own copy of the
// emergency-state module — and its own 5 s cache — instead of the one the
// control service resets.
import * as queueItemsRoute from '@/app/api/queues/[id]/items/route';
import * as queueProcessRoute from '@/app/api/queues/[id]/process/route';
import * as queueDeadLetterRoute from '@/app/api/queues/dead-letter/route';

let real: RealDb;
let db: PrismaClient;

const OWNER = { userId: 'owner-1', role: 'super_admin', name: 'Platform Owner' };
let companyId: string;

beforeAll(async () => {
  real = await createRealDb('emergency-enforcement');
  db = real.db;

  await db.user.create({
    data: { id: OWNER.userId, email: 'owner@alolabs.test', passwordHash: 'x', name: 'Owner', role: 'super_admin' },
  });
  const company = await seedCompany(db, 'Enforcement Co');
  companyId = company.id;
  await db.companyUser.create({ data: { companyId, userId: OWNER.userId, role: 'owner' } });
});

afterAll(async () => {
  await real.cleanup();
});

beforeEach(async () => {
  await db.settings.deleteMany({ where: { key: { startsWith: 'emergency' } } });
  await db.queueItem.deleteMany({});
  await db.jobQueue.deleteMany({});
  await db.securityEvent.deleteMany({});
  await db.session.deleteMany({});
  await db.callSession.deleteMany({});
  await db.campaignCall.deleteMany({});
  await db.campaign.deleteMany({});
  headerStore.current = new Headers();
  resetGovernanceStateCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetGovernanceStateCache();
});

describe('fail closed when the emergency state cannot be read', () => {
  it('refuses mutations, dispatch, API keys and paid routing, and still serves reads', async () => {
    const outage = vi
      .spyOn(db.settings, 'findMany')
      .mockRejectedValue(new Error('settings table unavailable'));
    resetGovernanceStateCache();

    const state = await loadGovernanceState({ refresh: true });
    expect(state.source).toBe('unavailable');
    expect(state.globalStop).toBe(false); // the flags are unknown, not "off"

    const base = {
      action: 'test',
      resource: 'project:p1',
      companyId,
      callerCompanyId: companyId,
      actor: { userId: OWNER.userId, role: 'super_admin' as const, companyId },
    };
    const write = evaluateGovernance({ ...base, actionClass: 'write.project' }, { state, now: 1 });
    expect(write.outcome).toBe('deny');
    expect(write.violations.map((violation) => violation.policyId)).toContain('EMERG-STATE-UNVERIFIED');

    const read = evaluateGovernance({ ...base, actionClass: 'knowledge.read' }, { state, now: 1 });
    expect(read.outcome).toBe('allow');
    expect(read.degraded).toBe(true);

    expect(await evaluateHttpEmergency('POST')).toMatchObject({ allowed: false, control: 'state_unavailable' });
    expect(await evaluateHttpEmergency('GET')).toMatchObject({ allowed: true });

    await expect(enqueue('emergency-q', 'agentos.run', { runId: 'r1' })).rejects.toBeInstanceOf(QueueStoppedError);
    expect(await db.queueItem.count()).toBe(0);

    expect(await apiKeyBlockReason()).toMatch(/could not be read/);

    const router = new AIRouter();
    const paid = new FakeProvider({ name: 'openai-compatible', models: [{ id: 'shared-model', costPerMillionTokens: 2 }] });
    await paid.initialize();
    router.registerProvider(paid);
    await expect(
      router.chat(chatRequest, undefined, undefined, {
        allowPaid: true,
        allowedProviderNames: ['openai-compatible'],
      }),
    ).rejects.toBeInstanceOf(AIProviderUnavailableError);
    expect(paid.calls).toEqual([]);

    outage.mockRestore();
    resetGovernanceStateCache();
    expect((await loadGovernanceState({ refresh: true })).source).toBe('database');
    expect((await evaluateHttpEmergency('POST')).allowed).toBe(true);
  });
});

describe('HTTP gates', () => {
  let handlerCalls = 0;
  const createRoute = secureRoute(
    {
      resource: 'emergency.test',
      action: 'create',
      roles: ['super_admin'],
      body: z.object({ name: z.string().min(1) }),
    },
    async (context) => {
      handlerCalls += 1;
      return { created: context.body.name, companyId: context.companyId };
    },
  );
  const readRoute = secureRoute(
    { resource: 'emergency.test', action: 'read', roles: ['super_admin'] },
    async () => ({ ok: true }),
  );

  const post = (token?: string) =>
    new NextRequest('https://alolabs.test/api/emergency-test', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ name: 'widget' }),
    });
  const get = (token: string) =>
    new NextRequest('https://alolabs.test/api/emergency-test', {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
    });

  it('secureRoute refuses state-changing requests during a stop and still serves reads', async () => {
    const token = await createSessionToken(OWNER.userId);
    handlerCalls = 0;

    const healthy = await createRoute(post(token));
    expect(healthy.status).toBe(200);
    await expect(healthy.json()).resolves.toMatchObject({ created: 'widget', companyId });
    expect(handlerCalls).toBe(1);

    // An anonymous caller is told to authenticate, not that an incident is on.
    expect((await createRoute(post())).status).toBe(401);

    await setEmergencyControl({ control: 'global_stop', enabled: true, actor: OWNER });

    const blocked = await createRoute(post(token));
    expect(blocked.status).toBe(503);
    expect(blocked.headers.get('retry-after')).toBe('60');
    await expect(blocked.json()).resolves.toMatchObject({
      error: { code: 'emergency_stop', details: { control: 'global_stop' } },
      success: false,
    });
    expect(handlerCalls).toBe(1); // the handler never ran

    const event = await db.securityEvent.findFirst({ where: { type: 'emergency_control_blocked' } });
    expect(event).not.toBeNull();

    const read = await readRoute(get(token));
    expect(read.status).toBe(200);
    await expect(read.json()).resolves.toMatchObject({ ok: true });

    await setEmergencyControl({
      control: 'global_stop',
      enabled: false,
      reason: 'Incident INC-204 closed; execution verified safe',
      actor: OWNER,
    });
    expect((await createRoute(post(token))).status).toBe(200);
    expect(handlerCalls).toBe(2);
  });

  it('secureRoute refuses state-changing requests in read-only mode', async () => {
    const token = await createSessionToken(OWNER.userId);
    await setEmergencyControl({ control: 'read_only', enabled: true, actor: OWNER });

    const blocked = await createRoute(post(token));
    expect(blocked.status).toBe(503);
    await expect(blocked.json()).resolves.toMatchObject({
      error: { details: { control: 'read_only' } },
    });
    expect((await readRoute(get(token))).status).toBe(200);
  });

  it('the bearer-session helper applies the same gate to legacy routes', async () => {
    const token = await createSessionToken(OWNER.userId);
    headerStore.current = new Headers({ authorization: `Bearer ${token}` });

    const allowed = await authenticateBearerSession(new NextRequest('https://alolabs.test/api/legacy', { method: 'POST' }));
    expect(allowed).not.toBeInstanceOf(NextResponse);
    expect((allowed as { userId: string }).userId).toBe(OWNER.userId);

    await setEmergencyControl({ control: 'read_only', enabled: true, actor: OWNER });

    const blocked = await authenticateBearerSession(new NextRequest('https://alolabs.test/api/legacy', { method: 'POST' }));
    expect(blocked).toBeInstanceOf(NextResponse);
    expect((blocked as NextResponse).status).toBe(503);

    const read = await authenticateBearerSession(new NextRequest('https://alolabs.test/api/legacy', { method: 'GET' }));
    expect(read).not.toBeInstanceOf(NextResponse);

    headerStore.current = new Headers();
    const anonymous = await authenticateBearerSession(new NextRequest('https://alolabs.test/api/legacy', { method: 'POST' }));
    expect((anonymous as NextResponse).status).toBe(401);
  });

  it('the communication stop blocks outbound requests but not ordinary mutations', async () => {
    expect(await evaluateHttpEmergency('POST', 'outbound')).toMatchObject({ allowed: true });
    expect(await evaluateHttpEmergency('POST', 'mutating')).toMatchObject({ allowed: true });

    await setEmergencyControl({ control: 'stop_communication', enabled: true, actor: OWNER });

    expect(await evaluateHttpEmergency('POST', 'outbound')).toMatchObject({
      allowed: false,
      control: 'stop_communication',
    });
    expect(await evaluateHttpEmergency('POST', 'mutating')).toMatchObject({ allowed: true });
    expect(await evaluateHttpEmergency('GET', 'outbound')).toMatchObject({ allowed: true });

    const response = await emergencyMutationResponse('POST', { kind: 'outbound', requestId: 'req-1' });
    expect(response?.status).toBe(503);
    await expect(response?.json()).resolves.toMatchObject({
      error: { code: 'emergency_stop', details: { control: 'stop_communication' } },
      requestId: 'req-1',
    });
    expect(await emergencyMutationResponse('GET', { kind: 'outbound' })).toBeNull();
  });
});

describe('operator queue routes', () => {
  // These routes used to write and claim queue items directly instead of going
  // through `enqueue` / `dequeue`, so the queue stop did not apply to them.
  const queueRoutes = () => ({
    items: queueItemsRoute as unknown as {
      POST: (request: NextRequest, context: { params: Promise<{ id: string }> }) => Promise<Response>;
      PATCH: (request: NextRequest, context: { params: Promise<{ id: string }> }) => Promise<Response>;
    },
    process: queueProcessRoute as unknown as {
      POST: (request: NextRequest, context: { params: Promise<{ id: string }> }) => Promise<Response>;
    },
    deadLetter: queueDeadLetterRoute as unknown as {
      POST: (request: NextRequest) => Promise<Response>;
    },
  });

  it('cannot add, claim, run or retry work while queues are stopped', async () => {
    const routes = queueRoutes();
    const queue = await db.jobQueue.create({ data: { id: 'queue-ops', name: 'ops', isActive: true } });
    const token = await createSessionToken(OWNER.userId);
    const params = { params: Promise.resolve({ id: queue.id }) };
    const post = (jobType: string) =>
      new NextRequest('https://alolabs.test/api/queues/queue-ops/items', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jobType, payload: { runId: 'r1' } }),
      });
    const patch = () =>
      new NextRequest('https://alolabs.test/api/queues/queue-ops/items', {
        method: 'PATCH',
        headers: { authorization: `Bearer ${token}` },
      });

    // Healthy: the item is accepted.
    expect((await routes.items.POST(post('agentos.run'), params)).status).toBe(201);
    expect(await db.queueItem.count()).toBe(1);

    await setEmergencyControl({ control: 'stop_queues', enabled: true, actor: OWNER });

    const added = await routes.items.POST(post('agentos.run'), params);
    expect(added.status).toBe(503);
    await expect(added.json()).resolves.toMatchObject({ error: { code: 'QUEUE_STOPPED' } });
    expect(await db.queueItem.count()).toBe(1);

    const claimed = await routes.items.PATCH(patch(), params);
    expect(claimed.status).toBe(503);
    expect(await db.queueItem.count({ where: { status: 'processing' } })).toBe(0);

    const processed = await routes.process.POST(patch(), params);
    expect(processed.status).toBe(503);

    // A dead letter cannot be revived either.
    const failed = await db.queueItem.create({
      data: { queueId: queue.id, jobType: 'agentos.run', status: 'failed', error: 'boom' },
    });
    const retried = await routes.deadLetter.POST(
      new NextRequest('https://alolabs.test/api/queues/dead-letter', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jobId: failed.id }),
      }),
    );
    expect(retried.status).toBe(503);
    expect((await db.queueItem.findUniqueOrThrow({ where: { id: failed.id } })).status).toBe('failed');
  });

  it('cannot add GPU-class work while GPU jobs are stopped', async () => {
    const routes = queueRoutes();
    const queue = await db.jobQueue.create({ data: { id: 'queue-gpu', name: 'gpu-ops', isActive: true } });
    const token = await createSessionToken(OWNER.userId);
    const params = { params: Promise.resolve({ id: queue.id }) };
    const post = (jobType: string) =>
      new NextRequest('https://alolabs.test/api/queues/queue-gpu/items', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jobType }),
      });

    await setEmergencyControl({ control: 'stop_gpu', enabled: true, actor: OWNER });

    const gpu = await routes.items.POST(post('gpu.render'), params);
    expect(gpu.status).toBe(503);
    expect(await db.queueItem.count()).toBe(0);

    expect((await routes.items.POST(post('agentos.run'), params)).status).toBe(201);
  });

  it('the read-only control refuses every queue mutation', async () => {
    const routes = queueRoutes();
    const queue = await db.jobQueue.create({ data: { id: 'queue-ro', name: 'ro-ops', isActive: true } });
    const token = await createSessionToken(OWNER.userId);
    const params = { params: Promise.resolve({ id: queue.id }) };

    await setEmergencyControl({ control: 'read_only', enabled: true, actor: OWNER });

    const added = await routes.items.POST(
      new NextRequest('https://alolabs.test/api/queues/queue-ro/items', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jobType: 'agentos.run' }),
      }),
      params,
    );
    expect(added.status).toBe(503);
    await expect(added.json()).resolves.toMatchObject({
      error: { code: 'emergency_stop', details: { control: 'read_only' } },
    });
    expect(await db.queueItem.count()).toBe(0);
  });
});

describe('outbound workers', () => {
  it('the unattended self-healing monitor does not recover anything during a stop', async () => {
    const { getSelfHealingEngine } = await import('@/lib/self-healing');
    const { getAgentHealthMonitor } = await import('@/lib/agent-runtime/health');
    const engine = getSelfHealingEngine();
    const monitor = getAgentHealthMonitor();
    const tick = () => (engine as unknown as { checkAndRecover(): Promise<void> }).checkAndRecover();

    // Three consecutive failures make the agent unhealthy, which is what the
    // monitor acts on.
    for (let i = 0; i < 3; i += 1) monitor.recordFailure('agent-stop', 10, 'boom');
    expect(monitor.getUnhealthyAgents().some((agent) => agent.agentId === 'agent-stop')).toBe(true);

    await setEmergencyControl({ control: 'read_only', enabled: true, actor: OWNER });
    await tick();
    expect(engine.getHistory('agent-stop')).toEqual([]);

    await setEmergencyControl({ control: 'global_stop', enabled: true, actor: OWNER });
    await tick();
    expect(engine.getHistory('agent-stop')).toEqual([]);

    // Control: with nothing engaged the monitor does act, so the assertions
    // above are not passing because the monitor is inert.
    await setEmergencyControl({
      control: 'global_stop',
      enabled: false,
      reason: 'Self-healing regression test: stop lifted',
      actor: OWNER,
    });
    await setEmergencyControl({
      control: 'read_only',
      enabled: false,
      reason: 'Self-healing regression test: read-only lifted',
      actor: OWNER,
    });
    await tick();
    expect(engine.getHistory('agent-stop')).toHaveLength(1);
  });

  it('the dialer tick ends at the first contact while communication is stopped', async () => {
    const campaign = await db.campaign.create({
      data: {
        id: 'campaign-stop',
        companyId,
        name: 'Incident drill',
        status: 'running',
        maxConcurrentCalls: 2,
        dailyQuota: 0,
        maxAttemptsPerContact: 3,
      },
    });
    const call = await db.campaignCall.create({
      data: {
        id: 'campaign-call-stop',
        campaignId: campaign.id,
        companyId,
        destinationNumber: '+15550000001',
        status: 'queued',
      },
    });

    await setEmergencyControl({ control: 'stop_communication', enabled: true, actor: OWNER });

    const decisions = await runCampaignTick(companyId);
    expect(decisions).toEqual([
      { campaignId: campaign.id, action: 'skip', reason: expect.stringMatching(/communication is suspended/i) },
    ]);
    // The contact is untouched: nothing was prepared, queued or dialled.
    const after = await db.campaignCall.findUniqueOrThrow({ where: { id: call.id } });
    expect(after.status).toBe('queued');
    expect(after.attempts).toBe(0);
    expect(after.lastAttemptAt).toBeNull();
    expect(await db.callSession.count()).toBe(0);
  });

  it('the voice dialer places no call while communication is stopped', async () => {
    const job = {
      id: 'job-1',
      queueId: 'queue-1',
      jobId: null,
      jobType: 'voice.campaign.tick',
      priority: 0,
      payload: JSON.stringify({ companyId }),
      status: 'processing',
      attempts: 1,
      maxAttempts: 3,
      error: null,
      startedAt: new Date(),
      completedAt: null,
      scheduledAt: null,
      createdAt: new Date(),
    } as QueueItemData;

    const normal = await dispatchVoiceJob(job);
    expect(normal).toMatchObject({ companyId, decisions: [], dialed: 0 });
    expect(normal).not.toHaveProperty('skipped');

    await setEmergencyControl({ control: 'stop_communication', enabled: true, actor: OWNER });

    const stopped = await dispatchVoiceJob(job);
    expect(stopped).toMatchObject({ companyId, decisions: [], dialed: 0 });
    expect((stopped as { skipped?: string }).skipped).toMatch(/External communication is suspended/);
  });
});

describe('paid inference', () => {
  function buildRouter() {
    const router = new AIRouter();
    const paid = new FakeProvider({
      name: 'openai-compatible',
      models: [{ id: 'shared-model', costPerMillionTokens: 2 }],
    });
    const local = new FakeProvider({ name: 'ollama', models: [{ id: 'shared-model' }] });
    router.registerProvider(paid);
    router.registerProvider(local, { isLocal: true });
    return { router, paid, local };
  }

  const paidContext = { allowPaid: true, allowedProviderNames: ['openai-compatible'] };
  const localContext = { allowedProviderNames: ['ollama'] };

  it('the paid-services control removes paid providers and the global stop suspends inference', async () => {
    const { router, paid, local } = buildRouter();
    await Promise.all([paid.initialize(), local.initialize()]);

    const served = await router.chat(chatRequest, undefined, undefined, paidContext);
    expect(served.content).toBe('served-by:openai-compatible');
    expect(paid.calls).toEqual(['shared-model']);

    await setEmergencyControl({ control: 'disable_paid', enabled: true, actor: OWNER });

    await expect(router.chat(chatRequest, undefined, undefined, paidContext)).rejects.toBeInstanceOf(
      AIProviderUnavailableError,
    );
    // Failover must not land on the paid endpoint either: with both providers
    // allowed, the local one serves the request.
    const failover = await router.chat(chatRequest, undefined, undefined, {
      allowPaid: true,
      allowedProviderNames: ['openai-compatible', 'ollama'],
    });
    expect(failover.content).toBe('served-by:ollama');
    expect(paid.calls).toEqual(['shared-model']);

    // Local inference is unaffected by the paid control.
    const localServed = await router.chat(chatRequest, undefined, undefined, localContext);
    expect(localServed.content).toBe('served-by:ollama');

    await setEmergencyControl({
      control: 'disable_paid',
      enabled: false,
      reason: 'Spend anomaly explained; budget re-authorised',
      actor: OWNER,
    });
    expect((await router.chat(chatRequest, undefined, undefined, paidContext)).content).toBe(
      'served-by:openai-compatible',
    );

    await setEmergencyControl({ control: 'global_stop', enabled: true, actor: OWNER });
    const callsBefore = paid.calls.length + local.calls.length;
    const refused = await Promise.all([
      router.chat(chatRequest, undefined, undefined, paidContext).catch((error: unknown) => error),
      router.chat(chatRequest, undefined, undefined, localContext).catch((error: unknown) => error),
      router.createEmbeddings({ model: 'shared-model', input: 'x' }, undefined, undefined, localContext).catch((error: unknown) => error),
    ]);
    for (const error of refused) {
      expect(error).toBeInstanceOf(AIRouterError);
      expect((error as AIRouterError).statusCode).toBe(503);
      expect((error as Error).message).toMatch(/global emergency stop/i);
    }
    expect(paid.calls.length + local.calls.length).toBe(callsBefore);
  });
});

// ─── Test doubles ────────────────────────────────────────────────────────────

const chatRequest: AIRequest = {
  model: 'shared-model',
  messages: [{ role: 'user', content: 'route this request' }],
};

interface FakeProviderOptions {
  name: AIProvider;
  models: Array<{ id: string; costPerMillionTokens?: number }>;
}

class FakeProvider extends BaseAIProvider {
  readonly name: AIProvider;
  supportedModels: AIModel[];
  calls: string[] = [];

  constructor(options: FakeProviderOptions) {
    super();
    this.name = options.name;
    this.supportedModels = options.models.map((model) => ({
      id: model.id,
      name: model.id,
      provider: options.name,
      family: 'custom',
      parameters: {},
      contextLength: 32_000,
      capabilities: ['chat', 'streaming', 'embedding'],
      costPerMillionTokens: model.costPerMillionTokens,
    }));
  }

  async initialize(): Promise<void> {
    this._initialized = true;
  }

  async chatCompletion(request: AIRequest): Promise<AIResponse> {
    this.calls.push(request.model);
    return {
      id: `${this.name}-response`,
      content: `served-by:${this.name}`,
      model: request.model,
      usage: { promptTokens: 4, completionTokens: 2, totalTokens: 6 },
      finishReason: 'stop',
      latencyMs: 1,
    };
  }

  async *streamChatCompletion(request: AIRequest): AsyncGenerator<AIStreamChunk> {
    this.calls.push(request.model);
    yield { id: `${this.name}-stream`, content: 'ok', model: request.model, finishReason: 'stop' };
  }

  async healthCheck(): Promise<AIProviderHealth> {
    return {
      provider: this.name,
      isHealthy: true,
      latencyMs: 1,
      errorRate: 0,
      lastCheck: new Date(),
      consecutiveFailures: 0,
      circuitOpen: false,
    };
  }

  async listModels(): Promise<AIModel[]> {
    return this.supportedModels;
  }
}
