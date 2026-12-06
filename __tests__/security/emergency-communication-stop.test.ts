// @vitest-environment node
/**
 * The emergency-stop bypasses behind PR #108 findings F-02 and F-03.
 *
 * F-02: `stop_communication` was readable by the HTTP gate but nothing on the
 *        outbound paths consulted it — an agent could keep replying on WhatsApp,
 *        dialling, emailing the house address, mailing recovery codes, firing
 *        tenant webhooks, pushing operator notifications and sending SMS while
 *        the control was engaged.
 * F-03: the queue-service socket handler wrote `queueItem` rows directly, so a
 *        stopped queue still accepted work over the socket.
 *
 * Each test drives a real entry point — a route handler, a service, a socket
 * handler — against a real SQLite database with the production emergency-state
 * loader, and asserts that engaging the control stops the side effect while
 * leaving the internal record (lead, notification, delivery log) intact.
 * Nothing here is mocked except the network boundary and the mail transport.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createServer as createNetServer } from 'node:net';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Socket } from 'socket.io-client';
import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import { createRealDb, seedCompany, type RealDb } from '../helpers/real-db';
import { createSessionToken } from '@/lib/auth';
import { setEmergencyControl } from '@/lib/governance/emergency';
import { resetGovernanceStateCache } from '@/lib/governance/emergency-state';

// ─── Boundaries ──────────────────────────────────────────────────────────────

/** The session the route handlers authenticate with (cookie) or read (bearer). */
const auth = vi.hoisted(() => ({ token: '' }));

/** The mail transport: a real SMTP connection is the one thing a test may not open. */
const smtp = vi.hoisted(() => ({ send: vi.fn(async () => ({ success: true })) }));

/** The HTTP server the queue-service entry script creates at import time. */
const queueServer = vi.hoisted(() => ({ servers: [] as HttpServer[] }));

// `requireCompanyAuth()` reads the session cookie through `next/headers`, which
// only exists inside a request scope; the cookie carries a real session token.
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => (name === 'session-token' && auth.token ? { name, value: auth.token } : undefined),
  }),
}));

vi.mock('@/lib/email/smtp', () => ({
  SMTPEmailService: class {
    send = smtp.send;
  },
}));

// The webhook dispatcher validates the target with DNS pinning. The property
// under test is the emergency gate, not SSRF, so the network boundary is faked.
// The rest of the module (the URL guard the connectors use) stays real.
vi.mock('@/lib/security/ssrf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/security/ssrf')>();
  return {
    ...actual,
    checkSsrf: vi.fn(async () => ({ allowed: true })),
    checkRedirectSsrf: vi.fn(async () => ({ allowed: true })),
    fetchWithPinnedDns: vi.fn(async () => new Response('ok', { status: 200 })),
  };
});

// The queue-service entry script creates its HTTP server at module scope and
// starts listening on import. Capturing `createServer` lets the test close that
// server afterwards instead of leaving a port bound in the worker.
vi.mock('http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:http')>();
  const create = actual.createServer as unknown as (...args: unknown[]) => HttpServer;
  return {
    ...actual,
    createServer: (...args: unknown[]) => {
      const server = create(...args);
      queueServer.servers.push(server);
      return server;
    },
  };
});

// ─── Fixture ─────────────────────────────────────────────────────────────────

let real: RealDb;
let db: PrismaClient;
let companyId: string;

const OWNER = { userId: 'f02-owner', email: 'owner@f02.test', role: 'super_admin', name: 'F02 Owner' };
const LIFT = 'F-02 regression test: channel verified, lifting control';
const SERVICE_TOKEN = 'f03-queue-service-token-0123456789abcdef0123456789';

/** Flip a control, then make sure the very next read in this process sees it. */
async function engage(control: string) {
  await setEmergencyControl({ control, enabled: true, actor: OWNER });
  resetGovernanceStateCache();
}

/** Leave the next test with no control engaged and no state left over. */
async function clearControls() {
  await db.settings.deleteMany({ where: { key: { startsWith: 'emergency' } } });
  resetGovernanceStateCache();
}

