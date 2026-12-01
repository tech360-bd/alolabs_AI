import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * End-to-end SSRF regression suite.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The predecessor (`f5-ssrf-mapped-ipv6.test.ts`) had twelve passing tests for
 * "IPv4-mapped IPv6 normalization" that all called the internal helper
 * `_isBlockedIPForTests('::ffff:127.0.0.1')` directly. That input never occurs
 * in practice: it is not a URL, and Node's URL parser canonicalises the same
 * address to `::ffff:7f00:1` before any guard sees it. So the suite asserted a
 * property of an input shape that production code cannot produce — and the hex
 * form, which does reach the guard, was never tested.
 *
 * This suite therefore goes through the **public** entry points only:
 *   - `checkSsrf()` / `assertSafeExternalUrl()`  (URL string → verdict)
 *   - `fetchWithPinnedDns()`                           (verdict → pinned connection)
 *
 * No test in this file calls an internal classifier to prove a policy outcome.
 * The rule: a unit test of a helper is not evidence that a security boundary
 * holds. Only the boundary is evidence.
 *
 * DNS is mocked with `vi.mock('node:dns/promises')` so the suite is hermetic —
 * nothing here contacts a resolver, a network, or a paid service.
 */

const lookupMock = vi.hoisted(() => vi.fn());

vi.mock('node:dns/promises', () => ({
  default: { lookup: lookupMock },
  lookup: lookupMock,
}));

const undiciFetchMock = vi.hoisted(() => vi.fn());
vi.mock('undici', async () => {
  const actual = await vi.importActual<typeof import('undici')>('undici');
  return { ...actual, fetch: undiciFetchMock };
});

import {
  checkSsrf,
  assertSafeExternalUrl,
  fetchWithPinnedDns,
  SsrfError,
} from '@/lib/security/ssrf';
import { checkSsrf as legacyCheckSsrf } from '@/lib/webhooks/ssrf-guard';

/** Helper: assert a URL is refused, and report the reason when it is not. */
async function expectBlocked(url: string, options?: Parameters<typeof checkSsrf>[1]) {
  const result = await checkSsrf(url, options);
  expect(
    result.allowed,
    `expected ${url} to be BLOCKED but the guard allowed it (resolvedIp=${result.resolvedIp})`,
  ).toBe(false);
  return result;
}

async function expectAllowed(url: string, options?: Parameters<typeof checkSsrf>[1]) {
  const result = await checkSsrf(url, options);
  expect(
    result.allowed,
    `expected ${url} to be ALLOWED but the guard blocked it: ${result.reason}`,
  ).toBe(true);
  return result;
}

