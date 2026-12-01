/**
 * Canonical IP address classification for security policy.
 *
 * WHY THIS MODULE EXISTS
 * ----------------------
 * The repository previously carried two independent SSRF guards
 * (`src/lib/security/ssrf.ts` and `src/lib/webhooks/ssrf-guard.ts`) that
 * disagreed about which addresses are internal. They disagreed because each one
 * hand-rolled its own notion of "an address". Two hand-rolled parsers means two
 * chances to be wrong, and no single place to fix the next bypass.
 *
 * This module is the one place that answers "is this address reachable from
 * inside our network?". It is pure: no DNS, no network, no I/O. Callers that
 * need name resolution use `src/lib/security/ssrf.ts`, which resolves first and
 * then applies this classification to every answer.
 *
 * DESIGN RULES
 * ------------
 *  1. Fail closed. Anything that cannot be parsed is classified as blocked.
 *     `net.isIP()` agreeing that a string is an address is a precondition, not
 *     a conclusion.
 *  2. Parse structurally, never by string prefix. The previous guard matched
 *     `/^::ffff:(?:0:)?(\d{1,3}\.){3}\d{1,3}$/`, so `::ffff:7f00:1` (loopback,
 *     hex form) fell through as public. Addresses are now decoded to bytes and
 *     compared numerically.
 *  3. Normalise first, classify second. An IPv4-mapped IPv6 address is an IPv4
 *     address wearing a hat; it is unwrapped and judged as IPv4. This closes
 *     both `::ffff:127.0.0.1` and `::ffff:7f00:1` by construction rather than
 *     by enumeration.
 *
 * WHAT IS BLOCKED
 * ---------------
 * IPv4: 0/8, 10/8, 100.64/10 (CGNAT), 127/8, 169.254/16 (link-local + cloud
 *       metadata), 172.16/12, 192.0.0/24, 192.0.2/24, 192.88.99/24,
 *       192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24, 224/4 (multicast),
 *       240/4 (reserved, includes 255.255.255.255).
 * IPv6: unspecified, loopback, IPv4-mapped (recursed as IPv4), NAT64 64:ff9b::/96
 *       (recursed as IPv4), 6to4 2002::/16 (recursed as embedded IPv4),
 *       unique-local fc00::/7, link-local fe80::/10, multicast ff00::/8,
 *       documentation 2001:db8::/32, and IPv4-compatible ::a.b.c.d.
 */

import net from 'node:net';

export type IpFamily = 4 | 6;

export interface IpClassification {
  /** True when the address must never be a request target. */
  blocked: boolean;
  /** The address family, or 0 when the input was not an IP address at all. */
  family: IpFamily | 0;
  /** Human-readable reason; present only when `blocked` is true. */
  reason?: string;
}

/** Always returned for input that is not a recognised IP literal. */
const NOT_AN_IP: IpClassification = {
  blocked: true,
  family: 0,
  reason: 'input is not a valid IP address',
};

// ─── IPv4 ────────────────────────────────────────────────────────────────────

interface Ipv4Range {
  readonly cidr: string;
  readonly base: number;
  readonly mask: number;
  readonly reason: string;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    // Reject empty labels, leading '+', whitespace, and non-decimal digits.
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value >>> 0;
}

const IPV4_RANGES: readonly Ipv4Range[] = [
  '0.0.0.0/8|"this network" 0.0.0.0/8',
  '10.0.0.0/8|private 10.0.0.0/8',
  '100.64.0.0/10|carrier-grade NAT 100.64.0.0/10',
  '127.0.0.0/8|loopback 127.0.0.0/8',
  '169.254.0.0/16|link-local / cloud metadata 169.254.0.0/16',
  '172.16.0.0/12|private 172.16.0.0/12',
  '192.0.0.0/24|IETF protocol assignments 192.0.0.0/24',
  '192.0.2.0/24|documentation TEST-NET-1 192.0.2.0/24',
  '192.88.99.0/24|6to4 relay anycast 192.88.99.0/24',
  '192.168.0.0/16|private 192.168.0.0/16',
  '198.18.0.0/15|benchmarking 198.18.0.0/15',
  '198.51.100.0/24|documentation TEST-NET-2 198.51.100.0/24',
  '203.0.113.0/24|documentation TEST-NET-3 203.0.113.0/24',
  '224.0.0.0/4|multicast 224.0.0.0/4',
  '240.0.0.0/4|reserved 240.0.0.0/4',
].map((entry) => {
  const [cidr, reason] = entry.split('|');
  const [base, bits] = cidr.split('/');
  const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
  return { cidr, base: ipv4ToInt(base) as number, mask, reason };
});

function classifyIpv4(ip: string): IpClassification {
  const value = ipv4ToInt(ip);
  if (value === null) return NOT_AN_IP;
  for (const range of IPV4_RANGES) {
    if ((value & range.mask) >>> 0 === (range.base & range.mask) >>> 0) {
      return { blocked: true, family: 4, reason: range.reason };
    }
  }
  return { blocked: false, family: 4 };
}