beforeAll(async () => {
  real = await createRealDb('f02-communication-stop');
  db = real.db;
  const company = await seedCompany(db, 'F02');
  companyId = company.id;
  await db.user.create({
    data: { id: OWNER.userId, email: OWNER.email, name: OWNER.name, role: 'super_admin', passwordHash: 'x', isActive: true },
  });
  await db.companyUser.create({ data: { userId: OWNER.userId, companyId, role: 'owner' } });
  // The account the password-recovery tests address. `passwordHash` is a
  // required column; the value is irrelevant because recovery never checks it.
  await db.user.create({
    data: { id: 'f02-reset-user', email: 'reset-me@f02.test', name: 'Reset Me', role: 'member', passwordHash: 'x', isActive: true },
  });
  auth.token = await createSessionToken(OWNER.userId);
}, 90_000);

afterAll(async () => {
  await real?.cleanup();
});

beforeEach(async () => {
  await clearControls();
  await db.settings.deleteMany({ where: { key: { startsWith: 'whatsapp:' } } });
  await db.settings.deleteMany({ where: { key: { startsWith: 'recovery:v2:' } } });
  smtp.send.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetGovernanceStateCache();
});

function jsonRequest(url: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function responseBody(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { raw: text };
  }
}

/** A 503 from the shared emergency gate: retry-after, stable code, named control. */
async function expectEmergencyStop(response: Response, control: string) {
  expect(response.status).toBe(503);
  expect(response.headers.get('retry-after')).toBe('60');
  expect(await responseBody(response)).toMatchObject({
    error: { code: 'emergency_stop', details: { control } },
    success: false,
  });
}

/** An outage of the emergency-state table: every gate must fail closed. */
function settingsOutage() {
  const outage = vi.spyOn(db.settings, 'findMany').mockRejectedValue(new Error('settings table unavailable'));
  resetGovernanceStateCache();
  return outage;
}

// ─── F-02 · WhatsApp inbox reply ─────────────────────────────────────────────

