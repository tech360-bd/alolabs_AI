/**
 * Entitlement enforcement for the public service plane.
 *
 * Every /v1/ai/** request must:
 *  1. Authenticate (API key or session).
 *  2. Verify the required scope (e.g. "ai:chat").
 *  3. Verify the tenant has an ACTIVE entitlement to the service.
 *  4. Check the per-key rate limit.
 *  5. Check the entitlement quota (quotaUsed < quotaLimit).
 *
 * This module centralizes steps 3-5 so every /v1/ai/* handler calls it.
 */

import { db } from '@/lib/db';
import { hasScope, type V1Identity } from '@/lib/v1-auth';
import { checkRateLimit } from '@/lib/api/rate-limit';
import { chargeQuota, releaseQuota } from '@/lib/api/quota-service';
import { V1Error } from '@/lib/v1';

export interface EntitlementCheckResult {
  serviceId: string;
  serviceName: string;
  quotaLimit: number;
  quotaUsed: number;
  remaining: number;
}

/**
 * Verify the caller is entitled to the service identified by `serviceSlug`.
 * Throws V1Error (403) if not entitled, (429) if rate-limited, (429) if quota
 * exhausted.
 */
export async function requireEntitlement(
  identity: V1Identity,
  serviceSlug: string,
  requiredScope: string,
): Promise<EntitlementCheckResult> {
  // Scope check.
  if (identity.kind === 'apiKey' && !hasScope(identity, requiredScope) && !hasScope(identity, '*')) {
    throw new V1Error(`Scope required: ${requiredScope}`, 403, 'FORBIDDEN');
  }

  const service = await db.service.findUnique({
    where: { slug: serviceSlug },
    select: { id: true, name: true, isActive: true },
  });
  if (!service || !service.isActive) {
    throw new V1Error('Service not available', 404, 'NOT_FOUND');
  }

  const entitlement = await db.entitlement.findUnique({
    where: { companyId_serviceId: { companyId: identity.companyId, serviceId: service.id } },
    select: { id: true, status: true, quotaLimit: true, quotaUsed: true, expiresAt: true },
  });

  if (!entitlement || entitlement.status !== 'active') {
    throw new V1Error('This service is not enabled for your account.', 403, 'ENTITLEMENT_REQUIRED');
  }
  if (entitlement.expiresAt && entitlement.expiresAt < new Date()) {
    throw new V1Error('Entitlement expired.', 403, 'ENTITLEMENT_REQUIRED');
  }
  // Quota is decided and charged by `chargeQuota()` — one conditional UPDATE,
  // so concurrent requests cannot all pass the same read. The previous check
  // here was a read-then-write (TOCTOU): N bursts all observed the same
  // `quotaUsed`, all passed, and all incremented.
  //
  // Rollout: `ALO_QUOTA_MODE` is 'off' by default, so this behaves exactly as
  // before until an operator opts in. 'audit' charges and logs without refusing
  // so the billing impact can be measured first. See src/lib/api/quota-service.ts.
  const decision = await chargeQuota({
    companyId: identity.companyId,
    serviceId: service.id,
    units: 1,
    context: { scope: requiredScope, slug: serviceSlug },
  });
  if (!decision.allowed) {
    throw new V1Error('Usage quota exceeded.', 429, 'QUOTA_EXCEEDED');
  }

  // F7: Per-key rate limit (API keys only — sessions are not rate-limited
  // per-key). Reads the ACTUAL CompanyApiKey.rateLimit configured for this
  // key, NOT a hardcoded default. A key with rateLimit=10 enforces 10/min.
  if (identity.kind === 'apiKey' && identity.keyId) {
    const apiKey = await db.companyApiKey.findUnique({
      where: { id: identity.keyId },
      select: { rateLimit: true },
    });
    const limit = apiKey?.rateLimit ?? 1000; // fail-safe default if row missing
    // abuseSensitive: this is the billed path, and a credential-bearing call
    // that must not be served by a per-instance limiter during a Redis outage.
    const rl = await checkRateLimit(identity.keyId, limit, { abuseSensitive: true });
    if (!rl.allowed) {
      throw new V1Error('Too many requests. Please slow down.', 429, 'RATE_LIMITED');
    }
  }

  return {
    serviceId: service.id,
    serviceName: service.name,
    quotaLimit: entitlement.quotaLimit,
    quotaUsed: entitlement.quotaUsed,
    remaining: entitlement.quotaLimit - entitlement.quotaUsed,
  };
}

/**
 * @deprecated Charging now happens atomically inside `requireEntitlement()`.
 *
 * Kept as a no-op so existing callers do not charge twice. Previously this ran
 * after the handler and only on one of the four entitlement routes, so the
 * figure reported to customers was not the figure being enforced.
 */
export async function incrementUsage(_serviceId: string, _companyId: string, _units = 1): Promise<void> {
  // Intentional no-op: see the deprecation note above.
}

/**
 * Release units charged for a call that failed before doing billable work.
 * Clamped so a double release cannot credit a tenant free capacity.
 */
export async function refundUsage(serviceId: string, companyId: string, units = 1): Promise<void> {
  await releaseQuota(companyId, serviceId, units);
}
