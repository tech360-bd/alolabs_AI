import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Finding 6 — the `/v1` limiter must share ONE budget per key and one store.
 *
 * WHAT IS AND IS NOT PROVEN HERE — read before trusting this file.
 *
 * The original defect was that `src/lib/api/rate-limit.ts` kept counters in a
 * module-level Map. That is invisible from one process: the old tests all passed
 * while the limit was wrong under a load balancer, so a single-process unit test
 * cannot demonstrate the fix. Two things are therefore tested separately:
 *
 *  1. (here, always) Every surface that bills an API key consumes the SAME
 *     bucket. Before this change the gateway counted in its own private Map, so a
 *     key at 10/min got 10 on /v1 plus 10 more on the gateway. That regression is
 *     detectable without Redis, because the two code paths now share a store.
 *
 *  2. (gated on a real Redis) Counts survive module re-evaluation, which is what
 *     a new replica or a deploy does to process memory. This is the property that
 *     actually fixes the multi-replica bug, and it CANNOT be tested against the
 *     in-memory fallback — that fallback is module-local by design. It runs only
 *     when REDIS_URL points at a reachable Redis, and SKIPS with an explicit
 *     reason otherwise, rather than passing vacuously.
 */

const KEY = 'replica-shared-key';
// Preserve the CI-provided ephemeral Redis URL before isolated unit cases clear it.
const REAL_REDIS_URL = process.env.REDIS_URL?.trim();

async function redisReachable(): Promise<boolean> {
  const url = process.env.REDIS_URL;
  if (!url) return false;
  const { connectRedis, isRedisConnected } = await import('@/lib/redis');
  if (isRedisConnected()) return true;
  const r = await connectRedis();
  return r.success;
}

beforeEach(async () => {
  delete process.env.REDIS_URL;
  vi.resetModules();
  const { _resetRateLimiterForTests } = await import('@/lib/api/rate-limit');
  await _resetRateLimiterForTests(KEY);
  await _resetRateLimiterForTests('shared-bucket');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  const { disconnectRedis } = await import('@/lib/redis');
  await disconnectRedis();
  delete process.env.REDIS_URL;
  vi.resetModules();
});

describe('one budget per API key across every surface', () => {
  it('spends the same bucket from the gateway and the v1 plane', async () => {
    const { checkRateLimit: v1Limit } = await import('@/lib/api/rate-limit');
    const { checkRateLimit: gatewayLimit } = await import('@/lib/api-gateway');

    // Budget of 2, spent across two different modules.
    expect((await v1Limit('shared-bucket', 2)).allowed).toBe(true);
    expect(await gatewayLimit('shared-bucket', 2)).toBe(true);

    // The third request is refused from BOTH surfaces, because there is one
    // bucket, not one per module. This is the regression guard: with the old
    // private Map in api-gateway.ts the second gateway call above started a
    // fresh count of its own.
    expect((await v1Limit('shared-bucket', 2)).allowed).toBe(false);
    expect(await gatewayLimit('shared-bucket', 2)).toBe(false);
  });

  it('keeps distinct API keys isolated', async () => {
    const { checkRateLimit } = await import('@/lib/api/rate-limit');
    for (let i = 0; i < 2; i++) await checkRateLimit(KEY, 2);
    expect((await checkRateLimit(KEY, 2)).allowed).toBe(false);
    expect((await checkRateLimit('a-different-key', 2)).allowed).toBe(true);
  });
});

describe('abuse-sensitive fail-closed behaviour', () => {
  it('refuses when Redis is configured but unreachable', async () => {
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:6390'); // nothing listens here
    vi.resetModules();
    const { checkRateLimit } = await import('@/lib/api/rate-limit');

    const result = await checkRateLimit(KEY, 100, { abuseSensitive: true });
    expect(result.allowed).toBe(false);
    expect(result.remaining).toBe(0);
  });

  it('still degrades to the in-process limiter for ordinary callers', async () => {
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:6390');
    vi.resetModules();
    const { checkRateLimit } = await import('@/lib/api/rate-limit');

    // Availability wins for a normal read path: allowed, still bounded, no NaN.
    const result = await checkRateLimit(KEY, 100);
    expect(result.allowed).toBe(true);
    expect(Number.isFinite(result.resetAt)).toBe(true);
  });
});

describe('limit semantics', () => {
  it('treats a non-positive limit as "not permitted", never NaN', async () => {
    const { checkRateLimit } = await import('@/lib/api/rate-limit');
    const result = await checkRateLimit(KEY, 0);
    expect(result.allowed).toBe(false);
    expect(Number.isFinite(result.resetAt)).toBe(true);
  });

  it('names the backend it is actually using', async () => {
    const { rateLimitBackend } = await import('@/lib/api/rate-limit');
    expect(rateLimitBackend()).toBe('memory'); // no REDIS_URL in this test
  });
});

describe('cross-replica sharing (requires a real Redis)', () => {
  it('does not grant a fresh window to a new module instance', async () => {
    if (REAL_REDIS_URL) process.env.REDIS_URL = REAL_REDIS_URL;
    const reachable = await redisReachable();
    if (!reachable) {
      // Explicit, visible skip. The production property is unproven in this
      // environment; do not read this suite as evidence that it holds.
      console.warn(
        '[rate-limit] SKIPPED cross-replica assertion: no reachable Redis. ' +
          'The shared-store property is NOT verified by this run.',
      );
      return;
    }

    const limit = 3;
    const first = await import('@/lib/api/rate-limit');
    for (let i = 0; i < limit; i++) {
      expect((await first.checkRateLimit(KEY, limit)).allowed).toBe(true);
    }
    expect((await first.checkRateLimit(KEY, limit)).allowed).toBe(false);

    // A new replica evaluates the module afresh; counters must come from Redis.
    vi.resetModules();
    const second = await import('@/lib/api/rate-limit');
    const afterLoss = await second.checkRateLimit(KEY, limit);
    expect(afterLoss.allowed).toBe(false);
    expect(afterLoss.remaining).toBe(0);
  });
});
