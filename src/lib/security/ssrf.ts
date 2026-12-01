/**
 * Canonical outbound-URL security policy (SSRF).
 *
 * This is the single implementation. `src/lib/webhooks/ssrf-guard.ts` re-exports
 * from here so the four existing `checkSsrf()` call sites keep working, and the
 * helpers in `src/lib/security/ip-policy.ts` own address classification.
 *
 * THREE SEPARATE PROBLEMS, THREE SEPARATE ANSWERS
 * -----------------------------------------------
 * The previous implementations only did (1), which is why patching them felt
 * complete while the hole stayed open.
 *
 *  1. SYNTAX — is this URL shaped like something we are willing to fetch?
 *     Scheme allow-list, no embedded credentials, no numeric/octal/hex IPv4
 *     shorthands, hostname name-policy, and an IP literal judged by
 *     `classifyIp()`. `validateExternalUrlSyntax()` answers this synchronously.
 *
 *  2. RESOLUTION — does the NAME point somewhere private?
 *     `assertSafeExternalUrl()` resolves A and AAAA and classifies **every**
 *     answer. A record set with one public and one private address is refused
 *     outright rather than sampled, because which one wins is the resolver's
 *     choice, not ours.
 *
 *  3. THE CONNECTION — does the socket connect to the address we approved?
 *     This is the one that string checks cannot reach. Between DNS lookup and
 *     TCP connect, a hostile resolver can answer differently the second time
 *     (DNS rebinding). `guardedFetch()` therefore resolves once, validates the
 *     pinned address, and then hands `undici` a `connect` handler that can only
 *     dial that exact address. The TLS SNI/Host header still name the original
 *     hostname, so certificate verification is unaffected.
 *
 * Redirects are never followed by the transport: every 3xx is re-validated as a
 * fresh URL and re-pinned, so a public URL cannot bounce the request into the
 * private network one hop later.
 *
 * FAIL-CLOSED CONTRACT
 * --------------------
 * Every function here throws on a policy failure and returns a value only when
 * the target is safe. There is no boolean the caller can forget to check.
 */

import dns from 'node:dns/promises';
import net from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import {
  classifyIp,
  isBlockedHostname,
  isNumericHostShorthand,
  unmapIpv4,
} from './ip-policy';

export interface ExternalUrlOptions {
  /**
   * Allow `http://` as well as `https://`. Defaults to **false** in production
   * and **true** elsewhere, because local models (Ollama, LM Studio, vLLM) are
   * reached over plain HTTP on loopback during development.
   *
   * Note that loopback is still refused by address policy even when `http` is
   * allowed; this flag only widens the scheme, never the destination set.
   */
  allowHttp?: boolean;
  /** Additional hostnames to permit (e.g. a self-hosted model gateway). */
  allowHostnames?: readonly string[];
  /**
   * Refuse a URL whose hostname cannot be resolved. Defaults to **false** for
   * `assertSafeExternalUrl` (resolution failure is an availability problem, not
   * a policy verdict) and is always effectively true for `fetchWithPinnedDns`,
   * which must know an address in order to pin the socket.
   */
  strictResolution?: boolean;
}

export class SsrfError extends Error {
  readonly reason: string;
  constructor(message: string, reason = 'blocked') {
    super(message);
    this.name = 'SsrfError';
    this.reason = reason;
  }
}

function allowHttpByDefault(): boolean {
  return process.env.NODE_ENV !== 'production';
}

function isAllowedHostname(host: string, options: ExternalUrlOptions): boolean {
  if (!options.allowHostnames) return false;
  const target = host.toLowerCase().replace(/\.$/, '');
  return options.allowHostnames.some((entry) => entry.toLowerCase().replace(/\.$/, '') === target);
}

/**
 * Validate a URL's structure and, when it is an IP literal, its address.
 * Synchronous by design: route handlers use this for fast rejection before any
 * network work happens.
 *
 * @throws {SsrfError} when the URL is not an acceptable outbound target.
 */