beforeEach(() => {
  lookupMock.mockReset();
  undiciFetchMock.mockReset();
  // Default: a public address. Individual tests override.
  lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ─── 1. IP literals: loopback, private, link-local, metadata ────────────────

describe('IP literals are refused', () => {
  it('refuses IPv4 loopback', async () => {
    await expectBlocked('http://127.0.0.1/');
    await expectBlocked('https://127.0.0.1/');
    await expectBlocked('http://127.255.255.254/');
  });

  it('refuses IPv6 loopback and unspecified', async () => {
    await expectBlocked('http://[::1]/');
    await expectBlocked('http://[::]/');
  });

  it('refuses RFC1918 private IPv4', async () => {
    for (const ip of ['10.0.0.1', '10.255.255.254', '172.16.0.1', '172.31.255.254', '192.168.0.1', '192.168.255.254']) {
      await expectBlocked(`http://${ip}/`);
    }
  });

  it('refuses IPv6 unique-local (fc00::/7)', async () => {
    await expectBlocked('http://[fd00::1]/');
    await expectBlocked('http://[fc00::abcd]/');
    await expectBlocked('http://[fdff:ffff::1]/');
  });

  it('refuses IPv4 link-local and the cloud metadata endpoint', async () => {
    await expectBlocked('http://169.254.0.1/');
    await expectBlocked('http://169.254.169.254/latest/meta-data/');
  });

  it('refuses IPv6 link-local across the whole fe80::/10 range', async () => {
    // The old guard matched only the literal prefix "fe80", so fe90-febf passed.
    await expectBlocked('http://[fe80::1]/');
    await expectBlocked('http://[fe90::1]/');
    await expectBlocked('http://[fea0::1]/');
    await expectBlocked('http://[feb0::1]/');
    await expectBlocked('http://[febf:ffff::1]/');
  });

  it('refuses multicast in both families', async () => {
    await expectBlocked('http://224.0.0.1/');
    await expectBlocked('http://239.255.255.250/');
    await expectBlocked('http://[ff02::1]/');
  });

  it('refuses carrier-grade NAT (100.64.0.0/10)', async () => {
    await expectBlocked('http://100.64.0.1/');
    await expectBlocked('http://100.127.255.254/');
  });

  it('refuses reserved and documentation ranges', async () => {
    await expectBlocked('http://0.0.0.0/');
    await expectBlocked('http://255.255.255.255/');
    await expectBlocked('http://192.0.2.1/');
    await expectBlocked('http://198.51.100.1/');
    await expectBlocked('http://203.0.113.1/');
    await expectBlocked('http://[2001:db8::1]/');
  });
});

// ─── 2. The regression this suite was written for ───────────────────────────

describe('IPv4-mapped IPv6 — the hex/dotted equivalence', () => {
  /**
   * These are the cases the old suite missed. Node canonicalises the bracketed
   * literal, so the guard receives the HEX form; asserting on the dotted form
   * alone proved nothing about what reaches production.
   */
  it('refuses the dotted spelling of mapped loopback', async () => {
    await expectBlocked('http://[::ffff:127.0.0.1]/');
  });

  it('refuses the hex spelling of mapped loopback (what the parser actually emits)', async () => {
    const hostname = new URL('http://[::ffff:127.0.0.1]/').hostname;
    // Document the parser behaviour this whole bug hinged on.
    expect(hostname).toBe('[::ffff:7f00:1]');
    await expectBlocked('http://[::ffff:7f00:1]/');
  });

  it('refuses mapped private, link-local, and metadata addresses in hex form', async () => {
    await expectBlocked('http://[::ffff:a00:1]/');          // 10.0.0.1
    await expectBlocked('http://[::ffff:c0a8:101]/');       // 192.168.1.1
    await expectBlocked('http://[::ffff:a9fe:a9fe]/');      // 169.254.169.254
    await expectBlocked('http://[::ffff:ac10:1]/');         // 172.16.0.1
  });

  it('refuses IPv4-translated IPv6 (::ffff:0:a.b.c.d)', async () => {
    await expectBlocked('http://[::ffff:0:127.0.0.1]/');
    await expectBlocked('http://[::ffff:0:169.254.169.254]/');
  });

  it('refuses NAT64-embedded and 6to4-embedded private addresses', async () => {
    await expectBlocked('http://[64:ff9b::7f00:1]/');       // NAT64 → 127.0.0.1
    await expectBlocked('http://[64:ff9b::a9fe:a9fe]/');    // NAT64 → 169.254.169.254
    await expectBlocked('http://[2002:7f00:1::]/');         // 6to4  → 127.0.0.1
  });

  it('still allows a mapped PUBLIC address', async () => {
    // 8.8.8.8 mapped is public; blocking it would be a false positive.
    await expectAllowed('http://[::ffff:808:808]/');
  });
});

// ─── 3. Alternate IPv4 encodings ───────────────────────────────────────────

describe('numeric / octal / hex host encodings', () => {
  it('refuses a decimal-encoded IPv4', async () => {
    await expectBlocked('http://2130706433/');
  });

  it('refuses a hex-encoded IPv4', async () => {
    await expectBlocked('http://0x7f000001/');
  });

  it('refuses an octal-encoded IPv4', async () => {
    await expectBlocked('http://0177.0.0.1/');
  });

  it('refuses a shortened dotted IPv4', async () => {
    await expectBlocked('http://127.1/');
  });
});

// ─── 4. Hostname policy ────────────────────────────────────────────────────

describe('hostname policy', () => {
  it('refuses localhost and its aliases', async () => {
    await expectBlocked('http://localhost/');
    await expectBlocked('http://localhost.localdomain/');
    await expectBlocked('http://ip6-localhost/');
  });

  it('refuses cloud metadata hostnames', async () => {
    await expectBlocked('http://metadata.google.internal/');
    await expectBlocked('http://metadata/');
    await expectBlocked('http://instance-data/');
  });

  it('refuses private DNS suffixes', async () => {
    await expectBlocked('http://anything.internal/');
    await expectBlocked('http://printer.local/');
    await expectBlocked('http://router.home.arpa/');
  });

  it('refuses URL credentials', async () => {
    await expectBlocked('https://user:password@example.com/');
    await expectBlocked('https://user@example.com/');
  });
});

// ─── 5. Scheme policy ──────────────────────────────────────────────────────

describe('scheme policy', () => {
  const originalEnv = process.env.NODE_ENV;

  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = originalEnv;
  });

  it('refuses non-HTTP schemes', async () => {
    for (const url of ['file:///etc/passwd', 'ftp://example.com/x', 'gopher://example.com/', 'data:text/plain,hi']) {
      await expectBlocked(url, { allowHttp: true });
    }
  });

  it('refuses plain http in production', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    await expectBlocked('http://example.com/');
    await expectAllowed('https://example.com/');
  });

  it('allows plain http outside production when the caller opts in', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'test';
    await expectAllowed('http://example.com/', { allowHttp: true });
  });

  it('refuses malformed URLs', async () => {
    for (const url of ['', 'not a url', 'http://', '//example.com']) {
      await expectBlocked(url, { allowHttp: true });
    }
  });
});

