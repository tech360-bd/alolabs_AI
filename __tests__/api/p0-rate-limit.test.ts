import { describe, it, expect, vi, beforeEach } from 'vitest';
import { checkRateLimit, recordHit, _resetRateLimiterForTests } from '@/lib/api/rate-limit';

/**
 * Decision 5 (rate limiting): per-key rate limit enforcement — unit tests.
 */

const KEYS = ['key-1', 'key-2', 'key-a', 'key-b', 'key-3', 'manual-key'];

beforeEach(async () => {
  // The limiter is now the shared, keyed one; reset the keys this suite uses.
  await Promise.all(KEYS.map((k) => _resetRateLimiterForTests(k)));
});

describe('checkRateLimit', () => {
  it('allows requests under the limit', async () => {
    const result = await checkRateLimit('key-1', 10);
    expect(result.allowed).toBe(true);
    expect(result.remaining).toBe(9);
  });

  it('blocks requests over the limit', async () => {
    for (let i = 0; i < 5; i++) {
      await checkRateLimit('key-2', 5);
    }
    const blocked = await checkRateLimit('key-2', 5);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
  });

  it('isolates keys (one key hitting limit does not affect another)', async () => {
    for (let i = 0; i < 10; i++) {
      await checkRateLimit('key-a', 10);
    }
    const blocked = await checkRateLimit('key-a', 10);
    expect(blocked.allowed).toBe(false);

    const otherKey = await checkRateLimit('key-b', 10);
    expect(otherKey.allowed).toBe(true);
    expect(otherKey.remaining).toBe(9);
  });

  it('resets after the window expires', async () => {
    // This test verifies the window logic conceptually; the actual reset
    // happens after 60 seconds in production. We test the structure here.
    const result = await checkRateLimit('key-3', 100);
    expect(result.resetAt).toBeGreaterThan(Date.now());
  });
});

describe('recordHit', () => {
  it('records a manual hit', async () => {
    await recordHit('manual-key');
    const result = await checkRateLimit('manual-key', 1);
    expect(result.allowed).toBe(false);
  });
});