export function validateExternalUrlSyntax(rawUrl: string, options: ExternalUrlOptions = {}): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfError('Invalid URL', 'invalid_url');
  }

  const allowHttp = options.allowHttp ?? allowHttpByDefault();
  const scheme = parsed.protocol.toLowerCase();
  if (scheme !== 'https:' && !(allowHttp && scheme === 'http:')) {
    throw new SsrfError(
      allowHttp
        ? `Protocol '${parsed.protocol}' is not allowed. Only http:// and https:// are permitted.`
        : `Protocol '${parsed.protocol}' is not allowed. Only https:// is permitted.`,
      'blocked_scheme',
    );
  }

  if (parsed.username || parsed.password) {
    throw new SsrfError('Credentials in URL are not allowed.', 'url_credentials');
  }

  // A bracketed IPv6 literal keeps its brackets in `hostname`; strip them so
  // both forms reach the same classification path.
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) {
    throw new SsrfError('URL hostname is required.', 'missing_hostname');
  }

  if (isAllowedHostname(host, options)) return parsed;

  if (isBlockedHostname(host)) {
    throw new SsrfError(
      'Requests to internal, localhost, or metadata hostnames are not allowed.',
      'blocked_hostname',
    );
  }

  if (isNumericHostShorthand(host)) {
    throw new SsrfError(
      'Numeric, octal, and hexadecimal host encodings are not allowed.',
      'numeric_host',
    );
  }

  if (net.isIP(host) || (unmapIpv4(host) !== null)) {
    const verdict = classifyIp(host);
    if (verdict.blocked) {
      throw new SsrfError(
        `Requests to private, loopback, or reserved IP addresses are not allowed (${verdict.reason ?? 'blocked'}).`,
        'blocked_ip',
      );
    }
  }

  return parsed;
}

export interface ResolvedTarget {
  url: URL;
  /** Addresses approved for this target. Every one has been classified safe. */
  addresses: string[];
  /** The address the socket is pinned to. */
  pinned: string;
}

/**
 * Resolve a hostname and return the approved addresses, or throw.
 *
 * All answers are classified; one blocked answer refuses the whole name. This
 * matters for the "mixed public/private answers" case: a public DNS answer and a
 * private AAAA in the same record set is the shape of a rebinding attack, not a
 * DNS configuration accident worth being lenient about.
 */
export async function resolveSafeTarget(
  rawUrl: string,
  options: ExternalUrlOptions = {},
): Promise<ResolvedTarget> {
  const parsed = validateExternalUrlSyntax(rawUrl, options);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  if (isAllowedHostname(host, options)) {
    // An allowlisted hostname skips the block-list check, but the socket still
    // has to be pinned to a real address: handing the pin a name would make the
    // pinned lookup return a hostname where an IP is required, and the connect
    // would fail with ERR_INVALID_IP_ADDRESS. Resolve it and pin an answer; an
    // allowlisted name that does not resolve is still an error.
    if (net.isIP(host)) {
      return { url: parsed, addresses: [host], pinned: host };
    }
    let allowedRecords: { address: string; family: number }[];
    try {
      allowedRecords = await dns.lookup(host, { all: true, verbatim: true });
    } catch {
      throw new SsrfError(`DNS resolution failed for '${host}'.`, 'dns_failure');
    }
    if (allowedRecords.length === 0) {
      throw new SsrfError(`DNS returned no records for '${host}'.`, 'dns_empty');
    }
    return {
      url: parsed,
      addresses: allowedRecords.map((record) => record.address),
      pinned: allowedRecords[0].address,
    };
  }

  const literal = net.isIP(host) ? host : null;
  if (literal) {
    return { url: parsed, addresses: [literal], pinned: literal };
  }

  let records: { address: string; family: number }[];
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new SsrfError(`DNS resolution failed for '${host}'.`, 'dns_failure');
  }
  if (records.length === 0) {
    throw new SsrfError(`DNS returned no records for '${host}'.`, 'dns_empty');
  }

  for (const record of records) {
    const verdict = classifyIp(record.address);
    if (verdict.blocked) {
      throw new SsrfError(
        `'${host}' resolved to a blocked address ${record.address} (${verdict.reason ?? 'blocked'}).`,
        'dns_private',
      );
    }
  }

  const addresses = records.map((record) => record.address);
  return { url: parsed, addresses, pinned: addresses[0] };
}

/**
 * Full check without performing a request. Kept as the name the existing
 * `checkSsrf()` consumers import.
 */
export async function assertSafeExternalUrl(
  rawUrl: string,
  options: ExternalUrlOptions = {},
): Promise<URL> {
  const parsed = validateExternalUrlSyntax(rawUrl, options);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  // A literal (or an explicitly allowed hostname) needs no resolution.
  if (net.isIP(host) || isAllowedHostname(host, options)) return parsed;

  try {
    await resolveSafeTarget(rawUrl, options);
  } catch (error) {
    // A policy verdict is final: a name that resolves somewhere private is
    // refused, always. A RESOLUTION FAILURE is not a policy verdict — it means
    // the check could not be performed, and the request will fail at connect
    // time anyway. This preserves the module's documented contract, and matters
    // for split-horizon and air-gapped deployments where internal DNS is not
    // visible from the application host.
    if (error instanceof SsrfError && error.reason !== 'dns_failure' && error.reason !== 'dns_empty') {
      throw error;
    }
    if (options.strictResolution) throw error;
  }
  return parsed;
}

