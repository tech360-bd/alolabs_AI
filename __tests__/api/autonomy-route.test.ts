// @vitest-environment node
/**
 * /api/v1/agents/autonomy/:id — real route handlers, real API keys, real database.
 *
 * The engine has unit coverage; this file proves the HTTP surface is actually
 * wired to it. That distinction matters: a correct policy engine behind a route
 * that forgot to pass the tenant id is an open door, and a route is where the
 * tenant check is easiest to omit.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createRealDb, type RealDb } from '../helpers/real-db';

const incoming = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock('next/headers', () => ({
  headers: async () => incoming.headers,
  cookies: async () => ({ get: () => undefined }),
}));

type Handler = (request: NextRequest) => Promise<Response>;

let real: RealDb;
/** Raw API keys, mapped to the company that owns them. */
const keys = { tenantA: 'alo_test_key_tenant_a_0000000000000000', tenantB: 'alo_test_key_tenant_b_0000000000000000' };

function req(method: string, path: string, apiKey: string, body?: unknown): NextRequest {
  const headers: Record<string, string> = { authorization: `Bearer ${apiKey}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  incoming.headers = new Headers(headers);
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function call(handler: Handler, request: NextRequest) {
  const response = await handler(request);
  const text = await response.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* empty */
  }
  // v1Handler wraps every success in { success: true, data }; unwrap so assertions
  // read against the payload rather than the envelope.
  const json = (body?.data ?? null) as Record<string, unknown> | null;
  return { status: response.status, json, envelope: body };
}

async function autonomyRoute(): Promise<Record<string, Handler>> {
  return (await import('@/app/api/v1/agents/autonomy/[id]/route')) as unknown as Record<string, Handler>;
}

beforeAll(async () => {
  real = await createRealDb('alo-autonomy-api');

  // Two tenants, each with a department and an agent at a different level.
  for (const [company, slug] of [
    ['company-a', 'tenant-a'],
    ['company-b', 'tenant-b'],
  ] as const) {
    await real.db.company.upsert({
      where: { id: company },
      update: {},
      create: {
        id: company,
        name: company,
        slug,
        // v1Auth refuses keys whose company is not active.
        status: 'active',
        // Autonomy control is internal-only. `confineClientKey()` denies a
        // client-audience key outside /api/v1/ai/**, which is the intended
        // boundary: a customer's API key must not reconfigure the AI workforce.
        accountType: 'internal',
      },
    });
    await real.db.department.upsert({
      where: { id: `dept-${company}` },
      update: {},
      create: { id: `dept-${company}`, name: `Dept ${company}`, slug: `dept-${slug}` },
    });
  }

  await real.db.agent.create({
    data: {
      id: 'agent-a',
      agentId: 'AGENT-A-0001',
      name: 'Tenant A agent',
      slug: 'tenant-a-agent',
      departmentId: 'dept-company-a',
      departmentName: 'Dept company-a',
      purpose: 'fixture',
      companyId: 'company-a',
      autonomyLevel: 3,
    },
  });
  await real.db.agent.create({
    data: {
      id: 'agent-b',
      agentId: 'AGENT-B-0001',
      name: 'Tenant B agent',
      slug: 'tenant-b-agent',
      departmentId: 'dept-company-b',
      departmentName: 'Dept company-b',
      purpose: 'fixture',
      companyId: 'company-b',
      autonomyLevel: 4,
    },
  });

  // API keys are stored as a plain sha256 of the key (see identityFromApiKey in
  // src/lib/v1-auth.ts) — deliberately NOT hashApiKey() from api-gateway, which is
  // a different scheme used for the legacy gateway path.
  const { createHash } = await import('node:crypto');
  const sha256 = (k: string) => createHash('sha256').update(k).digest('hex');
  for (const [company, key] of [
    ['company-a', keys.tenantA],
    ['company-b', keys.tenantB],
  ] as const) {
    await real.db.companyApiKey.create({
      data: {
        id: `key-${company}`,
        companyId: company,
        name: `key ${company}`,
        keyHash: sha256(key),
        keyPrefix: key.slice(0, 12),
        scopes: JSON.stringify(['agents:read', 'agents:write', 'agents:execute']),
        rateLimit: 1000,
        isActive: true,
      },
    });
  }
}, 180_000);

afterAll(async () => {
  await real?.cleanup();
}, 60_000);

describe('GET — reads only its own tenant', () => {
  it("returns the agent's level and its unaided action set", async () => {
    const route = await autonomyRoute();
    const res = await call(route.GET, req('GET', '/api/v1/agents/autonomy/agent-a', keys.tenantA));

    expect(res.status).toBe(200);
    expect(res.json?.autonomyLevel).toBe(3);
    // A level-3 agent may execute but not publish.
    expect(res.json?.allowedWithoutApproval).toContain('agent.execute');
    expect(res.json?.allowedWithoutApproval).not.toContain('content.publish');
    // And no level reaches the critical classes.
    expect(res.json?.alwaysRequiresHuman).toContain('data.delete');
    expect(res.json?.allowedWithoutApproval).not.toContain('data.delete');
  });

  it("refuses to read another tenant's agent", async () => {
    const route = await autonomyRoute();
    const res = await call(route.GET, req('GET', '/api/v1/agents/autonomy/agent-b', keys.tenantA));
    // 404, not 403: the route must not confirm that another tenant's id exists.
    expect(res.status).toBe(404);
  });

  it('reports the unaided set the engine would really allow while a stop is engaged', async () => {
    const { setEmergencyControl } = await import('@/lib/governance/emergency');
    const { resetGovernanceStateCache } = await import('@/lib/governance/emergency-state');
    const owner = { userId: 'autonomy-owner', role: 'super_admin', name: 'Owner' };
    const route = await autonomyRoute();

    await setEmergencyControl({ control: 'read_only', enabled: true, actor: owner });
    resetGovernanceStateCache();
    try {
      const stopped = await call(route.GET, req('GET', '/api/v1/agents/autonomy/agent-a', keys.tenantA));
      expect(stopped.status).toBe(200);
      expect(stopped.json?.allowedWithoutApproval).not.toContain('agent.execute');
      expect(stopped.json?.allowedWithoutApproval).toContain('status.read');

      const dryRun = await call(
        route.POST,
        req('POST', '/api/v1/agents/autonomy/agent-a', keys.tenantA, { actionClass: 'agent.execute' }),
      );
      expect((dryRun.json?.decision as Record<string, unknown>).outcome).toBe('denied');
    } finally {
      await setEmergencyControl({
        control: 'read_only',
        enabled: false,
        reason: 'Autonomy route regression test finished',
        actor: owner,
      });
      resetGovernanceStateCache();
    }
  });

  it('refuses an unauthenticated request', async () => {
    const route = await autonomyRoute();
    incoming.headers = new Headers();
    const res = await call(
      route.GET,
      new NextRequest('http://localhost/api/v1/agents/autonomy/agent-a', { method: 'GET' }),
    );
    expect(res.status).toBeGreaterThanOrEqual(401);
    expect(res.status).toBeLessThan(404);
  });
});

describe('POST — dry run returns a decision without acting', () => {
  it('permits an action inside the level', async () => {
    const route = await autonomyRoute();
    const res = await call(
      route.POST,
      req('POST', '/api/v1/agents/autonomy/agent-a', keys.tenantA, { actionClass: 'agent.execute' }),
    );
    expect(res.status).toBe(200);
    const decision = (res.json?.decision ?? {}) as Record<string, unknown>;
    expect(decision.outcome).toBe('autonomous');
  });

  it('requires approval above the level and names the approver', async () => {
    const route = await autonomyRoute();
    const res = await call(
      route.POST,
      req('POST', '/api/v1/agents/autonomy/agent-a', keys.tenantA, { actionClass: 'content.publish' }),
    );
    expect(res.status).toBe(200);
    const decision = (res.json?.decision ?? {}) as Record<string, unknown>;
    expect(decision.outcome).toBe('requires_approval');
    expect(decision.requiredApprovers).toContain('organization_owner');
  });

  it('refuses to evaluate another tenant\'s agent', async () => {
    const route = await autonomyRoute();
    const res = await call(
      route.POST,
      req('POST', '/api/v1/agents/autonomy/agent-b', keys.tenantA, { actionClass: 'status.read' }),
    );
    // A cross-tenant id yields a denial decision, never a permission.
    const decision = (res.json?.decision ?? {}) as Record<string, unknown>;
    expect(decision.outcome).toBe('denied');
  });

  it('rejects an unknown action class', async () => {
    const route = await autonomyRoute();
    const res = await call(
      route.POST,
      req('POST', '/api/v1/agents/autonomy/agent-a', keys.tenantA, { actionClass: 'not.a.real.action' }),
    );
    expect(res.status).toBe(400);
  });
});

describe('PUT — changing the level is tenant-scoped and validated', () => {
  it('refuses to change another tenant\'s agent', async () => {
    const route = await autonomyRoute();
    const res = await call(
      route.PUT,
      req('PUT', '/api/v1/agents/autonomy/agent-b', keys.tenantA, { autonomyLevel: 1 }),
    );
    expect(res.status).toBe(404);

    // The row must be unchanged.
    const other = await real.db.agent.findUnique({ where: { id: 'agent-b' }, select: { autonomyLevel: true } });
    expect(other?.autonomyLevel).toBe(4);
  });

  it('rejects an out-of-range level', async () => {
    const route = await autonomyRoute();
    for (const bad of [0, 5, 'GOD', true, null]) {
      const res = await call(
        route.PUT,
        req('PUT', '/api/v1/agents/autonomy/agent-a', keys.tenantA, { autonomyLevel: bad }),
      );
      expect(res.status, `level ${String(bad)} should be rejected`).toBe(400);
    }
  });

  it('accepts a valid change and persists it', async () => {
    const route = await autonomyRoute();
    const res = await call(
      route.PUT,
      req('PUT', '/api/v1/agents/autonomy/agent-a', keys.tenantA, { autonomyLevel: 2, forbiddenActions: ['content.publish'] }),
    );
    expect(res.status).toBe(200);
    expect(res.json?.autonomyLevel).toBe(2);

    const row = await real.db.agent.findUnique({ where: { id: 'agent-a' }, select: { autonomyLevel: true } });
    expect(row?.autonomyLevel).toBe(2);

    // And the change is reflected by the read path.
    const read = await call(route.GET, req('GET', '/api/v1/agents/autonomy/agent-a', keys.tenantA));
    expect(read.json?.autonomyLevel).toBe(2);
  });
});
