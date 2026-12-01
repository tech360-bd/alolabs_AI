/**
 * COMPATIBILITY SHIM — do not add new policy here.
 *
 * This module used to hold a second, independent SSRF implementation. It
 * disagreed with `src/lib/security/ssrf.ts` about which addresses are internal
 * (it missed the hex form of IPv4-mapped IPv6, all of fe80::/10 beyond the
 * `fe80` prefix match, ff00::/8, CGNAT 100.64/10, numeric/hex IPv4 shorthands,
 * and URL credentials). Keeping two policies meant a fix landed on one half of
 * the call sites and not the other.
 *
 * The policy now lives in one place. These exports exist only so the existing
 * `checkSsrf()` callers — `src/lib/webhooks/dispatcher.ts`,
 * `src/lib/research/public-page.ts`, `src/lib/discovery/engine.ts` — keep their
 * import paths while running the canonical, DNS-resolving, connection-pinning
 * implementation.
 *
 * If you are adding an outbound fetch: import `guardedFetch` from
 * `@/lib/security/ssrf` directly.
 */

import {
  checkSsrf as canonicalCheckSsrf,
  checkRedirectSsrf as canonicalCheckRedirectSsrf,
  type SsrfCheckResult,
} from '@/lib/security/ssrf';
import { classifyIp } from '@/lib/security/ip-policy';

export type { SsrfCheckResult };

/**
 * Validate a target URL, including DNS resolution of every answer.
 *
 * The previous implementation only classified IP literals and resolved names,
 * but never pinned the resulting connection, so a rebinding resolver could pass
 * the check and then answer differently for the real connection. Callers that
 * actually fetch should prefer `guardedFetch()`; this remains for the ones that
 * only need a yes/no before handing the URL to their own transport.
 */
export async function checkSsrf(targetUrl: string): Promise<SsrfCheckResult> {
  return canonicalCheckSsrf(targetUrl);
}

/** Re-validates a redirect target under the same policy as a first-hop URL. */
export async function checkRedirectSsrf(redirectUrl: string): Promise<SsrfCheckResult> {
  return canonicalCheckRedirectSsrf(redirectUrl);
}

/**
 * Test helper retained for the F5 regression suite.
 *
 * @deprecated The suite now exercises `checkSsrf()` end-to-end; this exists so
 * older assertions keep compiling.
 */
export function _isBlockedIPForTests(ip: string): { blocked: boolean; reason?: string } {
  const verdict = classifyIp(ip);
  return verdict.blocked
    ? { blocked: true, reason: verdict.reason ?? 'blocked' }
    : { blocked: false };
}