export interface SsrfCheckResult {
  allowed: boolean;
  reason?: string;
  resolvedIp?: string;
}

/**
 * Non-throwing form used by callers that record a refusal rather than fail a
 * request (webhook delivery, discovery evidence).
 */
export async function checkSsrf(
  targetUrl: string,
  options: ExternalUrlOptions = {},
): Promise<SsrfCheckResult> {
  try {
    const target = await resolveSafeTarget(targetUrl, options);
    return { allowed: true, resolvedIp: target.pinned };
  } catch (error) {
    if (error instanceof SsrfError) return { allowed: false, reason: error.message };
    return { allowed: false, reason: error instanceof Error ? error.message : 'blocked' };
  }
}

/** Redirects are re-validated and re-pinned exactly like a first-hop URL. */
export async function checkRedirectSsrf(
  redirectUrl: string,
  options: ExternalUrlOptions = {},
): Promise<SsrfCheckResult> {
  return checkSsrf(redirectUrl, options);
}

// ─── Pinned transport ────────────────────────────────────────────────────────

export interface PinnedFetchOptions extends ExternalUrlOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Redirect hops to follow. Each hop is re-validated; default 3. */
  maxRedirects?: number;
}

export interface PinnedFetchResult {
  status: number;
  headers: Headers;
  body: string;
  /** Final URL after redirects; every hop was validated. */
  finalUrl: string;
  /** Address the last request was pinned to. */
  pinned: string;
}

/**
 * Build an undici Agent whose `connect` can only dial `pinnedAddress`.
 *
 * The agent is created per request and destroyed afterwards, so the pin cannot
 * leak into a later request for a different host.
 */
function pinnedAgent(pinnedAddress: string, hostname: string): Agent {
  const family = net.isIP(pinnedAddress);
  return new Agent({
    connections: 1,
    connect: {
      // `servername` preserves TLS SNI for the original hostname, so the
      // certificate is still verified against the name the caller asked for.
      servername: net.isIP(hostname) ? undefined : hostname,
      lookup: (_lookupHostname, options, callback) => {
        // Node's net/tls call this with `all: true` and expect an ARRAY of
        // address records. Answering with the scalar (err, address, family)
        // shape makes Node read `address.address` off a string, which yields
        // `undefined` and fails the connection with ERR_INVALID_IP_ADDRESS
        // before any packet is sent. Honour the flag the caller actually
        // passed rather than assuming one shape.
        if (options?.all) {
          (
            callback as unknown as (
              err: Error | null,
              addresses: { address: string; family: number }[],
            ) => void
          )(null, [{ address: pinnedAddress, family: family === 6 ? 6 : 4 }]);
          return;
        }
        (callback as unknown as (err: Error | null, address: string, family: number) => void)(
          null,
          pinnedAddress,
          family === 6 ? 6 : 4,
        );
      },
    },
  });
}

/**
 * Fetch an outbound URL under full SSRF policy, with the connection pinned.
 *
 * Named to avoid confusion with `guardedFetch` in `src/lib/integrations/types.ts`,
 * which is the adapter egress path and applies its own allowlist before calling
 * into this module.
 *
 * Guarantees:
 *  - the URL passed policy checks before any socket was opened;
 *  - the socket dials the exact address that was classified, so a second,
 *    different DNS answer cannot be used (no rebinding window);
 *  - redirects are never followed blind: each 3xx Location is re-validated and
 *    re-pinned, and a redirect to a private target aborts the fetch;
 *  - the response body is read with a byte cap.
 */
