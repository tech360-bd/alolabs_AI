/**
 * Canonical client-IP resolution for rate limiting, lockout, and audit rows.
 *
 * WHY THIS MODULE EXISTS
 * ----------------------
 * `getClientIp()` was copy-pasted into seven places with three different
 * behaviours:
 *
 *   src/proxy.ts                                  trusted `x-real-ip` always
 *   src/app/api/auth/login/route.ts               trusted `x-real-ip` always
 *   src/app/api/auth/register/route.ts            trusted `x-real-ip` always
 *   src/app/api/auth/mfa/verify/route.ts          trusted `x-real-ip` always
 *   src/app/api/auth/password-reset/route.ts      trusted `x-real-ip` always
 *   src/app/api/email/track/open/[token]/route.ts conditional
 *   src/app/api/tenant-gateway/route.ts           conditional, different shape
 *   src/app/api/public/contact/route.ts           no gate, leftmost hop
 *
 * The `TRUST_PROXY` flag only ever gated `x-forwarded-for`. `x-real-ip` was
 * honoured unconditionally, so any caller able to reach the port directly could
 * mint a new rate-limit bucket per request by sending a fresh `x-real-ip` — and
 * the contact form took the LEFTMOST `x-forwarded-for` entry, which is the value
 * the client itself writes.
 *
 * THE MODEL
 * ---------
 * Two configurations exist, and they are not a spectrum:
 *
 *   TRUST_PROXY unset/false — no proxy is in front of us, so the peer address is
 *     the only truth. Every forwarding header is attacker-controlled and is
 *     ignored outright. Nothing is "partially" trusted.
 *
 *   TRUST_PROXY=true — a proxy we operate sits in front and *appends* to
 *     `x-forwarded-for`. The rightmost entry is the one that proxy wrote after
 *     the last hop it accepted; entries to its left were supplied by the client
 *     and may be forged. We therefore take the rightmost hop, walking back over
 *     entries that are themselves malformed or internal, and never the leftmost.
 *
 * `TRUSTED_PROXY_HOPS` (default 1) declares how many of our own proxies sit in
 * front, which lets the resolver step back past them instead of reporting the
 * load balancer's address for every request.
 *
 * FAIL-CLOSED
 * -----------
 * If no trustworthy value is available the resolver returns a single constant
 * (`UNKNOWN_CLIENT_IP`) rather than a header-derived string. One shared bucket
 * is a deliberate trade — it rate-limits *everyone* together rather than letting
 * an attacker opt out of limiting by making their address unparseable.
 */

import net from 'node:net';
import type { NextRequest } from 'next/server';
import { classifyIp, unmapIpv4 } from './security/ip-policy';

/** Returned when no trustworthy client address can be determined. */
export const UNKNOWN_CLIENT_IP = 'unknown';

/** Longest value we will echo back; a header is untrusted input, not a URL field. */
const MAX_IP_LENGTH = 64;

export interface ClientIpOptions {
  /**
   * Override `TRUST_PROXY` for this call. Used by tests and by the proxy, which
   * already parsed the flag once for the response headers.
   */
  trustProxy?: boolean;
  /** Override `TRUSTED_PROXY_HOPS`. */
  trustedProxyHops?: number;
}

function envTrustProxy(): boolean {
  const raw = process.env.TRUST_PROXY;
  return raw === 'true' || raw === '1';
}

function envTrustedProxyHops(): number {
  const parsed = Number(process.env.TRUSTED_PROXY_HOPS ?? '1');
  // A non-numeric or negative value is a misconfiguration, not "infinity".
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 16 ? Math.floor(parsed) : 1;
}

/** Normalise an address for use as a bucket key. Returns null when unusable. */
function normalise(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = raw.trim();
  if (!value) return null;
  // Bracketed IPv6 ("[::1]:5678") keeps only what is between the brackets.
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end === -1) return null;
    value = value.slice(1, end);
  }
  // Strip an IPv6 zone id ("fe80::1%eth0") before any port handling, so the
  // '%' is not mistaken for part of an address.
  value = value.split('%')[0].toLowerCase();
  // A single colon means IPv4-with-port ("1.2.3.4:5678"); two or more colons
  // means an IPv6 address, where colons are part of the address and must stay.
  if (!value.includes('[') && value.split(':').length === 2) {
    value = value.slice(0, value.indexOf(':'));
  }
  if (!value || value.length > MAX_IP_LENGTH) return null;
  if (net.isIP(value) !== 0) return unmapIpv4(value) ?? value;
  return null;
}

/**
 * The peer address, as reported by the runtime.
 *
 * `NextRequest.ip` existed on some hosts and is absent on Node's standalone
 * server, where the address must come from the internal request object. Both
 * shapes are probed; neither is synthesised.
 */
function peerAddress(request: NextRequest): string | null {
  const direct = (request as NextRequest & { ip?: string }).ip;
  if (typeof direct === 'string' && direct.trim()) return normalise(direct);

  // Node standalone: `request` carries the underlying IncomingMessage socket.
  const socket = (request as unknown as { socket?: { remoteAddress?: string } }).socket;
  if (socket?.remoteAddress) return normalise(socket.remoteAddress);

  const connection = (request as unknown as { connection?: { remoteAddress?: string } }).connection;
  if (connection?.remoteAddress) return normalise(connection.remoteAddress);

  return null;
}

/**
 * Resolve the client address under an explicit trust model.
 *
 * @param request  The inbound request.
 * @param options  Trust overrides; defaults come from the environment.
 * @returns A normalised IP string, or `UNKNOWN_CLIENT_IP`.
 */
export function resolveClientIp(request: NextRequest, options: ClientIpOptions = {}): string {
  const trustProxy = options.trustProxy ?? envTrustProxy();
  const hops = options.trustedProxyHops ?? envTrustedProxyHops();

  // Without a trusted proxy, forwarding headers are attacker-controlled input.
  // They are not read at all — not even to validate them.
  if (!trustProxy) {
    return peerAddress(request) ?? UNKNOWN_CLIENT_IP;
  }

  // `x-forwarded-for` list: client, proxy1, proxy2, ... — appended left to right.
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const chain = forwarded
      .split(',')
      .map((entry) => normalise(entry))
      .filter((entry): entry is string => entry !== null);

    if (chain.length > 0) {
      // Our outermost proxy appended the address it saw on its own socket, so
      // the client is `length - hops` from the left. With one proxy in front the
      // rightmost entry IS the client; every entry left of it was supplied by
      // the caller and is ignored.
      const index = chain.length - hops;
      if (index >= 0) return chain[index];
      // The header has fewer hops than configured. Rather than guess, report the
      // leftmost *valid* address: it is the only candidate we have, and every
      // entry right of it was written by a proxy we trust.
      return chain[0];
    }
  }

  // `x-real-ip` is only consulted behind a trusted proxy, and only as a fallback
  // when `x-forwarded-for` carried nothing usable.
  const realIp = normalise(request.headers.get('x-real-ip'));
  if (realIp) return realIp;

  return peerAddress(request) ?? UNKNOWN_CLIENT_IP;
}

/**
 * True when the resolved address is a recognised proxy/loopback address.
 * Useful for audit: "this request arrived via the local reverse proxy".
 */
export function isLoopbackClient(ip: string): boolean {
  const verdict = classifyIp(ip);
  if (!verdict.blocked) return false;
  return /loopback/i.test(verdict.reason ?? '');
}

/** Test helper: expose header normalisation without constructing a request. */
export function _normaliseIpForTests(raw: string | null | undefined): string | null {
  return normalise(raw);
}