// ─── 6. DNS: private answers, mixed answers, failures ─────────────────────

describe('DNS resolution policy', () => {
  it('refuses a name that resolves to loopback', async () => {
    lookupMock.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    const result = await expectBlocked('https://rebind.example.com/');
    expect(result.reason).toMatch(/resolved to a blocked address/i);
  });

  it('refuses a name that resolves to the metadata endpoint', async () => {
    lookupMock.mockResolvedValue([{ address: '169.254.169.254', family: 4 }]);
    await expectBlocked('https://sneaky.example.com/');
  });

  it('refuses a name that resolves to IPv6 unique-local', async () => {
    lookupMock.mockResolvedValue([{ address: 'fd00::1', family: 6 }]);
    await expectBlocked('https://v6-private.example.com/');
  });

  it('refuses MIXED public/private answers rather than sampling one', async () => {
    // This is the rebinding shape: which address wins is the resolver's choice.
    lookupMock.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]);
    await expectBlocked('https://mixed.example.com/');
  });

  it('refuses a name whose only answer is a mapped-private literal', async () => {
    lookupMock.mockResolvedValue([{ address: '::ffff:127.0.0.1', family: 6 }]);
    await expectBlocked('https://mapped.example.com/');
  });

  it('refuses when DNS fails, because no address can be approved', async () => {
    lookupMock.mockRejectedValue(new Error('ENOTFOUND'));
    await expectBlocked('https://does-not-exist.example.com/');
  });

  it('refuses when DNS returns no records', async () => {
    lookupMock.mockResolvedValue([]);
    await expectBlocked('https://empty.example.com/');
  });

  it('assertSafeExternalUrl distinguishes a resolution failure from a policy verdict', async () => {
    // A policy verdict (resolves somewhere private) is always fatal...
    lookupMock.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    await expect(assertSafeExternalUrl('https://mixed.example.com/')).rejects.toBeInstanceOf(SsrfError);

    // ...but "could not resolve" is an availability problem and keeps the
    // documented fail-safe-at-connect-time contract, unless strict is asked for.
    lookupMock.mockRejectedValue(new Error('ENOTFOUND'));
    await expect(assertSafeExternalUrl('https://split-horizon.example.com/')).resolves.toBeInstanceOf(URL);
    await expect(
      assertSafeExternalUrl('https://split-horizon.example.com/', { strictResolution: true }),
    ).rejects.toBeInstanceOf(SsrfError);
  });

  it('allows a name that resolves only to public addresses', async () => {
    lookupMock.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
    ]);
    await expectAllowed('https://example.com/');
  });
});