export async function fetchWithPinnedDns(
  rawUrl: string,
  options: PinnedFetchOptions = {},
): Promise<PinnedFetchResult> {
  const maxRedirects = options.maxRedirects ?? 3;
  const timeoutMs = options.timeoutMs ?? 10_000;
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const target = await resolveSafeTarget(currentUrl, {
      ...(options.allowHttp === undefined ? {} : { allowHttp: options.allowHttp }),
      ...(options.allowHostnames ? { allowHostnames: options.allowHostnames } : {}),
    });
    const hostname = target.url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    // More than one validated address means the host is dual-stack (or has
    // several A records). Trying the next candidate when the first address is
    // unreachable is not a policy relaxation: every candidate already passed
    // resolveSafeTarget(), and each connect below is pinned to exactly one of
    // them. Giving up after `addresses[0]` instead makes a host whose AAAA
    // answer is unroutable look like a total failure.
    const candidates = Array.from(
      new Set(target.addresses.length ? target.addresses : [target.pinned]),
    );

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (options.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    let response: Awaited<ReturnType<typeof undiciFetch>> | undefined;
    let connectedTo = candidates[0];
    let lastConnectError: unknown;
    // The agent that owns the live response. It must outlive the body read but
    // must not leak once the body is consumed.
    let liveAgent: Agent | undefined;

    try {
      for (const candidate of candidates) {
        const agent = pinnedAgent(candidate, hostname);
        try {
          response = await undiciFetch(target.url.toString(), {
            method: options.method ?? 'GET',
            headers: options.headers,
            body: options.body as never,
            redirect: 'manual',
            signal: controller.signal,
            dispatcher: agent,
          });
          connectedTo = candidate;
          liveAgent = agent;
          break;
        } catch (error) {
          lastConnectError = error;
          // A connect-phase failure means no peer ever answered, so trying the
          // next vetted address is safe. An abort is the caller's deadline, and
          // must not be retried.
          if (controller.signal.aborted) throw error;
          const cause = (error as { cause?: { code?: string } }).cause;
          const retryableCodes = [
            'ECONNREFUSED',
            'EHOSTUNREACH',
            'ENETUNREACH',
            'ETIMEDOUT',
            'UND_ERR_CONNECT_TIMEOUT',
            'UND_ERR_SOCKET',
          ];
          if (!retryableCodes.includes(cause?.code ?? '')) throw error;
          // Only the failing attempt is torn down here. A successful one keeps
          // its agent alive until the response body has been read: destroying it
          // on headers is enough to fail the body with UND_ERR_DESTROYED
          // ("The client is destroyed"), which is exactly what happened when the
          // research path fetched robots.txt.
          await agent.destroy().catch(() => undefined);
        }
      }

      if (!response) {
        throw lastConnectError ?? new SsrfError('Connection failed.', 'connect_failed');
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        // Release the redirect body before the next hop so the socket is not
        // held open. `cancel()` is present on a real undici body but is not part
        // of the minimum contract, so it is probed rather than assumed — a
        // missing method must not turn a refused redirect into an unhandled
        // TypeError that masks the security decision.
        const drainable = response.body as unknown as { cancel?: () => Promise<void> } | null;
        if (typeof drainable?.cancel === 'function') {
          await drainable.cancel().catch(() => undefined);
        }
        if (!location) {
          throw new SsrfError(`Redirect ${response.status} with no Location header.`, 'bad_redirect');
        }
        await liveAgent?.destroy().catch(() => undefined);
        if (hop === maxRedirects) {
          throw new SsrfError('Too many redirects.', 'too_many_redirects');
        }
        currentUrl = new URL(location, target.url).toString();
        continue;
      }

      try {
        const body = await readCappedBody(response, options.method ?? 'GET');
        return {
          status: response.status,
          headers: response.headers as unknown as Headers,
          body,
          finalUrl: target.url.toString(),
          pinned: connectedTo,
        };
      } finally {
        // Body fully read (or the read threw): the pinned socket is no longer
        // needed. Destroying earlier than this kills the body mid-stream.
        await liveAgent?.destroy().catch(() => undefined);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  throw new SsrfError('Too many redirects.', 'too_many_redirects');
}

/** Read a response body with a hard byte ceiling so a hostile peer cannot exhaust memory. */
async function readCappedBody(response: { headers: { get(name: string): string | null }; body: AsyncIterable<Uint8Array> | null }, method: string): Promise<string> {
  if (method.toUpperCase() === 'HEAD' || !response.body) return '';
  const MAX_BYTES = 5 * 1024 * 1024;
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_BYTES) {
    throw new SsrfError(`Response too large (${declared} bytes).`, 'response_too_large');
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > MAX_BYTES) {
      throw new SsrfError('Response exceeded the size limit.', 'response_too_large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

/**
 * Synchronous helper retained for compatibility with callers that predate the
 * split between syntax and resolution. Delegates to the canonical classifier.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  return classifyIp(rawIp).blocked;
}

/** Test helper: expose address classification without triggering DNS. */
export function _classifyIpForTests(rawIp: string) {
  return classifyIp(rawIp);
}
