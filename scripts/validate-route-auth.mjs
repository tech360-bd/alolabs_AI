#!/usr/bin/env node
/**
 * validate-route-auth — CI guard for API route authentication coverage.
 *
 * WHY THIS EXISTS
 * ---------------
 * src/proxy.ts is the Next.js 16 global edge gate (Next 16 renamed the
 * middleware convention; PROXY_FILENAME === 'proxy'). It is fail-CLOSED: any
 * /api/* request whose path+method is not in PUBLIC_API_ROUTES must present a
 * Bearer token or an X-API-Key, else 401.
 *
 * But the edge only verifies credential PRESENCE. It cannot reach Prisma, so the
 * authoritative session and tenant check is per-route, via requireAuth() from
 * @/lib/api-auth (or an equivalent helper). A route that is not in the edge
 * allowlist and also forgets its in-file auth check is reachable by anyone who
 * sends `Authorization: Bearer anything`.
 *
 * That is a silent failure mode: nothing errors, the route just quietly serves
 * data. This guard turns it into a build failure.
 *
 * WHAT IT CHECKS
 * --------------
 *  A. Auth coverage — every API route handler that the edge allowlist does NOT
 *     cover must reference a known auth helper, unless it appears in the
 *     documented EXCEPTIONS table below.
 *  B. Prefix over-match — only allowlist entries whose path ends in `/` may
 *     match descendants. An exact entry such as `/api/health` must not expose
 *     `/api/health/deep` or `/api/health-anything` by accident.
 *
 * The allowlist is PARSED from src/proxy.ts, never duplicated here, so the
 * guard cannot drift from the thing it is checking. If parsing yields nothing
 * the guard fails loudly rather than passing vacuously.
 *
 * Dependency-free by design: bun.lock cannot be regenerated in restricted
 * environments and CI runs `bun install --frozen-lockfile`, so this must not
 * add a package.
 *
 * Usage: node scripts/validate-route-auth.mjs
 * Exit:  0 when all invariants hold, 1 with a list of violations otherwise.
 */
import { walk } from './shared/walk.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const violations = [];
const notes = [];
const fail = (msg) => violations.push(msg);

// ─── 1. Parse the authoritative public-route table ──────────────────────────

const proxyPath = 'src/proxy.ts';
if (!existsSync(join(root, proxyPath))) {
  console.error(`validate-route-auth: FATAL — ${proxyPath} not found; cannot determine the edge allowlist.`);
  process.exit(1);
}
const proxySrc = read(proxyPath);

/** @type {{path: string, methods: string[]}[]} */
const allowlist = [];
const entryRe = /\{\s*path:\s*'([^']+)'\s*,\s*methods:\s*\[([^\]]*)\]\s*\}/g;
for (const m of proxySrc.matchAll(entryRe)) {
  const methods = [...m[2].matchAll(/'([A-Z]+)'/g)].map((x) => x[1]);
  allowlist.push({ path: m[1], methods });
}

if (allowlist.length === 0) {
  // Guard against a proxy refactor silently disabling this check.
  console.error('validate-route-auth: FATAL — parsed 0 entries from PUBLIC_API_ROUTES.');
  console.error('  The allowlist format in src/proxy.ts probably changed; update this script.');
  process.exit(1);
}

