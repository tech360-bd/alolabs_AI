/**
 * Per-key rate limiting for the `/v1` service plane.
 *
 * WHAT CHANGED AND WHY
 * --------------------
 * This module used to own a `Map` plus a `setInterval` sweep: counters lived in
 * one Node process, were lost on restart, and were not shared between replicas.
 * It guarded `CompanyApiKey.rateLimit` on billed `/v1` traffic, so with N
 * instances a key configured at 10 requests/minute got 10×N — the limit was a
 * per-instance limit wearing a global label.
 *
 * `src/lib/security/rate-limiter.ts` already solved this: one atomic Redis Lua
 * script per check (EVAL, so the read and the write cannot interleave), with a
 * documented in-process fallback for dev/test. `src/lib/rate-limiter.ts` was
 * migrated to it earlier, with a comment explaining that a limiter which is
 * advisory under burst is not a limiter. This module was the remaining holdout —
 * and it was the one on the billed path.
 *
 * The public signature is retained so callers do not change shape; it is now
 * async, which callers must await.
 *
 * FAIL-OPEN vs FAIL-CLOSED
 * ------------------------
 * `checkLimit()` never throws: a Redis outage degrades to the in-process
 * sliding window rather than admitting everything. That is the right default for
 * *availability*, and it is what the shared limiter already does.
 *
 * `abuseSensitive` marks the endpoints where a degraded limiter is not
 * acceptable — credential verification and anything that mints a paid resource.
 * When Redis is configured but unreachable, those callers receive `allowed:
 * false` instead of a per-instance approximation, so an outage cannot be used to
 * brute-force a key. The flag is explicit at the call site because "is this
 * request abuse-sensitive" is a product decision, not something this module can
 * infer from a key id.
 */

import { checkLimit, peekLimit, resetLimit } from '@/lib/security/rate-limiter';
import { isRedisConnected } from '@/lib/redis';

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
}

export interface RateLimitOptions {
  /**
   * Refuse rather than degrade when the shared limiter is unavailable.
   * Use for credential checks and paid-resource creation.
   */
  abuseSensitive?: boolean;
}

const WINDOW_MS = 60_000;

/**
 * Read the shared limiter's health without performing a check.
 * Exported so a health endpoint can report degraded limiting honestly.
 */
export function rateLimitBackend(): 'redis' | 'memory' {
  return isRedisConnected() ? 'redis' : 'memory';
}

/**
 * Check whether a request should be allowed under the per-key rate limit.
 *
 * @param keyId  The CompanyApiKey.id (a stable identifier, never the secret).
 * @param limit  Per-minute request limit (CompanyApiKey.rateLimit).
 */
export async function checkRateLimit(
  keyId: string,
  limit: number,
  options: RateLimitOptions = {},
): Promise<RateLimitResult> {
  if (limit <= 0) {
    // A non-positive limit means "not permitted", matching the previous module.
    return { allowed: false, limit, remaining: 0, resetAt: Date.now() + WINDOW_MS };
  }

  // Abuse-sensitive callers must not be served by a per-instance limiter while
  // Redis is configured but down: that would turn an outage into unlimited
  // attempts. Only enforced when Redis is expected, so dev/test (no Redis
  // configured at all) is unaffected.
  if (options.abuseSensitive && redisConfigured() && !isRedisConnected()) {
    return { allowed: false, limit, remaining: 0, resetAt: Date.now() + WINDOW_MS };
  }

  const result = await checkLimit(`v1:key:${keyId}`, limit, WINDOW_MS);
  return {
    allowed: result.allowed,
    limit: result.limit,
    remaining: result.remaining,
    resetAt: result.resetAt,
  };
}

/** True when a Redis URL is configured, whether or not it is currently reachable. */
function redisConfigured(): boolean {
  const url = process.env.REDIS_URL?.trim();
  return Boolean(url) && !url?.startsWith('memory://');
}

/**
 * Read the current bucket without consuming a request.
 * Used by `/api/v1/ai/usage` so a client can see its headroom.
 */
export async function peekRateLimit(keyId: string, limit: number): Promise<RateLimitResult> {
  const result = await peekLimit(`v1:key:${keyId}`, limit, WINDOW_MS);
  return {
    // A peek does not consume, so `allowed` reflects remaining headroom.
    allowed: result.remaining > 0,
    limit,
    remaining: result.remaining,
    resetAt: result.resetAt,
  };
}

/** Record a hit for an endpoint that does its own admission for another reason. */
export async function recordHit(keyId: string, limit = 1000): Promise<void> {
  await checkLimit(`v1:key:${keyId}`, limit, WINDOW_MS);
}

/**
 * Test helper: reset one key's bucket.
 *
 * A global reset is deliberately not provided — the shared limiter is also used
 * by authentication code, and a blanket reset from a test file would mask a real
 * leak between suites. Pass the key you are testing.
 */
export async function _resetRateLimiterForTests(keyId: string): Promise<void> {
  await resetLimit(`v1:key:${keyId}`);
}
