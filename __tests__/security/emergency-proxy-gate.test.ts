/**
 * F-01 regression: the request proxy freezes every state-changing `/api/**`
 * request while a global stop or read-only mode is engaged, or while the
 * emergency-control state cannot be read.
 *
 * Before this gate only 41 of 526 mutating route methods consulted the
 * emergency controls; the other 485 depended on which authentication helper the
 * route happened to use. The proxy sees every request, so one gate covers all
 * of them — and it must not be able to lock the owner out of the controls.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';

// The proxy reads the control state through the shared loader, which reads
// `Settings` rows whose key starts with `emergency`. No rows means no control
// is engaged; a rejected read means the state is unavailable and the gate must
// fail closed.
const settingsFindMany = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({
  db: {
    settings: {
      findMany: settingsFindMany,
    },
  },
}));

import { proxy, isEmergencyExemptApiRoute } from '@/proxy';

const SECRET = 'emergency-proxy-gate-test-secret-long-enough';

function internalToken(): string {
  return jwt.sign(
    { userId: 'staff-user', role: 'admin', jti: 'session-1', aud: 'internal' },
    SECRET,
    { algorithm: 'HS256', expiresIn: '5m' },
  );
}

function request(path: string, method = 'GET', headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`http://localhost${path}`, { method, headers });
}

function authed(path: string, method = 'GET'): NextRequest {
  return request(path, method, { authorization: `Bearer ${internalToken()}` });
}

function engage(key: string): void {
  settingsFindMany.mockResolvedValue([{ key, value: JSON.stringify({ enabled: true }) }]);
}

/** The proxy forwarded the request to the route handler. */
function forwarded(response: Response): boolean {
  return response.headers.get('x-middleware-next') === '1';
}

async function refusal(response: Response) {
  return {
    status: response.status,
    retryAfter: response.headers.get('retry-after'),
    cacheControl: response.headers.get('cache-control'),
    contentTypeOptions: response.headers.get('x-content-type-options'),
    body: (await response.json()) as {
      error: { code: string; details: { control: string } };
      success: boolean;
    },
  };
}

describe('isEmergencyExemptApiRoute', () => {
  it('exempts the control plane and the session lifecycle, exactly', () => {
    for (const path of [
      '/api/emergency',
      '/api/emergency/action',
      '/api/auth/login',
      '/api/auth/sso',
      '/api/auth/mfa/verify',
      '/api/auth/mfa/resend',
      '/api/auth/logout',
      '/api/auth/sessions',
      '/api/auth/password-change',
      '/api/auth/oauth/google',
      '/api/access-denied',
      '/api/cron',
    ]) {
      expect(isEmergencyExemptApiRoute(path), path).toBe(true);
    }
  });

  it('does not extend an exemption to a neighbouring route', () => {
    for (const path of [
      '/api/emergency/action/extra',
      '/api/emergency/',
      '/api/auth/register',
      '/api/auth/password-reset',
      '/api/auth/mfa/setup',
      '/api/auth/mfa/disable',
      '/api/auth/sessions/cleanup',
      '/api/auth/oauth/providers',
      '/api/auth/oauth/google/extra',
      '/api/auth/login-debug',
      '/api/cron/extra',
      '/api/users',
      '/api/v1/agents/execute',
      '/api/public/contact',
    ]) {
      expect(isEmergencyExemptApiRoute(path), path).toBe(false);
    }
  });
});