// Query-string auth bypasses are forbidden. Keep this check against the proxy,
// where request URL handling lives, rather than the route-table helper.
const publicQueryParams = [...proxySrc.matchAll(/PUBLIC_QUERY_PARAMS[\s\S]*?\[([^\]]*)\]/g)]
  .flatMap((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
if (publicQueryParams.length > 0) {
  fail(`query-parameter auth bypass found in ${proxyPath}: ${publicQueryParams.join(', ')}`);
}
if (!proxySrc.includes('matchesPublicApiRoute(PUBLIC_API_ROUTES, pathname, method)')) {
  fail(`${proxyPath} does not use the shared exact/prefix matcher for PUBLIC_API_ROUTES`);
}

// ─── 2. Enumerate API route files and the methods they export ────────────────

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

/**
 * Known auth helpers. A route referencing any of these is considered to perform
 * its own authoritative check. Deliberately broad: the point is to catch routes
 * with NO auth concept at all, not to police which helper they chose.
 *
 * `withCompany` (from @/lib/voice/api-helpers) is the Voice & Contact Center
 * route wrapper: it unconditionally calls requireCompanyAuth() from
 * @/lib/api-auth and returns 401 before the handler runs, so referencing it is
 * equivalent to referencing an auth helper directly.
 *
 * `clientRoute` (from @/lib/portal/auth) and `internalRoute` (from
 * @/lib/internal/auth) are the wrappers for the two halves of the client
 * services wall: `/api/portal/**` and `/api/internal/**`. Both authenticate
 * with verifySessionToken — against the client and the internal audience
 * respectively — and return 401 before the handler runs.
 *
 * `legacyTenant` (from @/lib/api/legacy-session) carries the tenant resolution
 * for the pre-`secureRoute` `/api/*` routes. It throws LegacyAuthError(401) when
 * no valid session is presented and 403 when the user holds no live company
 * membership, and it filters by the company that membership belongs to. It is
 * the canonical helper for these routes, listed as a mechanism in the route
 * classification, so a route that calls it is authenticated and tenant-scoped.
 *
 * `platformRoute` (from @/lib/platform/http) is the `/api/v1/platform/**`
 * wrapper: it resolves a principal from the API key or session, refuses with
 * 401 when there is none, enforces the route's declared scope, and only then
 * calls the handler.
 *
 * `requireRole` (from @/lib/api-auth) is the role-enforcing companion to
 * `requireAuth`: it throws Unauthorized when no session exists and Forbidden
 * when the authenticated user lacks a required role.
 *
 * `requireStudioActor` (from @/lib/technology-studio/api-guard) is the shared
 * super-admin/tenant guard for every Technology Innovation Studio route. It
 * calls requireRole('super_admin', 'platform_super_admin') and returns JSON
 * 401/403 before the route performs any database work; the studio routes are
 * intentionally not added to PUBLIC_API_ROUTES.
 *
 * `requireCompanyIntegrationActor` (from @/lib/integrations/oauth/http) requires an authenticated
 * user and company context; connector mutations additionally enforce owner/admin.
 */
const AUTH_HELPER_RE =
  /@\/lib\/portal\/auth|@\/lib\/internal\/auth|@\/lib\/api\/legacy-session|@\/lib\/platform\/http|@\/lib\/integrations\/oauth\/http|requireCompanyIntegrationActor|clientRoute|internalRoute|legacyTenant|platformRoute|platformHandler|@\/lib\/api\/machine-auth|@\/lib\/api-auth|@\/lib\/route-auth|@\/lib\/auth|@\/lib\/v1\b|@\/lib\/v1'|@\/lib\/voice\/api-helpers|v1Handler|secureRoute|requireAuth|requireRole|requireStudioAccess|requireStudioActor|withAuth|withCompany|authenticate|verifySession|verifySessionToken|verifyToken|getSession|getLockoutStatus/;

const apiDir = join(root, 'src/app/api');
if (!existsSync(apiDir)) {
  console.error('validate-route-auth: FATAL — src/app/api not found.');
  process.exit(1);
}

/** @type {{rel: string, routePath: string, methods: string[], hasAuth: boolean}[]} */
const routes = [];
for (const file of walk(apiDir)) {
  if (!file.endsWith(`${sep}route.ts`) && !file.endsWith(`${sep}route.js`)) continue;
  const rel = relative(root, file);
  const routePath = '/api/' + relative(apiDir, dirname(file)).split(sep).join('/');
  const src = readFileSync(file, 'utf8');
  const methods = [...src.matchAll(/export\s+(?:async\s+function|const)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)]
    .map((m) => m[1]);
  routes.push({ rel, routePath, methods, hasAuth: AUTH_HELPER_RE.test(src) });
}

// ─── 3. Documented exceptions ────────────────────────────────────────────────
// Each entry must state WHY it is acceptable, so the list cannot become a place
// to quietly dump routes nobody reviewed.

/** @type {Record<string, string>} */
const EXCEPTIONS = {
  // The stack register is public in two forms: the exact list at /api/ecosystem
  // and the per-row detail beneath it. The exact entry cannot legitimately cover
  // a descendant, so the descendant is listed here rather than left to inherit
  // publicity by accident. Verified: both handlers read only static catalogue
  // data from @/lib/ecosystem — no db import, no companyId, no process.env, no
  // tenant data — and both are also covered by the /api/ecosystem/ prefix entry
  // in src/proxy.ts.
  '/api/ecosystem/[slug]':
    'Intentionally public catalogue detail beneath the exact /api/ecosystem entry; ' +
    'static data only (no db import, no companyId, no tenant data), also covered by ' +
    "the '/api/ecosystem/' prefix allowlist entry.",
  '/api/enterprise/roadmap':
    'Serves static content from @/lib/enterprise-roadmap. Verified: no db import, ' +
    'no companyId, no process.env, no tenant data. Not in the edge allowlist, so a ' +
    'Bearer header is still required to reach it at all.',
};

// ─── 4. Check A — auth coverage ──────────────────────────────────────────────

/** Does the edge allowlist cover this path+method? */
function edgeCovers(routePath, method) {
  return allowlist.some((entry) => {
    const matchesPath = entry.path.endsWith('/')
      ? routePath.startsWith(entry.path)
      : routePath === entry.path;
    return matchesPath && entry.methods.includes(method);
  });
}

let checked = 0;
for (const r of routes) {
  if (r.methods.length === 0) continue; // no exported handler; nothing serves
  for (const method of r.methods) {
    if (edgeCovers(r.routePath, method)) continue; // intentionally public
    checked++;
    if (r.hasAuth) continue;
    if (EXCEPTIONS[r.routePath]) continue;
    fail(
      `${r.rel}: ${method} ${r.routePath} is not in the proxy.ts allowlist and references no auth helper. ` +
      `It is reachable with any ` +
      `'Authorization: Bearer x' header. Add requireAuth()/secureRoute()/v1Handler, ` +
      `or add it to PUBLIC_API_ROUTES if it is genuinely public.`,
    );
  }
}

// Stale exceptions are a smell: if a route gains auth or disappears, its
// exception should be removed so the list stays honest.
for (const path of Object.keys(EXCEPTIONS)) {
  if (!routes.some((r) => r.routePath === path)) {
    notes.push(`exception for ${path} is stale — no such route exists any more; remove it`);
  }
}

// ─── 5. Check B — accidental prefix over-match in the edge allowlist ────────
// Exact entries must never behave like prefixes. Prefix entries are intentional
// only when the path ends in `/`; those are the only ones that are skipped here.

for (const entry of allowlist) {
  if (entry.path.endsWith('/')) continue; // an explicit, slash-delimited prefix
  const shadowed = routes.filter(
    (r) => r.routePath !== entry.path && r.routePath.startsWith(entry.path),
  );
  for (const r of shadowed) {
    const overlapping = r.methods.filter((m) => entry.methods.includes(m));
    if (overlapping.length === 0) continue;
    // A route with its own exact public entry was listed intentionally; this
    // check is only about paths that inherit publicity from a broader entry.
    if (allowlist.some((candidate) => candidate.path === r.routePath && candidate.methods.some((m) => overlapping.includes(m)))) continue;
    if (EXCEPTIONS[r.routePath]) continue;
    if (r.hasAuth) continue; // an independent handler check still protects it
    fail(
      `${r.rel}: ${overlapping.join('/')} ${r.routePath} would be made public by an accidental ` +
      `startsWith match on exact allowlist entry '${entry.path}' in ${proxyPath}.`,
    );
  }
}

// ─── 6. Report ───────────────────────────────────────────────────────────────

console.log(
  `validate-route-auth: ${routes.length} API route files, ` +
  `${checked} non-public handler(s) checked, ` +
  `${allowlist.length} allowlist entries, ` +
  `${Object.keys(EXCEPTIONS).length} documented exception(s)`,
);
for (const n of notes) console.log(`  note: ${n}`);

if (violations.length) {
  console.error(`\nvalidate-route-auth: FAILED with ${violations.length} violation(s)\n`);
  for (const v of violations) console.error(`  ✗ ${v}`);
  process.exit(1);
}
console.log('validate-route-auth: OK — every non-public API handler references an auth helper');