describe('F-02 · WhatsApp inbox reply', () => {
  const phoneNumberId = '15550001111';
  const contact = '+8801700000001';

  async function seedConversation(): Promise<string> {
    await db.settings.create({
      data: {
        key: 'whatsapp:numbers',
        type: 'json',
        value: JSON.stringify([{ phoneNumberId, accessToken: 'test-token', isDefault: true, companyId }]),
      },
    });
    const { recordInboundMessage } = await import('@/lib/whatsapp/inbox');
    return recordInboundMessage({ phoneNumberId, contact, content: 'hello', messageId: 'wamid.f02' });
  }

  function reply(conversationId: string, text: string) {
    return import('@/app/api/whatsapp/inbox/[id]/route').then(({ POST }) =>
      POST(jsonRequest('https://alolabs.test/api/whatsapp/inbox/1', { text }), {
        params: Promise.resolve({ id: conversationId }),
      }),
    );
  }

  it('sends the reply normally, and sends nothing while communication is stopped', async () => {
    const conversationId = await seedConversation();
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.reply' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const inbound = await db.conversationMessage.count();
    const sent = await reply(conversationId, 'Thanks for reaching out');
    expect(sent.status).toBe(201);
    expect(await responseBody(sent)).toMatchObject({ success: true, messageId: 'wamid.reply' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(await db.conversationMessage.count()).toBe(inbound + 1);

    await engage('stop_communication');
    const stopped = await reply(conversationId, 'One more thing');
    await expectEmergencyStop(stopped, 'stop_communication');
    // Nothing left the platform and nothing was written as if it had.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(await db.conversationMessage.count()).toBe(inbound + 1);
  });

  it('fails closed when the emergency state cannot be read', async () => {
    const conversationId = await seedConversation();
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const outage = settingsOutage();
    try {
      const response = await reply(conversationId, 'hi');
      await expectEmergencyStop(response, 'state_unavailable');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      // Always lift the outage: a failed assertion must not make every later
      // test in this file read an unreadable emergency state.
      outage.mockRestore();
      resetGovernanceStateCache();
    }
  });

  it('still answers 401 to an anonymous caller, whatever the emergency state', async () => {
    const conversationId = await seedConversation();
    const saved = auth.token;
    auth.token = '';
    try {
      const anonymous = await reply(conversationId, 'hi');
      expect(anonymous.status).toBe(401);
      await engage('stop_communication');
      expect((await reply(conversationId, 'hi')).status).toBe(401);
    } finally {
      auth.token = saved;
    }
  });
});

// ─── F-02 · voice dialling ───────────────────────────────────────────────────

describe('F-02 · voice dialling', () => {
  const dial = {
    companyId: '',
    direction: 'outbound' as const,
    from: '+15550002222',
    to: '+8801700000002',
    provider: 'sandbox',
    sandboxBehavior: 'answer' as const,
  };

  it('startCall creates no call session while communication is stopped', async () => {
    const { startCall } = await import('@/lib/voice/call-service');
    const input = { ...dial, companyId };

    const started = await startCall(input);
    expect(started.id).toBeTruthy();
    expect(started.simulated).toBe(true);

    await engage('stop_communication');
    const sessions = await db.callSession.count();
    const events = await db.callEvent.count();
    await expect(startCall(input)).rejects.toMatchObject({
      name: 'EmergencyStopError',
      status: 503,
      code: 'emergency_stop',
    });
    // The gate runs before the session row, so a stop leaves nothing to reconcile.
    expect(await db.callSession.count()).toBe(sessions);
    expect(await db.callEvent.count()).toBe(events);
  });

  it('startCall refuses during a global stop, in read-only mode, and when the state is unreadable', async () => {
    const { startCall } = await import('@/lib/voice/call-service');
    const input = { ...dial, companyId };

    await engage('global_stop');
    await expect(startCall(input)).rejects.toMatchObject({ code: 'emergency_stop' });
    await clearControls();

    await engage('read_only');
    await expect(startCall(input)).rejects.toMatchObject({ code: 'emergency_stop' });
    await clearControls();

    const outage = settingsOutage();
    try {
      await expect(startCall(input)).rejects.toMatchObject({ code: 'emergency_stop' });
    } finally {
      outage.mockRestore();
      resetGovernanceStateCache();
    }
  });

  it('does not over-gate: an unrelated control leaves the dialler working', async () => {
    const { startCall } = await import('@/lib/voice/call-service');
    await engage('stop_queues');
    const started = await startCall({ ...dial, companyId });
    expect(started.id).toBeTruthy();
  });

  it('the manual dial route answers 503 before it touches the database', async () => {
    const { POST } = await import('@/app/api/voice/calls/route');
    await engage('stop_communication');
    const sessions = await db.callSession.count();
    const response = await POST(jsonRequest('https://alolabs.test/api/voice/calls', { to: '+8801700000002' }));
    await expectEmergencyStop(response, 'stop_communication');
    expect(await db.callSession.count()).toBe(sessions);
  });

  it('the v1 dial route answers 503 with the v1 error envelope', async () => {
    const { POST } = await import('@/app/api/v1/voice/calls/route');
    await engage('stop_communication');
    const sessions = await db.callSession.count();
    const response = await POST(
      jsonRequest(
        'https://alolabs.test/api/v1/voice/calls',
        { to: '+8801700000002' },
        { authorization: `Bearer ${auth.token}` },
      ),
    );
    expect(response.status).toBe(503);
    expect(await responseBody(response)).toMatchObject({
      success: false,
      error: { code: 'EMERGENCY_STOP' },
    });
    expect(await db.callSession.count()).toBe(sessions);
  });

  // The route-level check and the service chokepoint read the state at
  // different moments, and in production often in different processes: a stop
  // engaged between the two must still reach the caller as the same refusal.
  // Both wrappers are exercised with the service throwing directly.

  it('the voice route wrapper turns a service-layer refusal into the canonical 503', async () => {
    const { withCompany } = await import('@/lib/voice/api-helpers');
    const { EmergencyStopError } = await import('@/lib/governance/http');

    const response = await withCompany(async () => {
      throw new EmergencyStopError({
        allowed: false,
        control: 'stop_communication',
        reason: 'External communication is suspended platform-wide.',
      });
    });

    await expectEmergencyStop(response, 'stop_communication');
  });

  it('the v1 wrapper turns a service-layer refusal into the v1 503 envelope', async () => {
    const { v1Handler } = await import('@/lib/v1');
    const { EmergencyStopError } = await import('@/lib/governance/http');

    const handler = v1Handler(async () => {
      throw new EmergencyStopError({
        allowed: false,
        control: 'stop_communication',
        reason: 'External communication is suspended platform-wide.',
      });
    });
    const response = await handler(
      jsonRequest(
        'https://alolabs.test/api/v1/voice/calls',
        { to: '+8801700000002' },
        { authorization: `Bearer ${auth.token}` },
      ),
    );

    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('60');
    expect(await responseBody(response)).toMatchObject({
      success: false,
      error: { code: 'emergency_stop', details: { control: 'stop_communication' } },
    });
  });
});

// ─── F-02 · public contact form ──────────────────────────────────────────────

describe('F-02 · public contact form', () => {
  const submission = {
    name: 'Alo Customer',
    email: 'customer@example.test',
    company: 'Customer Co',
    message: 'We would like a demo of the platform.',
  };

  async function seedMailAccount() {
    const value = JSON.stringify({
      email: 'hello@alolabs.test',
      smtp: { host: 'smtp.alolabs.test', port: 587 },
      auth: { user: 'hello@alolabs.test', pass: 'not-a-real-secret' },
      isActive: true,
    });
    await db.settings.upsert({
      where: { key: 'email:account:primary' },
      create: { key: 'email:account:primary', type: 'json', value },
      update: { value },
    });
  }

  const submit = () =>
    import('@/app/api/public/contact/route').then(({ POST }) =>
      POST(jsonRequest('https://alolabs.test/api/public/contact', submission)),
    );

  beforeEach(async () => {
    await db.crmNote.deleteMany({});
    await db.crmContact.deleteMany({});
  });

  it('records the lead and notifies the house address when nothing is engaged', async () => {
    await seedMailAccount();
    const response = await submit();
    expect(response.status).toBe(200);
    expect(await responseBody(response)).toMatchObject({ ok: true, delivered: true });
    expect(await db.crmContact.count()).toBe(1);
    expect(smtp.send).toHaveBeenCalledTimes(1);
  });

  it('records the lead but sends no notification while communication is stopped', async () => {
    await seedMailAccount();
    await engage('stop_communication');
    const response = await submit();
    expect(response.status).toBe(200);
    const body = await responseBody(response);
    expect(body).toMatchObject({ ok: true, delivered: false });
    // The public reply names no control: an anonymous caller is told the lead
    // was recorded, not that an incident is on.
    expect(JSON.stringify(body)).not.toMatch(/emergency|stop_communication|global_stop|read.only/i);
    expect(smtp.send).not.toHaveBeenCalled();
    // A stop on outbound mail must not lose the enquiry.
    expect(await db.crmContact.count()).toBe(1);
    expect(await db.crmNote.count()).toBe(1);
  });

  it('refuses the submission with a generic 503 during a global stop, and records nothing', async () => {
    await seedMailAccount();
    await engage('global_stop');
    const response = await submit();
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('60');
    const body = await responseBody(response);
    expect(body).toMatchObject({ ok: false });
    expect(JSON.stringify(body)).not.toMatch(/emergency|stop_communication|global_stop|read.only/i);
    expect(await db.crmContact.count()).toBe(0);
    expect(smtp.send).not.toHaveBeenCalled();
  });
});

// ─── F-02 · password reset ───────────────────────────────────────────────────

describe('F-02 · password reset', () => {
  const email = 'reset-me@f02.test';
  const tokenKey = `recovery:v2:${createHash('sha256').update(email).digest('hex')}`;

  const requestReset = (address: string) =>
    import('@/app/api/auth/password-reset/route').then(({ POST }) =>
      POST(jsonRequest('https://alolabs.test/api/auth/password-reset', { email: address })),
    );

  beforeEach(() => {
    vi.stubEnv('SMTP_HOST', 'smtp.alolabs.test');
    vi.stubEnv('SMTP_USER', 'hello@alolabs.test');
    vi.stubEnv('SMTP_PASS', 'not-a-real-secret');
  });

  it('mints no recovery code and sends no mail while communication is stopped', async () => {
    const started = await requestReset(email);
    expect(started.status).toBe(200);
    expect(await db.settings.findUnique({ where: { key: tokenKey } })).not.toBeNull();
    expect(smtp.send).toHaveBeenCalledTimes(1);

    await engage('stop_communication');
    const stopped = await requestReset(email);
    expect(stopped.status).toBe(503);
    expect(stopped.headers.get('retry-after')).toBe('60');
    const body = await responseBody(stopped);
    expect(body).toMatchObject({ success: false, error: 'SERVICE_UNAVAILABLE' });
    expect(JSON.stringify(body)).not.toMatch(/emergency|stop_communication|global_stop|read.only/i);
    // The code that existed is untouched and no second one was minted: the
    // refusal happens before a credential is created.
    expect(smtp.send).toHaveBeenCalledTimes(1);
    expect(await db.settings.count({ where: { key: tokenKey } })).toBe(1);
  });

  it('does not reveal whether the address exists while stopped', async () => {
    await engage('stop_communication');

    const known = await requestReset(email);
    const unknown = await requestReset('nobody@f02.test');
    expect(known.status).toBe(503);
    expect(unknown.status).toBe(503);
    expect(await responseBody(known)).toEqual(await responseBody(unknown));
    expect(smtp.send).not.toHaveBeenCalled();
  });

  it('refuses during a global stop before it looks at the address', async () => {
    await engage('global_stop');
    const response = await requestReset('nobody@f02.test');
    expect(response.status).toBe(503);
    expect(await responseBody(response)).toMatchObject({ error: 'SERVICE_UNAVAILABLE' });
    expect(await db.settings.count({ where: { key: { startsWith: 'recovery:v2:' } } })).toBe(0);
  });

  it('refuses to rotate the password with a valid code during a global stop, and keeps the code', async () => {
    // The other half of the endpoint: nothing is sent here, so only the
    // state-changing gate stands between a stop and a rotated credential.
    const { POST } = await import('@/app/api/auth/password-reset/route');
    const code = 'a'.repeat(64);
    await db.settings.create({
      data: { key: tokenKey, value: createHash('sha256').update(code).digest('hex'), type: 'string' },
    });
    const before = await db.user.findUniqueOrThrow({ where: { email }, select: { passwordHash: true } });
    const body = { email, token: code, newPassword: 'Str0ng-Passw0rd!x9' };

    await engage('global_stop');
    const refused = await POST(jsonRequest('https://alolabs.test/api/auth/password-reset', body));
    expect(refused.status).toBe(503);
    expect(refused.headers.get('retry-after')).toBe('60');
    expect(await responseBody(refused)).toMatchObject({ success: false, error: 'SERVICE_UNAVAILABLE' });
    expect(await db.settings.count({ where: { key: tokenKey } })).toBe(1);
    expect(
      (await db.user.findUniqueOrThrow({ where: { email }, select: { passwordHash: true } })).passwordHash,
    ).toBe(before.passwordHash);

    // With the control lifted the same request succeeds and consumes the code.
    await clearControls();
    const applied = await POST(jsonRequest('https://alolabs.test/api/auth/password-reset', body));
    expect(applied.status).toBe(200);
    expect(await db.settings.count({ where: { key: tokenKey } })).toBe(0);
    expect(
      (await db.user.findUniqueOrThrow({ where: { email }, select: { passwordHash: true } })).passwordHash,
    ).not.toBe(before.passwordHash);
  });
});

// ─── F-02 · webhook dispatcher ───────────────────────────────────────────────

describe('F-02 · webhook dispatcher', () => {
  const event = { eventType: 'agent.completed', companyId: '', payload: { agentId: 'a1' } };

  async function seedWebhook(url = 'https://hooks.customer.test/events') {
    return db.webhookConfig.create({
      data: { companyId, name: `Customer endpoint ${url}`, url, events: '["agent.completed"]' },
    });
  }

  it('delivers normally, then records a failed delivery and makes no request while stopped', async () => {
    const { dispatchToWebhook } = await import('@/lib/webhooks/dispatcher');
    const { fetchWithPinnedDns } = await import('@/lib/security/ssrf');
    const post = vi.mocked(fetchWithPinnedDns);
    post.mockClear();
    const config = await seedWebhook();

    const sent = await dispatchToWebhook(config.id, { ...event, companyId });
    expect(sent).toMatchObject({ delivered: true, attempts: 1 });
    expect(post).toHaveBeenCalledTimes(1);
    expect(await db.webhookDeliveryLog.count({ where: { webhookId: config.id } })).toBe(1);

    await engage('stop_communication');
    const stopped = await dispatchToWebhook(config.id, { ...event, companyId });
    expect(stopped).toMatchObject({ delivered: false, attempts: 0 });
    expect(stopped.lastError).toMatch(/communication is suspended/i);
    expect(post).toHaveBeenCalledTimes(1);

    // The refusal is observable: a failed delivery row, not a silent drop.
    const failed = await db.webhookDeliveryLog.findFirstOrThrow({
      where: { webhookId: config.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(failed).toMatchObject({ status: 'failed', attempts: 0, lastError: stopped.lastError });
  });

  it('checks the tenant before the emergency state, so the reason never crosses tenants', async () => {
    const { dispatchToWebhook } = await import('@/lib/webhooks/dispatcher');
    const config = await seedWebhook('https://hooks.other-tenant.test/events');
    await engage('stop_communication');

    const result = await dispatchToWebhook(config.id, { ...event, companyId: 'some-other-company' });
    expect(result).toMatchObject({ delivered: false, lastError: 'tenant mismatch' });
    expect(await db.webhookDeliveryLog.count({ where: { webhookId: config.id } })).toBe(0);

    const missing = await dispatchToWebhook('does-not-exist', { ...event, companyId });
    expect(missing).toMatchObject({ delivered: false, lastError: 'webhook inactive or not found' });
  });
});

// ─── F-02 · operator notifications ───────────────────────────────────────────

describe('F-02 · operator notifications', () => {
  const notify = (dedupeKey: string) =>
    import('@/lib/notifications/operator').then(({ notifyOperator }) =>
      notifyOperator({
        companyId,
        type: 'run.failed',
        title: 'Budget threshold reached',
        message: 'Spend passed 80% of the monthly cap.',
        dedupeKey,
      }),
    );

  beforeEach(() => {
    vi.stubEnv('OPERATOR_WEBHOOK_URL', 'https://ops.example.test/hook');
  });

  it('stores the notification but pushes nothing while communication is stopped', async () => {
    const fetchSpy = vi.fn(async () => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);

    const first = await notify('f02-first');
    expect(first).toMatchObject({ created: true, delivery: 'delivered' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await engage('stop_communication');
    const second = await notify('f02-second');
    // The in-app record is written either way: it is what the dashboard reads.
    expect(second).toMatchObject({ created: true, delivery: 'skipped' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const stored = await db.notification.findUniqueOrThrow({ where: { id: second.id! } });
    expect(JSON.parse(stored.metadata!).delivery.lastError).toMatch(/communication is suspended/i);

    // ...and the suppression is recoverable: once the control is lifted the
    // retry path pushes exactly the notification that was held back.
    await setEmergencyControl({ control: 'stop_communication', enabled: false, reason: LIFT, actor: OWNER });
    resetGovernanceStateCache();
    const { retryFailedDeliveries } = await import('@/lib/notifications/operator');
    expect(await retryFailedDeliveries(companyId)).toEqual({ retried: 1, delivered: 1 });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('stores the notification and pushes nothing when no webhook is configured', async () => {
    vi.stubEnv('OPERATOR_WEBHOOK_URL', '');
    const fetchSpy = vi.fn(async () => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const result = await notify('f02-no-webhook');
    expect(result).toMatchObject({ created: true, delivery: 'skipped' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

// ─── F-02 · httpSMS connector ────────────────────────────────────────────────

describe('F-02 · httpSMS connector', () => {
  it('refuses to send, with a 503 result, while communication is stopped', async () => {
    const { httpsmsSendSms } = await import('@/lib/integrations');
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ id: 'm1', status: 'queued' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    const ctx = {
      companyId,
      credential: {
        baseUrl: 'https://crm.example.com',
        apiKey: 'test-key',
        extras: { ownerPhoneNumber: '+8801700000000' },
      },
    } as never;

    const sent = await httpsmsSendSms(ctx, { to: '+8801700000003', content: 'Your code is 123456' });
    expect(sent.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await engage('stop_communication');
    const stopped = await httpsmsSendSms(ctx, { to: '+8801700000003', content: 'Your code is 123456' });
    expect(stopped).toMatchObject({ ok: false, httpStatus: 503 });
    expect(stopped.error).toMatch(/communication is suspended/i);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

// ─── F-03 · queue-service socket enqueue ─────────────────────────────────────

describe('F-03 · queue-service socket enqueue', () => {
  let server: HttpServer | undefined;
  let port = 0;

  async function freePort(): Promise<number> {
    const probe = createNetServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const address = probe.address() as AddressInfo;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    return address.port;
  }

  async function waitForListening(target: HttpServer): Promise<void> {
    if (target.listening) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('queue-service did not start listening')), 10_000);
      target.once('listening', () => {
        clearTimeout(timer);
        resolve();
      });
      target.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  beforeAll(async () => {
    port = await freePort();
    vi.stubEnv('QUEUE_PORT', String(port));
    vi.stubEnv('SOCKET_BIND_HOST', '127.0.0.1');
    await import('../../mini-services/queue-service/index');
    server = queueServer.servers.at(-1);
    expect(server, 'the queue-service entry script did not create an HTTP server').toBeDefined();
    await waitForListening(server!);
  }, 60_000);

  afterAll(async () => {
    if (server?.listening) {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
  });

  async function connect(): Promise<Socket> {
    // The service token is read from the environment on every handshake.
    vi.stubEnv('QUEUE_SERVICE_TOKEN', SERVICE_TOKEN);
    const { io: client } = await import('socket.io-client');
    const socket = client(`http://127.0.0.1:${port}`, {
      path: '/queue/socket.io',
      transports: ['websocket'],
      forceNew: true,
      auth: { token: SERVICE_TOKEN },
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('socket connect timeout')), 10_000);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once('connect_error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    return socket;
  }

  function enqueue(socket: Socket, queue: string, jobType: string): Promise<{ id?: string; error?: string }> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ error: 'TIMEOUT' }), 10_000);
      const done = (value: { id?: string; error?: string }) => {
        clearTimeout(timer);
        socket.off('job:queued', onQueued);
        socket.off('job:error', onError);
        resolve(value);
      };
      const onQueued = (payload: { item: { id: string } }) => done({ id: payload.item.id });
      const onError = (payload: { error?: string }) => done({ error: payload.error });
      socket.on('job:queued', onQueued);
      socket.on('job:error', onError);
      socket.emit('job:enqueue', { queue, jobType, payload: { hello: 'world' } });
    });
  }

  /**
   * A refusal reaches the client before the handler has finished, so "no row
   * was created" cannot be asserted the moment `job:error` arrives: a handler
   * that reported the refusal and then wrote the row anyway would pass. Every
   * accepted enqueue broadcasts `job:queued`, so this waits for that broadcast
   * and fails if one arrives.
   */
  function expectNothingQueued(socket: Socket, windowMs = 500): Promise<void> {
    return new Promise((resolve, reject) => {
      const onQueued = () => {
        clearTimeout(timer);
        reject(new Error('a refused enqueue still queued the job'));
      };
      const timer = setTimeout(() => {
        socket.off('job:queued', onQueued);
        resolve();
      }, windowMs);
      socket.once('job:queued', onQueued);
    });
  }

  it('accepts work while queues run and refuses it while they are stopped', async () => {
    const queue = await db.jobQueue.create({ data: { name: 'f03-socket', isActive: true, concurrency: 1 } });
    const socket = await connect();
    try {
      const accepted = await enqueue(socket, queue.name, 'agentos.run');
      expect(accepted.error).toBeUndefined();
      expect(accepted.id).toBeTruthy();
      expect(await db.queueItem.count({ where: { queueId: queue.id } })).toBe(1);

      await engage('stop_queues');
      const refused = await enqueue(socket, queue.name, 'agentos.run');
      expect(refused).toMatchObject({ error: 'QUEUE_STOPPED' });
      await expectNothingQueued(socket);
      expect(await db.queueItem.count({ where: { queueId: queue.id } })).toBe(1);

      await setEmergencyControl({ control: 'stop_queues', enabled: false, reason: LIFT, actor: OWNER });
      resetGovernanceStateCache();
      const afterLift = await enqueue(socket, queue.name, 'agentos.run');
      expect(afterLift.error).toBeUndefined();
      expect(await db.queueItem.count({ where: { queueId: queue.id } })).toBe(2);
    } finally {
      socket.disconnect();
    }
  });

  it('refuses GPU-class work while GPU jobs are stopped', async () => {
    const queue = await db.jobQueue.create({ data: { name: 'f03-socket-gpu', isActive: true, concurrency: 1 } });
    const socket = await connect();
    try {
      await engage('stop_gpu');
      expect(await enqueue(socket, queue.name, 'gpu.render')).toMatchObject({ error: 'QUEUE_STOPPED' });
      // The row is stored with the trimmed type, so a padded GPU job is a real
      // GPU job: the gate has to classify it the same way.
      expect(await enqueue(socket, queue.name, ' gpu.render ')).toMatchObject({ error: 'QUEUE_STOPPED' });
      expect(await enqueue(socket, queue.name, 'agentos.run')).toMatchObject({ id: expect.any(String) });
      await expectNothingQueued(socket);
      expect(await db.queueItem.count({ where: { queueId: queue.id } })).toBe(1);
    } finally {
      socket.disconnect();
    }
  });

  it('refuses work while the emergency state cannot be read', async () => {
    const queue = await db.jobQueue.create({ data: { name: 'f03-socket-unavailable', isActive: true, concurrency: 1 } });
    const socket = await connect();
    const outage = settingsOutage();
    try {
      expect(await enqueue(socket, queue.name, 'agentos.run')).toMatchObject({ error: 'QUEUE_STOPPED' });
      await expectNothingQueued(socket);
      expect(await db.queueItem.count({ where: { queueId: queue.id } })).toBe(0);
    } finally {
      outage.mockRestore();
      resetGovernanceStateCache();
      socket.disconnect();
    }
    // The same socket works again once the state is readable and nothing is engaged.
    const reconnected = await connect();
    try {
      expect(await enqueue(reconnected, queue.name, 'agentos.run')).toMatchObject({ id: expect.any(String) });
    } finally {
      reconnected.disconnect();
    }
  });

  it('refuses an unauthenticated socket whatever the emergency state', async () => {
    const { io: client } = await import('socket.io-client');
    const socket = client(`http://127.0.0.1:${port}`, { path: '/queue/socket.io', transports: ['websocket'], forceNew: true });
    try {
      const error = await new Promise<Error>((resolve) => {
        const timer = setTimeout(() => resolve(new Error('TIMEOUT')), 10_000);
        socket.once('connect_error', (err: Error) => {
          clearTimeout(timer);
          resolve(err);
        });
      });
      expect(error.message).toMatch(/authentication required/i);
    } finally {
      socket.disconnect();
    }
  });
});