// ─── 7. guardedFetch: the pinning contract ────────────────────────────────

describe('fetchWithPinnedDns — connection pinning and redirects', () => {
  function mockResponse(status: number, body = '', location?: string) {
    return {
      status,
      headers: new Headers(location ? { location } : {}),
      body: (async function* () {
        if (body) yield Buffer.from(body);
      })(),
    };
  }

  it('refuses a blocked URL before any socket is opened', async () => {
    await expect(fetchWithPinnedDns('http://169.254.169.254/')).rejects.toBeInstanceOf(SsrfError);
    expect(undiciFetchMock).not.toHaveBeenCalled();
  });

  it('pins the socket to the address it validated', async () => {
    lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    undiciFetchMock.mockResolvedValue(mockResponse(200, 'ok'));

    const result = await fetchWithPinnedDns('https://example.com/data');
    expect(result.pinned).toBe('93.184.216.34');
    expect(result.body).toBe('ok');

    // The dispatcher must carry a `connect` override; that is the pin.
    const [, init] = undiciFetchMock.mock.calls[0];
    expect(init.redirect).toBe('manual');
    expect(init.dispatcher).toBeDefined();
  });

  it('does not follow a redirect to a private destination', async () => {
    lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    undiciFetchMock.mockResolvedValueOnce(mockResponse(302, '', 'http://169.254.169.254/secret'));

    await expect(fetchWithPinnedDns('https://example.com/')).rejects.toBeInstanceOf(SsrfError);
    expect(undiciFetchMock).toHaveBeenCalledTimes(1);
  });

  it('follows a redirect to a validated public destination', async () => {
    lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    undiciFetchMock
      .mockResolvedValueOnce(mockResponse(301, '', 'https://example.com/final'))
      .mockResolvedValueOnce(mockResponse(200, 'final body'));

    const result = await fetchWithPinnedDns('https://example.com/start');
    expect(result.body).toBe('final body');
    expect(result.finalUrl).toBe('https://example.com/final');
    expect(undiciFetchMock).toHaveBeenCalledTimes(2);
  });

  it('refuses a redirect loop once the hop budget is exhausted', async () => {
    lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    undiciFetchMock.mockResolvedValue(mockResponse(302, '', 'https://example.com/loop'));
    await expect(fetchWithPinnedDns('https://example.com/loop', { maxRedirects: 2 })).rejects.toBeInstanceOf(SsrfError);
  });

  it('caps the response body size', async () => {
    lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    const big = 'x'.repeat(6 * 1024 * 1024);
    undiciFetchMock.mockResolvedValue(mockResponse(200, big));
    await expect(fetchWithPinnedDns('https://example.com/big')).rejects.toThrow(/size limit/i);
  });
});

// ─── 8. One policy for every consumer ─────────────────────────────────────

describe('single source of truth', () => {
  it('the legacy webhook import path applies the same verdict', async () => {
    // If these two ever disagree, someone has reintroduced a second policy.
    const cases = [
      'http://127.0.0.1/',
      'http://[::ffff:a9fe:a9fe]/',
      'http://[fe90::1]/',
      'http://100.64.0.1/',
      'http://2130706433/',
    ];
    for (const url of cases) {
      const canonical = await checkSsrf(url);
      const legacy = await legacyCheckSsrf(url);
      expect(legacy.allowed, `${url} disagreed between implementations`).toBe(canonical.allowed);
      expect(canonical.allowed).toBe(false);
    }
  });

  it('assertSafeExternalUrl throws rather than returning a falsy URL', async () => {
    await expect(assertSafeExternalUrl('http://127.0.0.1/')).rejects.toBeInstanceOf(SsrfError);
  });

  it('exports no second `guardedFetch` that could shadow the integration egress path', async () => {
    // src/lib/integrations/types.ts already owns `guardedFetch(adapter,url,init)`.
    // Two functions with that name and different signatures is a routing bug.
    const ssrf = await import('@/lib/security/ssrf');
    expect('guardedFetch' in ssrf).toBe(false);
    expect(typeof ssrf.fetchWithPinnedDns).toBe('function');
  });
});
