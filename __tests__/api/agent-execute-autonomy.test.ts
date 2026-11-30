// @vitest-environment node
/**
 * /api/v1/agents/execute — the autonomy gate actually blocks execution.
 *
 * The autonomy engine having tests says the ENGINE works. This says the engine is
 * on the execution path, which is a different claim. A policy layer that nothing
 * calls is the exact defect this work set out to remove, so it needs a test at the
 * boundary where guessing would be easy: a caller who is fully authorised to invoke
 * the agent, whose agent is nonetheless not allowed to act unaided.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createRealDb, type RealDb } from '../helpers/real-db';

const incoming = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock('next/headers', () => ({
  headers: async () => incoming.headers,
  cookies: async () => ({ get: () => undefined }),
}));

// The engine is not under test here; stub it so a pass means "the gate allowed the
// call through and the engine ran", not "the engine happened to succeed".
const executed = vi.hoisted(() => ({ calls: 0 }));
vi.mock('@/lib/agent-runtime', () => ({
  getExecutionEngine: () => ({
    execute: async () => {
      executed.calls += 1;
      return { output: 'engine ran' };
    },
  }),
}));

let real: RealDb;
let staffToken = '';

// NOTE: /v1/agents/execute resolves the agent by the `agentId` COLUMN (the
// AGENT-0001-style public identifier), not by the row primary key. Passing the row
// id returns 404 and would make an autonomy test pass without ever reaching the gate.
function req(body: Record<string, unknown>) {
  incoming.headers = new Headers({ authorization: `Bearer ${staffToken}` });
  return new NextRequest('http://localhost/api/v1/agents/execute', {
    method: 'POST',
    headers: { authorization: `Bearer ${staffToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function callExecute(body: Record<string, unknown>) {
  const route = (await import('@/app/api/v1/agents/execute/route')) as unknown as {
    POST: (r: NextRequest) => Promise<Response>;
  };
  const response = await route.POST(req(body));
  const text = await response.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* empty */
  }
  return { status: response.status, json, text };
}

beforeAll(async () => {
  real = await createRealDb('alo-exec-autonomy');

  await real.db.company.upsert({
    where: { id: 'exec-company' },
    update: {},
    create: { id: 'exec-company', name: 'Exec Co', slug: 'exec-co', status: 'active', accountType: 'internal' },
  });
  await real.db.department.upsert({
    where: { id: 'exec-dept' },
    update: {},
    create: { id: 'exec-dept', name: 'Exec Dept', slug: 'exec-dept' },
  });

  // Two agents, identical except for autonomy level.
  for (const [id, level] of [
    ['agent-observe', 1],
    ['agent-delegate', 3],
  ] as const) {
    await real.db.agent.create({
      data: {
        id,
        agentId: `AGENT-${id.toUpperCase()}`,
        name: id,
        slug: id,
        departmentId: 'exec-dept',
        departmentName: 'Exec Dept',
        purpose: 'fixture',
        companyId: 'exec-company',
        autonomyLevel: level,
      },
    });
  }

  const { hashPassword, createSessionToken } = await import('@/lib/auth');
  const staff = await real.db.user.create({
    data: {
      id: 'exec-staff',
      email: 'exec-staff@example.test',
      name: 'Exec Staff',
      passwordHash: await hashPassword('not-used-in-this-test-1234'),
      role: 'admin',
    },
  });
  // secureRoute resolves the tenant from a CompanyUser membership; without one the
  // handler fails with tenant_required before reaching any agent logic.
  await real.db.companyUser.create({
    data: { id: 'exec-membership', companyId: 'exec-company', userId: staff.id, role: 'admin' },
  });
  staffToken = await createSessionToken(staff.id);
}, 180_000);

afterAll(async () => {
  await real?.cleanup();
}, 60_000);

describe('autonomy gates execution', () => {
  it('refuses to execute a level-1 (observe) agent', async () => {
    executed.calls = 0;
    const res = await callExecute({ agentId: 'AGENT-AGENT-OBSERVE', task: 'summarise the inbox' });

    expect(res.status).toBe(403);
    // The engine must NOT have run. A gate that refuses after the side effect is
    // decoration, not a control.
    expect(executed.calls).toBe(0);
  });

  it('names the required approver in the refusal', async () => {
    const res = await callExecute({ agentId: 'AGENT-AGENT-OBSERVE', task: 'summarise the inbox' });
    expect(res.text).toMatch(/approval|not permitted/i);
    // agent.execute is moderate risk, so the approver is an organisation owner.
    expect(res.text.toLowerCase()).toContain('organization_owner');
  });

  it('permits a level-3 (delegate) agent and runs the engine', async () => {
    executed.calls = 0;
    const res = await callExecute({ agentId: 'AGENT-AGENT-DELEGATE', task: 'summarise the inbox' });
    expect(res.status).toBe(200);
    expect(executed.calls).toBe(1);
  });

  it('records an audit event for a refusal', async () => {
    const events = await real.db.auditEvent.findMany({
      where: { action: { startsWith: 'autonomy.' }, resourceId: 'agent-observe' },
    });
    expect(events.length).toBeGreaterThan(0);
    const latest = events[events.length - 1];
    const details = JSON.parse(latest.details) as Record<string, unknown>;
    expect(details.actionClass).toBe('agent.execute');
    expect(details.outcome).not.toBe('autonomous');
  });

  it('records an audit event for a permitted run', async () => {
    // Permitted runs must be recorded too — "what did this agent do unaided" is the
    // question a risk review asks, and it cannot be answered from refusals alone.
    const events = await real.db.auditEvent.findMany({
      where: { action: 'autonomy.autonomous', resourceId: 'agent-delegate' },
    });
    expect(events.length).toBeGreaterThan(0);
    expect(JSON.parse(events[0].details).autonomyLevel).toBe(3);
  });

  it('does not leak prompt or task text into the audit record', async () => {
    const marker = 'SECRET-TASK-TEXT-must-not-be-audited';
    await callExecute({ agentId: 'AGENT-AGENT-DELEGATE', task: marker });
    const events = await real.db.auditEvent.findMany({ where: { resourceId: 'agent-delegate' } });
    for (const event of events) {
      expect(event.details).not.toContain(marker);
    }
  });
});