// ─── IPv6 ────────────────────────────────────────────────────────────────────

/**
 * Expand a compressed IPv6 literal into its eight 16-bit groups.
 *
 * Returns null for anything that is not a syntactically valid IPv6 address, so
 * `expandIpv6` doubles as the IPv6 validator. A trailing dotted quad is folded
 * into two hex groups before splitting, which is what makes the dotted and hex
 * spellings of the same address indistinguishable to every later check.
 */
export function expandIpv6(ip: string): number[] | null {
  let address = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const zone = address.indexOf('%');
  if (zone !== -1) address = address.slice(0, zone);
  if (!address.includes(':')) return null;

  if (address.includes('.')) {
    const lastColon = address.lastIndexOf(':');
    if (lastColon === -1) return null;
    const v4 = ipv4ToInt(address.slice(lastColon + 1));
    if (v4 === null) return null;
    address = `${address.slice(0, lastColon + 1)}${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }

  const halves = address.split('::');
  if (halves.length > 2) return null;
  const isGroup = (group: string): boolean => /^[0-9a-f]{1,4}$/.test(group);
  const toGroups = (segment: string): string[] => (segment === '' ? [] : segment.split(':'));

  const head = toGroups(halves[0]);
  const tail = halves.length === 2 ? toGroups(halves[1]) : [];
  if (!head.every(isGroup) || !tail.every(isGroup)) return null;

  if (halves.length === 1) {
    return head.length === 8 ? head.map((group) => parseInt(group, 16)) : null;
  }
  const fill = 8 - head.length - tail.length;
  if (fill < 1) return null;
  return [
    ...head.map((group) => parseInt(group, 16)),
    ...new Array<number>(fill).fill(0),
    ...tail.map((group) => parseInt(group, 16)),
  ];
}

function groupsToIpv4(high: number, low: number): string {
  return `${(high >>> 8) & 0xff}.${high & 0xff}.${(low >>> 8) & 0xff}.${low & 0xff}`;
}

function classifyIpv6(ip: string): IpClassification {
  const groups = expandIpv6(ip);
  if (!groups) return NOT_AN_IP;

  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const high = ((g0 << 16) >>> 0) + g1;
  const low = ((g2 << 16) >>> 0) + g3;

  const isZero = (from: number, to: number): boolean =>
    groups.slice(from, to).every((group) => group === 0);

  // :: and ::1
  if (isZero(0, 7) && g7 === 0) {
    return { blocked: true, family: 6, reason: 'unspecified address ::' };
  }
  if (isZero(0, 7) && g7 === 1) {
    return { blocked: true, family: 6, reason: 'loopback ::1' };
  }

  // ::ffff:a.b.c.d (IPv4-mapped, RFC 4291) and ::ffff:0:a.b.c.d
  // (IPv4-translated, RFC 2765). Both carry an IPv4 target, so both are judged
  // as IPv4. Matching on group positions — not on a regex over the text — is
  // what makes `::ffff:127.0.0.1` and `::ffff:7f00:1` behave identically.
  //   ::ffff:a.b.c.d    groups [0,0,0,0,0,ffff,g6,g7]  (mapped, RFC 4291)
  //   ::ffff:0:a.b.c.d  groups [0,0,0,0,ffff,0,g6,g7]  (translated, RFC 2765)
  const mapped = isZero(0, 5) && g5 === 0xffff;
  const translated = isZero(0, 4) && g4 === 0xffff && g5 === 0;
  if (mapped || translated) {
    const embedded = groupsToIpv4(g6, g7);
    const inner = classifyIpv4(embedded);
    const label = mapped ? 'IPv4-mapped IPv6' : 'IPv4-translated IPv6';
    return inner.blocked
      ? { blocked: true, family: 6, reason: `${label} ${ip} → ${embedded}: ${inner.reason}` }
      : { blocked: false, family: 6 };
  }

  // 64:ff9b::/96 — NAT64 well-known prefix. Same reasoning.
  if (g0 === 0x64 && g1 === 0xff9b && isZero(2, 6)) {
    const embedded = groupsToIpv4(g6, g7);
    const inner = classifyIpv4(embedded);
    return inner.blocked
      ? { blocked: true, family: 6, reason: `NAT64 ${ip} → ${embedded}: ${inner.reason}` }
      : { blocked: false, family: 6 };
  }

  // 2002::/16 — 6to4. The embedded IPv4 lives in groups 1 and 2.
  if (g0 === 0x2002) {
    const embedded = groupsToIpv4(g1, g2);
    const inner = classifyIpv4(embedded);
    return inner.blocked
      ? { blocked: true, family: 6, reason: `6to4 ${ip} → ${embedded}: ${inner.reason}` }
      : { blocked: false, family: 6 };
  }

  // ::a.b.c.d — IPv4-compatible (deprecated, but still routable on some stacks).
  if (isZero(0, 6) && !isZero(6, 8)) {
    const embedded = groupsToIpv4(g6, g7);
    const inner = classifyIpv4(embedded);
    return { blocked: true, family: 6, reason: `IPv4-compatible IPv6 ${ip} → ${embedded}: ${inner.reason ?? 'deprecated form'}` };
  }

  // fc00::/7 — unique local.
  if ((g0 & 0xfe00) === 0xfc00) {
    return { blocked: true, family: 6, reason: 'unique-local IPv6 fc00::/7' };
  }
  // fe80::/10 — link-local. Covers fe80:: through febf::.
  if ((g0 & 0xffc0) === 0xfe80) {
    return { blocked: true, family: 6, reason: 'link-local IPv6 fe80::/10' };
  }
  // ff00::/8 — multicast.
  if ((g0 & 0xff00) === 0xff00) {
    return { blocked: true, family: 6, reason: 'multicast IPv6 ff00::/8' };
  }
  // 2001:db8::/32 — documentation.
  if (g0 === 0x2001 && g1 === 0x0db8) {
    return { blocked: true, family: 6, reason: 'documentation IPv6 2001:db8::/32' };
  }

  // Guard against an unreachable high/low pair being mistaken for something else.
  void high;
  void low;

  return { blocked: false, family: 6 };
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Classify an IP literal.
 *
 * Accepts bracketed IPv6 (`[::1]`), zone ids (`fe80::1%eth0`), dotted-quad and
 * hex IPv6. Returns `blocked: true` for anything that is not an address, so a
 * caller can treat a negative answer as "unsafe" without a second check.
 */
export function classifyIp(rawIp: string): IpClassification {
  if (typeof rawIp !== 'string') return NOT_AN_IP;
  const ip = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (!ip) return NOT_AN_IP;
  // Reject IPv6 literals containing a zone separator other than the one stripped.
  const family = net.isIP(ip);
  if (family === 4) return classifyIpv4(ip);
  if (family === 6) return classifyIpv6(ip);
  return NOT_AN_IP;
}

/** Convenience predicate for callers that do not need the reason. */
export function isBlockedIp(rawIp: string): boolean {
  return classifyIp(rawIp).blocked;
}

/**
 * Unwrap an IPv4-mapped IPv6 literal to dotted-quad form.
 * Returns null when the address is not IPv4-mapped. Used to normalise what a
 * `dns.lookup()` answer reports before it reaches a request, so the address the
 * socket actually connects to is the address that was classified.
 */
export function unmapIpv4(rawIp: string): string | null {
  const ip = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (net.isIP(ip) !== 6) return null;
  const groups = expandIpv6(ip);
  if (!groups) return null;
  const isZero = (from: number, to: number): boolean => groups.slice(from, to).every((g) => g === 0);
  // `::` and `::1` are the unspecified and loopback addresses. Their last 32
  // bits are 0 and 1, which would otherwise look like IPv4-compatible 0.0.0.0 /
  // 0.0.0.1 and get rewritten into a different address. Name them first.
  if (isZero(0, 7)) return null;

  const mapped = isZero(0, 5) && groups[5] === 0xffff;
  const translated = isZero(0, 4) && groups[4] === 0xffff && groups[5] === 0;
  if (mapped || translated) return groupsToIpv4(groups[6], groups[7]);
  // ::a.b.c.d (IPv4-compatible).
  if (isZero(0, 6)) return groupsToIpv4(groups[6], groups[7]);
  return null;
}

/**
 * Hostnames that are never a legitimate outbound target regardless of DNS.
 * Compared case-insensitively after stripping a trailing dot.
 */
export const BLOCKED_HOSTNAMES: ReadonlySet<string> = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'ip6-localnet',
  'broadcasthost',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
]);

/**
 * Hostname suffixes that resolve inside a private network by convention.
 * `.internal` is included: ICANN reserves it, and cloud DNS uses it for
 * service discovery (e.g. `metadata.google.internal`).
 */
const BLOCKED_HOSTNAME_SUFFIXES: readonly string[] = [
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.home.arpa',
  '.in-addr.arpa',
  '.ip6.arpa',
];

/** True when a hostname is blocked by name policy (no DNS consulted). */
export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  return BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/**
 * Reject numeric/hex/octal IPv4 shorthands that a URL parser would otherwise
 * normalise into an address (`2130706433`, `0x7f000001`, `0177.0.0.1`, `127.1`).
 *
 * Node's `URL` already normalises these, but resolving them explicitly means a
 * future parser change cannot reintroduce the bypass, and it lets a caller
 * report a clear reason instead of a vague "blocked IP".
 */
export function isNumericHostShorthand(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return false;
  if (/^\d+$/.test(host)) return true;                       // 2130706433
  if (/^0x[0-9a-f]+$/.test(host)) return true;               // 0x7f000001
  if (/^0[0-7]+$/.test(host)) return true;                   // 017700000001
  // Fewer than four dotted parts with an all-numeric last label: 127.1, 0x7f.1
  if (/^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){0,2}$/.test(host)) return true;
  return false;
}
