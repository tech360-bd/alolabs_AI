import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import {
  resolveClientIp,
  UNKNOWN_CLIENT_IP,
  _normaliseIpForTests,
} from '@/lib/request-ip';

/**
 * Trusted-proxy resolution regressions.
 *
 * Before this module existed, `x-real-ip` was honoured in every route whether or
 * not `TRUST_PROXY` was set, and the contact form read the leftmost
 * `x-forwarded-for` entry with no gate at all. Both let a caller choose their own
 * rate-limit bucket. These tests pin the trust model so that cannot come back.
 */

function request(headers: Record<string, string> = {}, peer?: string): NextRequest {
  const req = new NextRequest('https://app.example.com/api/x', { headers });
  if (peer) {
    Object.defineProperty(req, 'ip', { value: peer, configurable: true });
  }
  return req;
}

const env = { ...process.env };

beforeEach(() => {
  delete process.env.TRUST_PROXY;
  delete process.env.TRUSTED_PROXY_HOPS;
});

afterEach(() => {
  process.env = { ...env };
});

describe('without a trusted proxy', () => {
  it('ignores x-real-ip entirely', () => {
    const ip = resolveClientIp(request({ 'x-real-ip': '1.2.3.4' }));
    expect(ip).toBe(UNKNOWN_CLIENT_IP);
  });

  it('ignores x-forwarded-for entirely', () => {
    const ip = resolveClientIp(request({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }));
    expect(ip).toBe(UNKNOWN_CLIENT_IP);
  });

  it('uses the peer address when the runtime exposes one', () => {
    const ip = resolveClientIp(request({ 'x-real-ip': '1.2.3.4' }, '203.0.113.9'));
    expect(ip).toBe('203.0.113.9');
  });

  it('does not rotate buckets when the caller forges a header', () => {
    // The core regression: each forged header used to produce a new bucket.
    const buckets = new Set<string>();
    for (let i = 0; i < 20; i++) {
      buckets.add(resolveClientIp(request({ 'x-real-ip': `10.0.0.${i}`, 'x-forwarded-for': `10.0.1.${i}` })));
    }
    expect(buckets.size).toBe(1);
    expect([...buckets][0]).toBe(UNKNOWN_CLIENT_IP);
  });

  it('treats TRUST_PROXY=false as untrusted', () => {
    process.env.TRUST_PROXY = 'false';
    expect(resolveClientIp(request({ 'x-real-ip': '1.2.3.4' }))).toBe(UNKNOWN_CLIENT_IP);
  });

  it('treats a garbage TRUST_PROXY value as untrusted', () => {
    process.env.TRUST_PROXY = 'yes';
    expect(resolveClientIp(request({ 'x-real-ip': '1.2.3.4' }))).toBe(UNKNOWN_CLIENT_IP);
  });
});

describe('behind a trusted proxy', () => {
  beforeEach(() => {
    process.env.TRUST_PROXY = 'true';
  });

  it('takes the rightmost hop, not the client-written leftmost entry', () => {
    const ip = resolveClientIp(request({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }));
    expect(ip).toBe('203.0.113.9');
  });

  it('cannot be spoofed by prefixing the header', () => {
    // An attacker sending "1.1.1.1" gets it prepended; the proxy appends the
    // real peer. Selecting the rightmost entry defeats this.
    const ip = resolveClientIp(request({ 'x-forwarded-for': '1.1.1.1, 198.51.100.7' }));
    expect(ip).toBe('198.51.100.7');
  });

  it('steps back past TRUSTED_PROXY_HOPS of our own proxies', () => {
    // Two trusted proxies: proxy1 appends the client, proxy2 appends proxy1.
    // The app receives "client, proxy1" — so the client is the leftmost entry.
    process.env.TRUSTED_PROXY_HOPS = '2';
    const ip = resolveClientIp(request({ 'x-forwarded-for': '203.0.113.9, 10.0.0.1' }));
    expect(ip).toBe('203.0.113.9');
  });

  it('still resists a forged prefix with two trusted proxies', () => {
    // The attacker prepends a decoy; proxy1 and proxy2 append behind it.
    process.env.TRUSTED_PROXY_HOPS = '2';
    const ip = resolveClientIp(request({ 'x-forwarded-for': '1.1.1.1, 203.0.113.9, 10.0.0.1' }));
    expect(ip).toBe('203.0.113.9');
  });

  it('skips malformed entries when selecting a hop', () => {
    const ip = resolveClientIp(request({ 'x-forwarded-for': 'garbage, 203.0.113.9, not-an-ip' }));
    expect(ip).toBe('203.0.113.9');
  });

  it('falls back to x-real-ip when x-forwarded-for carries nothing usable', () => {
    const ip = resolveClientIp(request({ 'x-forwarded-for': 'garbage', 'x-real-ip': '198.51.100.7' }));
    expect(ip).toBe('198.51.100.7');
  });

  it('prefers x-forwarded-for over x-real-ip', () => {
    const ip = resolveClientIp(
      request({ 'x-forwarded-for': '203.0.113.9', 'x-real-ip': '198.51.100.7' }),
    );
    expect(ip).toBe('203.0.113.9');
  });

  it('handles IPv6 hops and bracket/port forms', () => {
    expect(resolveClientIp(request({ 'x-forwarded-for': '[2001:db8::1]:443' }))).toBe('2001:db8::1');
    expect(resolveClientIp(request({ 'x-forwarded-for': '203.0.113.9:51234' }))).toBe('203.0.113.9');
  });

  it('normalises an IPv4-mapped IPv6 hop to IPv4 so buckets do not split', () => {
    expect(resolveClientIp(request({ 'x-forwarded-for': '::ffff:203.0.113.9' }))).toBe('203.0.113.9');
  });
});

describe('normalisation', () => {
  it('strips zone ids, brackets, and ports', () => {
    expect(_normaliseIpForTests('fe80::1%eth0')).toBe('fe80::1');
    expect(_normaliseIpForTests('[::1]')).toBe('::1');
    expect(_normaliseIpForTests('1.2.3.4:8080')).toBe('1.2.3.4');
  });

  it('rejects non-addresses', () => {
    expect(_normaliseIpForTests('')).toBeNull();
    expect(_normaliseIpForTests('localhost')).toBeNull();
    expect(_normaliseIpForTests('unknown')).toBeNull();
    expect(_normaliseIpForTests(null)).toBeNull();
  });
});