describe('the proxy emergency gate', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = SECRET;
    settingsFindMany.mockReset();
    settingsFindMany.mockResolvedValue([]);
  });

  it('lets every request through when no control is engaged', async () => {
    expect(forwarded(await proxy(authed('/api/internal/clients', 'POST')))).toBe(true);
    expect(forwarded(await proxy(request('/api/public/contact', 'POST')))).toBe(true);
    expect(forwarded(await proxy(authed('/api/internal/clients')))).toBe(true);
  });

  it('refuses state-changing API requests during a global stop and still allows reads', async () => {
    engage('emergency_global_stop');

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await proxy(authed('/api/internal/clients', method));
      const refused = await refusal(response);
      expect(refused.status, method).toBe(503);
      expect(refused.retryAfter, method).toBe('60');
      expect(refused.body.error.code, method).toBe('emergency_stop');
      expect(refused.body.error.details.control, method).toBe('global_stop');
      expect(refused.body.success, method).toBe(false);
      // A refusal must never be cached or sniffed into something else.
      expect(refused.cacheControl, method).toBe('private, no-store');
      expect(refused.contentTypeOptions, method).toBe('nosniff');
    }

    expect(forwarded(await proxy(authed('/api/internal/clients')))).toBe(true);
    expect(forwarded(await proxy(request('/api/health/live')))).toBe(true);
  });

  it('refuses state-changing requests in read-only mode, including public ones', async () => {
    engage('emergency_readonly');

    const publicForm = await refusal(await proxy(request('/api/public/contact', 'POST')));
    expect(publicForm.status).toBe(503);
    expect(publicForm.body.error.details.control).toBe('read_only');

    const agentUpdate = await refusal(await proxy(authed('/api/agents/agent-1', 'PATCH')));
    expect(agentUpdate.status).toBe(503);
    expect(agentUpdate.body.error.details.control).toBe('read_only');
  });

  it('honours the legacy console keys as well as the canonical ones', async () => {
    settingsFindMany.mockResolvedValue([
      { key: 'emergency:stop_all', value: JSON.stringify({ active: true }) },
    ]);
    const refused = await refusal(await proxy(authed('/api/internal/clients', 'POST')));
    expect(refused.status).toBe(503);
    expect(refused.body.error.details.control).toBe('global_stop');
  });

  it('fails closed when the control state cannot be read', async () => {
    settingsFindMany.mockRejectedValue(new Error('settings table unavailable'));

    const refused = await refusal(await proxy(authed('/api/internal/clients', 'POST')));
    expect(refused.status).toBe(503);
    expect(refused.body.error.details.control).toBe('state_unavailable');
    expect(forwarded(await proxy(authed('/api/internal/clients')))).toBe(true);
  });

  it('fails closed when the gate itself cannot be evaluated', async () => {
    // The gate is imported on demand. A governance module that cannot be
    // loaded, or an evaluation that throws, is not "no control engaged": a
    // gate that cannot answer must refuse, or every mutating route is open
    // again the moment the module has a fault.
    engage('emergency_global_stop');
    const governance = await import('@/lib/governance/http');
    const evaluate = vi.spyOn(governance, 'evaluateHttpEmergency').mockRejectedValue(new Error('governance unavailable'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const refused = await refusal(await proxy(authed('/api/internal/clients', 'POST')));
      expect(refused.status).toBe(503);
      expect(refused.retryAfter).toBe('60');
      expect(refused.cacheControl).toBe('private, no-store');
      expect(refused.contentTypeOptions).toBe('nosniff');
      expect(refused.body.error.code).toBe('emergency_stop');
      expect(refused.body.error.details.control).toBe('state_unavailable');
      expect(refused.body.success).toBe(false);

      // Reads still do not depend on the gate.
      expect(forwarded(await proxy(authed('/api/internal/clients')))).toBe(true);
    } finally {
      evaluate.mockRestore();
      logged.mockRestore();
    }
  });

  it('does not enforce the communication stop, which is route-aware', async () => {
    engage('emergency_stop_communication');
    expect(forwarded(await proxy(authed('/api/internal/clients', 'POST')))).toBe(true);
  });

  it('does not enforce the queue, GPU, paid or API-key controls', async () => {
    settingsFindMany.mockResolvedValue([
      { key: 'emergency_stop_queues', value: JSON.stringify({ enabled: true }) },
      { key: 'emergency_stop_gpu', value: JSON.stringify({ enabled: true }) },
      { key: 'emergency_disable_paid', value: JSON.stringify({ enabled: true }) },
      { key: 'emergency_block_apikeys', value: JSON.stringify({ enabled: true }) },
    ]);
    expect(forwarded(await proxy(authed('/api/internal/clients', 'POST')))).toBe(true);
  });

  it('keeps the control plane and the session lifecycle reachable during a stop', async () => {
    engage('emergency_global_stop');

    for (const path of [
      '/api/emergency',
      '/api/emergency/action',
      '/api/auth/login',
      '/api/auth/sso',
      '/api/auth/mfa/verify',
      '/api/auth/mfa/resend',
      '/api/auth/logout',
      '/api/auth/sessions',
      '/api/auth/password-change',
      '/api/auth/oauth/google',
      '/api/access-denied',
      '/api/cron',
    ]) {
      const response = await proxy(authed(path, 'POST'));
      expect(response.status, path).not.toBe(503);
      expect(forwarded(response), path).toBe(true);
    }
  });

  it('refuses the routes next to an exempt one', async () => {
    engage('emergency_global_stop');

    for (const path of [
      '/api/auth/register',
      '/api/auth/mfa/setup',
      '/api/auth/mfa/disable',
      '/api/auth/sessions/cleanup',
      '/api/auth/oauth/providers',
      '/api/cron/extra',
      '/api/emergency/action/extra',
    ]) {
      const response = await proxy(authed(path, 'POST'));
      expect(response.status, path).toBe(503);
    }
  });

  it('answers 401 to an unauthenticated caller during a stop, before the gate', async () => {
    engage('emergency_global_stop');
    const response = await proxy(request('/api/internal/clients', 'POST'));
    expect(response.status).toBe(401);
  });

  it('covers API-key callers and provider webhooks', async () => {
    engage('emergency_global_stop');

    const v1 = await refusal(
      await proxy(request('/api/v1/runs', 'POST', { 'x-api-key': 'alo_companykey12345' })),
    );
    expect(v1.status).toBe(503);

    const webhook = await refusal(await proxy(request('/api/whatsapp/webhook', 'POST')));
    expect(webhook.status).toBe(503);
  });

  it('leaves page routes to the CSRF check', async () => {
    engage('emergency_global_stop');
    // A page POST is not an API mutation: the CSRF check answers it, not the
    // emergency gate. `/login` is public, so the page-auth redirect does not
    // run first.
    const response = await proxy(request('/login', 'POST'));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'Invalid CSRF token' });
  });
});
