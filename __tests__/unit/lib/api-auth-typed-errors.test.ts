/**
 * Typed authorisation failures in `src/lib/api-auth.ts`, and the wrappers that
 * consume them.
 *
 * Before this change every guard threw a bare `Error('Unauthorized')` or
 * `Error('Forbidden')`, and each of the ~260 routes that import the module
 * decided the HTTP status by comparing that string (or by catching everything
 * and answering 401). A route that forgot the comparison turned a refusal into
 * a 500, and a route that caught everything turned a real server error into
 * "log in again". The guards now throw `ApiAuthError`, which carries the status
 * and a machine-readable code while keeping the exact legacy message, and the
 * shared wrappers map it without inspecting strings.
 *
 * These tests pin the contract: the status and code of every refusal, the
 * unchanged messages, `apiAuthErrorResponse` returning `null` for anything that
 * is not an authorisation failure, and the `withCompany` mapping (401, 403, the
 * service-layer emergency stop, and a genuine server error staying a 500).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  session: null as null | { userId: string },
  user: null as null | { id: string; email: string; name: string; role: string; isActive: boolean },
  memberships: [] as Array<{ companyId: string; role: string }>,
  companies: [] as Array<{ id: string; slug: string }>,
  emergencyRows: [] as Array<{ key: string; value: string }>,
}));

// `requireCompanyAuth()` takes no request, so the guards read the ambient
// headers. A bearer token is present unless a test builds its own request.
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ authorization: 'Bearer test-token' }),
  cookies: async () => ({ get: () => undefined }),
}));

vi.mock('@/lib/auth', () => ({
  verifySessionToken: vi.fn(async () => state.session),
}));

vi.mock('@/lib/db', () => ({
  db: {
    user: { findUnique: vi.fn(async () => state.user) },
    companyUser: { findMany: vi.fn(async () => state.memberships) },
    company: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; slug?: string } }) =>
        state.companies.find((company) => company.id === where.id || company.slug === where.slug) ?? null,
      ),
    },
    // The emergency state loader reads `Settings` rows whose key starts with
    // `emergency`; an empty list means no control is engaged.
    settings: { findMany: vi.fn(async () => state.emergencyRows) },
  },
}));

import {
  ApiAuthError,
  apiAuthErrorResponse,
  requireAuth,
  requireCompanyAdmin,
  requireCompanyAuth,
  requireCompanyRole,
  requireRole,
} from '@/lib/api-auth';
import { withCompany } from '@/lib/voice/api-helpers';
import { assertHttpEmergency } from '@/lib/governance/http';

function post(headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('https://alolabs.test/api/voice/calls', { method: 'POST', headers });
}

async function refusal(promise: Promise<unknown>): Promise<ApiAuthError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiAuthError);
    expect(error).toBeInstanceOf(Error);
    return error as ApiAuthError;
  }
  throw new Error('the guard resolved; it was expected to refuse');
}

beforeEach(() => {
  state.session = { userId: 'user-1' };
  state.user = { id: 'user-1', email: 'ops@alolabs.test', name: 'Ops', role: 'admin', isActive: true };
  state.memberships = [{ companyId: 'company-1', role: 'member' }];
  state.companies = [{ id: 'company-1', slug: 'acme' }];
  state.emergencyRows = [];
});

describe('every guard refusal is an ApiAuthError with the legacy message', () => {
  it('answers 401 UNAUTHORIZED when no credential is presented', async () => {
    const error = await refusal(requireAuth(post()));
    expect(error.status).toBe(401);
    expect(error.code).toBe('UNAUTHORIZED');
    expect(error.message).toBe('Unauthorized');
    expect(error.name).toBe('ApiAuthError');
  });

  it('answers 401 UNAUTHORIZED when the session is expired, revoked or unknown', async () => {
    state.session = null;
    const error = await refusal(requireAuth(post({ authorization: 'Bearer stale' })));
    expect(error.status).toBe(401);
    expect(error.code).toBe('UNAUTHORIZED');
  });

  it('never falls back to a weaker identity for a non-internal account', async () => {
    state.user = { ...state.user!, role: 'customer' };
    const error = await refusal(requireAuth(post({ authorization: 'Bearer test-token' })));
    expect(error.status).toBe(401);
    expect(error.code).toBe('UNAUTHORIZED');
  });

  it('treats a named company as a request, not an authority', async () => {
    // `company-2` exists, but the caller holds no membership for it.
    state.companies = [...state.companies, { id: 'company-2', slug: 'other' }];
    const error = await refusal(requireAuth(post({ authorization: 'Bearer test-token', 'x-company-id': 'company-2' })));
    expect(error.status).toBe(401);
    expect(error.code).toBe('UNAUTHORIZED');
  });

  it('answers 403 COMPANY_REQUIRED when no company can be resolved', async () => {
    state.memberships = [];
    const error = await refusal(requireCompanyAuth());
    expect(error.status).toBe(403);
    expect(error.code).toBe('COMPANY_REQUIRED');
    expect(error.message).toBe('Forbidden');
  });

  it('answers 403 COMPANY_REQUIRED when the company is ambiguous', async () => {
    state.memberships = [
      { companyId: 'company-1', role: 'member' },
      { companyId: 'company-2', role: 'admin' },
    ];
    state.companies = [...state.companies, { id: 'company-2', slug: 'other' }];
    const error = await refusal(requireCompanyAuth());
    expect(error.status).toBe(403);
    expect(error.code).toBe('COMPANY_REQUIRED');
  });

  it('answers 403 COMPANY_ROLE_REQUIRED when the membership role is not named', async () => {
    const error = await refusal(requireCompanyRole('admin', 'owner'));
    expect(error.status).toBe(403);
    expect(error.code).toBe('COMPANY_ROLE_REQUIRED');
    expect(error.message).toBe('Forbidden');
  });

  it('answers 403 COMPANY_ADMIN_REQUIRED for a member who is not an owner or admin', async () => {
    const error = await refusal(requireCompanyAdmin());
    expect(error.status).toBe(403);
    expect(error.code).toBe('COMPANY_ADMIN_REQUIRED');
    expect(error.message).toBe('Forbidden');
  });

  it('answers 403 ROLE_REQUIRED when the platform role is not named', async () => {
    const error = await refusal(requireRole('super_admin'));
    expect(error.status).toBe(403);
    expect(error.code).toBe('ROLE_REQUIRED');
    expect(error.message).toBe('Forbidden');
  });

  it('still resolves for an authorised caller', async () => {
    await expect(requireAuth(post({ authorization: 'Bearer test-token' }))).resolves.toMatchObject({ userId: 'user-1' });
    await expect(requireCompanyAuth()).resolves.toMatchObject({ companyId: 'company-1', companyRole: 'member' });
    await expect(requireCompanyRole('member')).resolves.toMatchObject({ companyId: 'company-1' });
    await expect(requireRole('admin')).resolves.toMatchObject({ role: 'admin' });
    state.memberships = [{ companyId: 'company-1', role: 'owner' }];
    await expect(requireCompanyAdmin()).resolves.toMatchObject({ companyId: 'company-1' });
  });
});

describe('apiAuthErrorResponse', () => {
  it('maps an ApiAuthError to its status, code and unchanged message', () => {
    expect(apiAuthErrorResponse(new ApiAuthError(401, 'UNAUTHORIZED', 'Unauthorized'))).toEqual({
      error: 'Unauthorized',
      status: 401,
      code: 'UNAUTHORIZED',
    });
    expect(apiAuthErrorResponse(new ApiAuthError(403, 'ROLE_REQUIRED', 'Forbidden'))).toEqual({
      error: 'Forbidden',
      status: 403,
      code: 'ROLE_REQUIRED',
    });
  });

  it('returns null for anything that is not an authorisation failure', () => {
    // A legacy string error is NOT an ApiAuthError: wrappers that still compare
    // strings keep working, and a real server error is never reported as 401.
    expect(apiAuthErrorResponse(new Error('Unauthorized'))).toBeNull();
    expect(apiAuthErrorResponse(new TypeError('boom'))).toBeNull();
    expect(apiAuthErrorResponse('Forbidden')).toBeNull();
    expect(apiAuthErrorResponse(undefined)).toBeNull();
  });
});

describe('withCompany maps failures by type, not by string', () => {
  it('answers 401 when there is no usable credential', async () => {
    state.session = null;
    const response = await withCompany(async () => ({ ok: true }));
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: 'Unauthorized — company session required' });
  });

  it('answers 403 when the session is real but no company is linked to it', async () => {
    state.memberships = [];
    const handler = vi.fn(async () => ({ ok: true }));
    const response = await withCompany(handler);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: 'Forbidden — no company is linked to this session' });
    expect(handler).not.toHaveBeenCalled();
  });

  it('returns the handler result for an authorised caller', async () => {
    const response = await withCompany(async (auth) => ({ ok: true, companyId: auth.companyId }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, companyId: 'company-1' });
  });

  it('turns a service-layer emergency stop into the canonical 503', async () => {
    state.emergencyRows = [{ key: 'emergency_stop_communication', value: JSON.stringify({ enabled: true }) }];
    const response = await withCompany(async () => {
      await assertHttpEmergency('POST', 'outbound');
      return { ok: true };
    });
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('60');
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'emergency_stop', details: { control: 'stop_communication' } },
      success: false,
    });
  });

  it('maps an ApiAuthError raised inside the handler with its own status', async () => {
    const response = await withCompany(async () => {
      throw new ApiAuthError(403, 'ROLE_REQUIRED', 'Forbidden');
    });
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: 'Forbidden' });
  });

  it('keeps a genuine server error a 500', async () => {
    const response = await withCompany(async () => {
      throw new Error('boom');
    });
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: 'boom' });
  });

  it('still honours the legacy string errors thrown by handlers', async () => {
    const unauthorized = await withCompany(async () => {
      throw new Error('Unauthorized');
    });
    expect(unauthorized.status).toBe(401);

    const missing = await withCompany(async () => {
      throw new Error('Call session not found for this tenant');
    });
    expect(missing.status).toBe(404);
  });
});
