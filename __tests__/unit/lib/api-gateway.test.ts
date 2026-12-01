import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'crypto';

// Mock the db module before importing api-gateway
vi.mock('@/lib/db', () => ({
  db: {
    companyApiKey: {
      findUnique: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({}),
    },
    company: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
    user: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
  },
}));

import {
  hashApiKey,
  verifyHMAC,
  generateHMAC,
  checkRateLimit,
} from '@/lib/api-gateway';

describe('api-gateway', () => {
  describe('hashApiKey', () => {
    it('should produce a consistent SHA-256 hex hash', () => {
      const hash1 = hashApiKey('test-key-123');
      const hash2 = hashApiKey('test-key-123');
      expect(hash1).toBe(hash2);
    });

    it('should produce different hashes for different keys', () => {
      const hash1 = hashApiKey('key-a');
      const hash2 = hashApiKey('key-b');
      expect(hash1).not.toBe(hash2);
    });

    it('should produce a 64-character hex string', () => {
      const hash = hashApiKey('any-key');
      expect(hash).toHaveLength(64);
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('should match crypto.createHash output', () => {
      const key = 'my-api-key';
      const expected = crypto.createHash('sha256').update(key).digest('hex');
      expect(hashApiKey(key)).toBe(expected);
    });
  });

  describe('generateHMAC / verifyHMAC', () => {
    const secret = 'test-hmac-secret-key';

    it('should generate and verify a valid signature', () => {
      const payload = 'hello world';
      const sig = generateHMAC(payload, secret);
      expect(verifyHMAC(payload, sig, secret)).toBe(true);
    });

    it('should reject a tampered payload', () => {
      const payload = 'hello world';
      const sig = generateHMAC(payload, secret);
      expect(verifyHMAC('hello tampered', sig, secret)).toBe(false);
    });

    it('should reject a wrong secret', () => {
      const payload = 'hello world';
      const sig = generateHMAC(payload, secret);
      expect(verifyHMAC(payload, sig, 'wrong-secret')).toBe(false);
    });

    it('should produce a 64-character hex signature', () => {
      const sig = generateHMAC('data', secret);
      expect(sig).toHaveLength(64);
      expect(sig).toMatch(/^[0-9a-f]{64}$/);
    });

    it('should reject an invalid hex signature', () => {
      expect(() => verifyHMAC('data', 'not-valid-hex!', secret)).toThrow();
    });

    it('should handle empty payload', () => {
      const sig = generateHMAC('', secret);
      expect(verifyHMAC('', sig, secret)).toBe(true);
    });
  });

  describe('checkRateLimit', () => {
    // checkRateLimit() is async since it delegates to the distributed limiter.
    // Reset the shared buckets so ordering between tests cannot leak state.
    const keys = ['key-1', 'rate-limit-test-key', 'default-limit-key', 'reset-test-key', 'exact-limit-key'];
    beforeEach(async () => {
      const { resetLimit } = await import('@/lib/security/rate-limiter');
      await Promise.all(keys.map((k) => resetLimit(`gateway:key:${k}`)));
    });

    it('should allow requests under the limit', async () => {
      expect(await checkRateLimit('key-1', 10)).toBe(true);
    });

    it('should block requests over the limit', async () => {
      const key = 'rate-limit-test-key';
      for (let i = 0; i < 10; i++) {
        await checkRateLimit(key, 10);
      }
      expect(await checkRateLimit(key, 10)).toBe(false);
    });

    it('should use default limit of 1000', async () => {
      expect(await checkRateLimit('default-limit-key')).toBe(true);
    });

    it('should refuse everything after the limit is reached', async () => {
      const key = 'reset-test-key';
      for (let i = 0; i < 5; i++) {
        await checkRateLimit(key, 5);
      }
      expect(await checkRateLimit(key, 5)).toBe(false);
    });

    it('should allow exactly the limit number of requests', async () => {
      const key = 'exact-limit-key';
      for (let i = 0; i < 3; i++) {
        expect(await checkRateLimit(key, 3)).toBe(true);
      }
      expect(await checkRateLimit(key, 3)).toBe(false);
    });
  });
});