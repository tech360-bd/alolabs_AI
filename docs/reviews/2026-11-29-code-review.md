# Repository review — highest-value improvements

**Repository:** `tech360-bd/alolabs_AI` (ALO Labs AgentOS — Next.js 16 / React 19 / Prisma)
**Branch reviewed:** `arena/f2f5833e-alolabs-ai` @ `7a15a5f`
**Date:** 2026-11-29
**Scope:** 1,457 TS/TSX files (~307k LOC), 573 `route.ts` handlers, 286 test files, 288 Prisma models.

Nothing in the repository was modified, committed, or pushed. This is a read-only review.

Ordered by value: confirmed security bypasses first, then correctness/ops, then tests, then DX.

---

## 1. SSRF guard bypass: IPv4-mapped IPv6 in hex form is not blocked

**`src/lib/webhooks/ssrf-guard.ts:56-62`**

```ts
const mappedMatch = lower.match(/^::ffff:(?:0:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
```

The regex only recognises the **dotted** quad form (`::ffff:127.0.0.1`). Node's URL parser canonicalises the bracketed literal to hex notation before the guard ever sees it, so the match fails and execution falls through to `return { blocked: false }`.

Verified against this repo's Node (v22.22.3):

| Input URL | `parsed.hostname` | `isBlockedIP()` result |
|---|---|---|
| `http://[::ffff:127.0.0.1]/` | `::ffff:7f00:1` | **blocked: false** |
| `http://[::ffff:0:127.0.0.1]/` | `::ffff:0:7f00:1` | **blocked: false** |
| `http://[::ffff:169.254.169.254]/` | `::ffff:a9fe:a9fe` | **blocked: false** |
| `http://127.0.0.1/` | `127.0.0.1` | blocked: true |

**Why it matters.** `checkSsrf()` is the only guard on outbound requests that carry user- or agent-controlled URLs:

- `src/lib/webhooks/dispatcher.ts:62` — tenant-supplied webhook URLs
- `src/lib/research/public-page.ts:208,524` — arbitrary page research
- `src/lib/discovery/engine.ts:154` — provider/model discovery endpoints

Against cloud metadata (`169.254.169.254`) this is credential theft. There is a second, independent path: a controlled hostname whose **AAAA record is `::ffff:7f00:1`** also passes, because `checkSsrf()` hands each resolved record to the same `isBlockedIP()`. So DNS-based bypass needs no URL trick at all.

The sibling guard `src/lib/security/ssrf.ts:60-73` handles this correctly, which shows the intended behaviour is known — it just was not applied here.

**Fix.** Normalise any `::ffff:` prefix by decoding the last 32 bits to IPv4 (both hex-group and dotted forms), rather than regex-matching the dotted form only. Set a default-deny for any IPv6 form matching `^::ffff:` that does not decode cleanly.

---

## 2. The regression test for #1 tests the string, not the parsed host

**`__tests__/api/f5-ssrf-mapped-ipv6.test.ts:13`**

```ts
const result = _isBlockedIPForTests('::ffff:127.0.0.1');
expect(result.blocked).toBe(true);
```

Twelve `it()` blocks for "F5: SSRF — IPv4-mapped IPv6 normalization", all passing, and all feeding the dotted literal **directly** to the internal helper. Nothing in the file passes a URL through `new URL()` or calls the exported `checkSsrf()` — the function production code actually uses. The test therefore asserts a property of an input shape that the parser normalises away, which is exactly why defect #1 survived CI.

**Why it matters.** This is the highest-leverage test gap in the repo: a security control has a green regression suite that cannot detect the bypass. Same shape applies to `src/lib/security/ssrf.ts`, which has one referencing test file and none for `assertSafeExternalUrl()` (the only function that performs DNS resolution).

**Fix.** Add cases that call `await checkSsrf('http://[::ffff:127.0.0.1]/')` and assert `allowed === false`, for both the dotted and hex forms, plus a `checkSsrf()` case for a hostname fixture. Keep the unit test, but make it secondary.

---

## 3. Rate limits are keyed on a client-controlled header

**`src/proxy.ts:193-197`, and the same block copied into six routes**

```ts
const trustProxy = process.env.TRUST_PROXY === 'true' || process.env.TRUST_PROXY === '1';
if (trustProxy) {
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
```

The `TRUST_PROXY` gate exists but is only applied to `x-forwarded-for` — **`x-real-ip` is trusted unconditionally.** Callers that can reach the app without a rewriting reverse proxy (the documented dev/compose setup binds `127.0.0.1:3011`, and `docker-compose.prod.yml:29` does the same) set `x-real-ip` to whatever they like and land in a fresh rate-limit bucket on every request.

The same function is copy-pasted, with variations, into:

- `src/app/api/auth/login/route.ts:22`
- `src/app/api/auth/mfa/verify/route.ts:31`
- `src/app/api/auth/password-reset/route.ts:25`
- `src/app/api/auth/register/route.ts:91`
- `src/app/api/email/track/open/[token]/route.ts:35`
- `src/app/api/tenant-gateway/route.ts:537`

Worse, `src/app/api/public/contact/route.ts:177` diverges entirely:

```ts
const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
```

No `TRUST_PROXY` check, and it takes the **leftmost** hop — the value the client writes — rather than the rightmost hop the proxy appended (`src/proxy.ts:195-201` correctly uses `.at(-1)`). `nginx.conf.example:53-54` and `deploy/caddy/alolabs.net.Caddyfile:53` set `X-Real-IP` from `{remote_host}`/`$remote_addr`, so behind the intended proxy the value is trustworthy; the risk is the seven call sites that assume that without checking.

**Why it matters.** Login lockout (`login/route.ts:64`), MFA attempt limits, password-reset throttling and email-open dedupe all key on this value. An attacker who can reach the port directly can rotate the key per request and defeat each limit, while a shared-NAT user can only get themselves locked out.

**Fix.** One module (`src/lib/request-ip.ts`): pair-IP only when `TRUST_PROXY` is unset; `x-forwarded-for` rightmost hop when set; never `x-real-ip` unless `TRUST_PROXY` is set; return a stable sentinel (`'unknown'`) rather than a header value otherwise. Replace all seven copies.

---

## 4. Two SSRF implementations with different rules; a fix lands in one half the call sites

**`src/lib/security/ssrf.ts`** (158 lines, 7 importers) vs **`src/lib/webhooks/ssrf-guard.ts`** (122 lines, 4 importers).

They disagree on material policy:

| Rule | `security/ssrf.ts` | `webhooks/ssrf-guard.ts` |
|---|---|---|
| Numeric / hex / octal IPv4 (`2130706433`, `0x7f000001`) | explicitly rejected (line 118) | not handled |
| Embedded URL credentials (`user:pass@host`) | rejected (line 104) | not handled |
| `.local` / `.internal` TLD suffixes | rejected (line 111) | not handled |
| Hostname blocklist | 8 entries | 6 entries (missing `metadata.goog`, `.aws`, `instance-data`) |
| `https:`-only default in production | yes (`allowHttp` defaults false) | accepts `http:` and `https:` always |
| CGNAT `100.64.0.0/10` | blocked | **not in range list** |
| IPv6 ULA / link-local | `fc|fd|fe[89ab]|ff` | `fc|fd`, `fe80` only — misses `fe90::`, `feb0::`, `ff00::` |
| IPv4-mapped IPv6 | handled | broken (#1) |

**Why it matters.** A reviewer patching the webhook guard (the one with the obvious bug) will not touch the platform/command-router/integrations path, and vice versa. `assertSafeExternalUrl` is used by `src/lib/ai-router/command-router.ts:616` and `src/lib/integrations/types.ts:187`, while `checkSsrf` guards webhooks and page research — so "we fixed SSRF" is true of half the system.

**Fix.** Delete `webhooks/ssrf-guard.ts`; re-export `checkSsrf`/`checkRedirectSsrf` shims from `security/ssrf.ts` so the four call sites keep compiling; port the missing CIDRs into the single implementation. Then extend `f5-ssrf-mapped-ipv6.test.ts` into a table-driven suite over both encodings.

---

## 5. API-key quota is read-then-write, and only enforced on one of four routes

**`src/lib/api/entitlements.ts:61` and `:92-100`**

```ts
if (entitlement.quotaUsed >= entitlement.quotaLimit) { throw ... }   // read
…
await db.entitlement.update({ data: { quotaUsed: { increment: units } } });  // write later
```

Two round trips, no transaction, no conditional predicate — the classic TOCTOU burst pattern that `src/lib/rate-limiter.ts:1-30` documents as the defect it was written to remove. N concurrent requests all observe the same `quotaUsed` and all pass.

Compounding it: **`incrementUsage` is called from exactly one route** — `src/app/api/v1/ai/tasks/route.ts:167`. The other three metered routes (`/api/v1/ai/capabilities`, `/api/v1/ai/usage`, `/api/v1/ai/health`) never increment. So quota is consumed and checked on `tasks` and is effectively unlimited everywhere else. The increment itself is wrapped in a bare `catch { /* best-effort */ }` (`entitlements.ts:99`), so a failed write silently grants free usage.

**Why it matters.** This is the metering boundary for a billed product. After fixing it, quota enforcement will start *rejecting* traffic that currently succeeds — which is why it is worth fixing deliberately rather than discovering it under load.

**Fix.** Move the increment into `requireEntitlement`, and make it the admission decision:

```ts
const { count } = await db.entitlement.updateMany({
  where: { companyId_serviceId: {...}, quotaUsed: { lt: entitlement.quotaLimit } },
  data: { quotaUsed: { increment: 1 } },
});
if (count === 0) throw new V1Error('Usage quota exceeded.', 429, 'QUOTA_EXCEEDED');
```

Then delete the per-route `incrementUsage` calls. Add a concurrency test (10 parallel calls against `quotaLimit: 5`) — none exists today.

---

## 6. The per-key limiter that protects metered `/v1` traffic is not the shared limiter

**`src/lib/api/rate-limit.ts`** — a module-level `Map` with an in-process `setInterval` sweep. No Redis path, not shared across replicas, lost on deploy.

It is the limiter used by `src/lib/api/entitlements.ts:16` for `CompanyApiKey.rateLimit` on `/v1` — i.e. the limit that gates billed API traffic.

Meanwhile:

- `src/lib/security/rate-limiter.ts` is documented as *the* authoritative limiter (atomic Redis Lua `EVAL:SLIDING`, in-process fallback).
- `src/lib/rate-limiter.ts:1-30` already **delegates** to it, with a comment explaining that an advisory-in-the-burst-case limiter was removed for exactly this reason.
- `src/lib/api-gateway.ts:36-42,330` implements a **third** store (`rateLimitStore`) and its own `checkRateLimit`.

So there are three limiters, and the one on the money path is the least robust. `f7-rate-limit-per-key.test.ts` tests `api/rate-limit.ts` — it can never detect that the limiter isn't shared, because sharing is not a property a unit test on a `Map` can express.

**Why it matters.** With more than one app replica (the compose stack supports it) a key configured at 10 req/min gets 10×N. The comment in `security/rate-limiter.ts` promises "Redis: one atomic Lua script per check" — true of the module, not of the path that enforces `rateLimit`.

**Fix.** Delete `src/lib/api/rate-limit.ts`; point `entitlements.ts` and `api-gateway.ts` at `security/rate-limiter.ts#checkLimit`. It is already `async`, so the `f7` test becomes an `await` — do that rather than keeping a synchronous shim.

---

## 7. `db push` against production in the deployment guide

**`DEPLOYMENT.md:131`, `:402`, `:492`**

```bash
bunx prisma generate
bun run db:push          # "Push schema to database (creates/updates tables)"
```

Three places instruct an operator to apply schema changes to the **production** database with `db push`, which is unversioned, non-transactional, drops columns/tables without confirmation prompts, and creates no rollback path.

Everything else in the repo says the opposite:

- `deploy/scripts/deploy.sh:133-212` uses `prisma migrate status` / `prisma migrate deploy`, and line 135 states plainly that `prisma/migrations/mysql/*.sql` are reviewed manual SQL that deploy does not apply.
- `AGENTS.md:18` — "**Never reset a database.** No `prisma migrate reset`, no `db push --force-reset`."
- `ALO_LABS_DATABASE_VERIFICATION.md:12` marks migration history **FAIL** and line 17 says do not run `db push` against production until staging is verified.
- `scripts/check-migrations.mjs` exists specifically to gate destructive DDL.

The same section (`DEPLOYMENT.md:124-137`) also says "The application uses SQLite via Prisma ORM" and recommends `POSTGRES_URL` for concurrency — but `src/lib/production-database.ts:36-42` refuses to start on both (`PRODUCTION_ALLOWED_PROVIDERS = ['mysql','mariadb']`) and `/api/health/ready` returns 503.

**Why it matters.** This is the highest-consequence documentation defect in the repo: it is the file an operator opens at 2 a.m., and following it destroys schema without a backup. Every other safety mechanism — the migration gate, the deploy script, the safety scan in CI (`database-safety-scan.sh`) — is bypassed by the documented path.

**Fix.** Replace §5 and the upgrade checklist with the `migrate deploy` sequence from `deploy/scripts/deploy.sh`, including the explicit "take a backup, then verify `migrate status`" step. Delete the SQLite/PostgreSQL paragraph or redirect it to "local development only", linking `src/lib/production-database.ts`. Consider a CI check (like `validate-workflow-security.mjs`) that greps `DEPLOYMENT.md` for `db push`.

---

## 8. Root README counts have drifted from the code they claim to measure

**`README.md:14-25`**

> Current schema: **272 Prisma models** … and **557 API routes**

Actual: `grep -c '^model ' prisma/schema.prisma` → **288**; `find src/app/api -name route.ts` → **573** files.

**Why it matters.** The repository's real strength is its "evidence, not claims" posture — `ALO_LABS_VERIFIED_BASELINE_*`, `scripts/validate-route-auth.mjs` parsing the allowlist out of `src/proxy.ts` rather than duplicating it, `f5`/`f7` regression tests. Hand-maintained counts in the README undercut that: a reviewer who counts gets a different number than the one advertised, and stops trusting the rest of the document. It also makes every schema change a doc change that nobody remembers.

**Fix.** Either drop the numbers ("288 models, MySQL and SQLite parity — see `prisma/schema.prisma`"), or generate the line: a 10-line script writing a fenced block between markers, run in CI with `git diff --exit-code` — the same pattern already used for `prisma/schema.mysql.prisma` in `ci.yml:78-91`.

---

## 9. `/api/metrics` label filter silently applies only the last label

**`src/app/api/metrics/route.ts:39-43`**

```ts
for (const [key, value] of Object.entries(labelFilters)) {
  where.labels = { contains: `"${key}":"${value}"` };
}
```

Three problems in five lines:

1. **Assignment inside the loop**, so a request with `{"env":"prod","region":"eu"}` filters on `region` only and returns rows from every environment. Wrong data, 200 OK.
2. The filter is a raw substring against serialized JSON, so a value containing `"` silently matches nothing — and one containing a fragment can over-match.
3. `take: 10000` at line 57 for the aggregation path, aggregated in JS after the fact (`:58-90`); same pattern at `src/app/api/metrics/prometheus/route.ts:20` and `src/app/api/observability/dashboard/route.ts:58,162`.

**Why it matters.** Metrics dashboards are how you decide whether the system is healthy. A filter that quietly ignores one of its predicates is worse than one that errors. `grep` finds no test covering this handler (`metrics-client.test.ts` tests the client, not the route).

**Fix.** Build one predicate per label with `where.AND = [...]` (or use `Prisma.JsonFilter` paths if the column is JSON). Push aggregation into `groupBy`/`aggregate` instead of loading 10k rows. Add a test with two labels asserting the returned rows match both.

---

## 10. Test-suite blind spots concentrated around the security core

| Module | Lines | Test files referencing it |
|---|---|---|
| `src/lib/auth.ts` (session issue/verify/idle/audience) | 459 | 1 |
| `src/lib/security/ssrf.ts` | 158 | 1 |
| `src/lib/api/entitlements.ts` | 100 | 1 (and it mocks `incrementUsage`) |
| `src/lib/redis.ts` (memory-fallback semantics) | ~400 | 0 |
| `src/app/api/metrics/route.ts` | 150 | 0 |

286 test files against 573 route handlers is a reasonable ratio; the gaps are not evenly distributed — they cluster exactly where a defect is silent.

Two structural causes:

**(a) `__tests__/setup.ts:26-33` stubs global fetch to always succeed.**

```ts
global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}), ... }));
```

Any test that forgets to opt into `__tests__/helpers/real-fetch.ts` exercises a provider that returns `{}` with status 200. Provider parsing, error mapping and retry paths are unreachable in those tests, and a broken integration reads as a pass. The `SKIP_PAID_SERVICES` guard (`setup.ts:17-23`) is a good pattern; make the default stub *throw* and require an explicit opt-in instead of the reverse.

**(b) 80 test files `vi.mock('@/lib/db')`.** Necessary for speed, but it means every Prisma-level assumption — unique constraints, foreign keys, `updateMany` predicate counts, transaction isolation — is unverified. `__tests__/helpers/fake-db.ts` implements `where` matching by hand, so it can disagree with Prisma without failing. `__tests__/integration/sqlite-foreign-keys.test.ts` and `prisma-foreign-keys.test.ts` exist; the same treatment is warranted for `updateMany`-based quota admission (#5) and for the session table's uniqueness.

---

## 11. Two lockfiles, only one of them verified

**`bun.lock` (238 KB) and `package-lock.json` (491 KB)** are both committed, and both are used:

| Consumer | Package manager | Lockfile |
|---|---|---|
| `packageManager` in `package.json`, `AGENTS.md:28` | bun | `bun.lock` |
| `ci.yml:63` (app install) | bun | `bun.lock` |
| `Dockerfile:9` | `npm ci` | `package-lock.json` |
| `ci.yml:209` (login-browser job) | `npm ci` | `package-lock.json` |
| `tests/browser`, `tests/reliability` | `npm ci` | own lockfiles |

**Why it matters.** Nothing verifies the two agree. `bun add <pkg>` updates `bun.lock`; CI passes; the Docker image — built with `npm ci` against a stale `package-lock.json` — either fails to find the module or ships a different resolved tree than the one that was tested. The failure surfaces at deploy, not at review.

**Fix.** Either delete `package-lock.json` and convert the three `npm ci` call sites to `bun install --frozen-lockfile`, or add a CI step: `bun install --frozen-lockfile && git diff --exit-code package-lock.json`. The first is fewer moving parts; the second is a one-line gate.

---

## 12. `AGENTS.md` misstates the suite size, and the root directory is 73 markdown files

**`AGENTS.md:11`** — "~250 Prisma models, ~500 API routes, ~2,100 tests". The test count is off by an order of magnitude (286 test *files*; the figure presumably counts `it()` blocks, but "~2,100 tests" reads as files and misleads anyone estimating CI time). The model and route counts are stale the same way as #8.

**Root directory inventory:** 73 `.md` files, including:

- `ALO_LABS_COMPLETE_FILE_INVENTORY.md` — 490 KB
- `ALO_LABS_FINAL_FILE_HASHES.txt` — 118 KB, `ALO_LABS_VERIFIED_BASELINE_HASHES.txt` — 115 KB
- Four near-identical audits: `REQUESTED_LINKS_AUDIT_2026-11-02`, `-11-24`, `-11-28`, `-11-29`
- Two manifests whose names differ only by a hyphen: `PRODUCTION-MANIFEST.md`, `PRODUCTION_MANIFEST.md`
- Overlapping families: `SECURITY.md` / `SECURITY-GUIDE.md` (docs), `BACKUP_RECOVERY.md` / `BACKUP-GUIDE.md` / `BACKUPS.md` (docs), `DEPLOYMENT*` × 5

Plus 235 more markdown files under `docs/`.

**Why it matters.** These are point-in-time audit artifacts — hashes, inventories, dated link audits — that are correct on the day they are written and misleading every day after. They are not garbage; they are evidence, and some (e.g. `ALO_LABS_UNVERIFIED_CAPABILITIES.md`) are genuinely valuable because they are honest about what is *not* proven. But sitting in the repo root alongside `README.md`, they compete with the seven documents a new contributor actually needs.

**Fix.** Move dated artifacts to `docs/audit/<date>/` (the directory shape already exists) and keep the root to living documents. Merge the duplicate families. State the suite size as "286 test files" or generate it.

---

## 13. `validate-route-auth.mjs` is load-bearing but undocumented, and has a coverage hole

**`scripts/validate-route-auth.mjs`** parses `PUBLIC_API_ROUTES` out of `src/proxy.ts` and fails the build when a route is neither allowlisted nor auth-checked. It is one of the better-engineered guards in the repo — it parses the source rather than duplicating the table, and fails loudly if parsing yields nothing.

Two issues:

1. **Undocumented where it matters.** It is referenced in `ci.yml:157-164` with a good comment, but not in `README.md` or `AGENTS.md`'s "Route authorization — pick a wrapper" section — so a contributor adding a route learns about the guard only when CI fails.
2. **It only recognises `secureRoute`/`requireAuth`.** It does not know about `platformRoute` (`src/lib/platform/http.ts`), which is the wrapper for `/api/v1/platform/**` and resolves principals through `src/lib/platform/principal.ts` — a completely separate auth path (workspace/`alo_pk_` keys) from `secure-route.ts` (company membership/`alo_` keys). Nine-plus platform routes have their own auth model and are outside the guard's model of the world.

**Why it matters.** The guard's value is that it converts a silent failure into a build failure. That property holds only for the routes whose wrapper it recognises; the platform surface — the *public product*, the one with self-registered users — is the place where a missed auth check is most likely and least covered.

**Fix.** Teach the script `platformRoute(` and `requirePlatformAdmin(` as valid auth markers, and add a `PLATFORM_ALLOWLIST` for genuinely public platform routes. Document the guard in `AGENTS.md` next to the wrapper table.

---

## Also worth doing (lower value, cheap)

- **`src/app/api/v1/platform/admin/licences/route.ts:28`** spawns `process.execPath` on every `GET`. Cache the JSON for a few minutes; an admin refreshing the panel is process-spawn churn for a value that changes only when dependencies do.
- **`src/app/api/public/contact/route.ts:25`** — module-level `hits` Map with no eviction and no size cap; unbounded growth on a fully public endpoint. It also lacks the `TRUST_PROXY` handling in #3.
- **`src/proxy.ts` auth-header contract half-unused.** The proxy stamps `x-alo-authenticated-user-id` after JWT verification (`proxy.ts:~348`), and nothing in `src/` reads it — only `src/__tests__/lib/proxy-jwt-auth.test.ts`. Either routes should trust it for a single DB-free identity read, or the header should be dropped; today it is dead surface that implies a guarantee nobody relies on.
- **Three rate limits on `/api/auth/login`.** `proxy.ts:470` (10/min per IP), plus `login/route.ts:39` (20/min per IP) and `:54` (5/min per email) via `security/rate-limiter.ts`. Redundant limits are fine; three different stores with different sharing semantics are not. Consolidating per #6 makes this one coherent policy.
- **`package.json` `start` script** uses shell `${PORT:-3011}`, which does not run on Windows `cmd`; `ecosystem.config.js` and the Dockerfile both work around it. `cross-env` or a node wrapper would make `npm start` portable.

---

## Suggested order of work

1. **#1 + #2 + #4** — one SSRF module, correct IPv4-mapped handling, tests that go through `checkSsrf()`. ~1 day, closes a confirmed bypass.
2. **#3** — one `getClientIp()`, seven call sites. ~half a day, restores every brute-force limit.
3. **#7** — fix the deployment guide before it is used. ~1 hour, prevents data loss.
4. **#5 + #6** — atomic quota, one shared limiter. ~1 day; coordinate with billing because enforcement becomes real.
5. **#9, #10, #11, #12, #13** — correctness and hygiene, incremental.

Deterministic, cheap, and buildable today: **#7, #8, #12, #11**.
Requires design judgement: **#5, #6, #13**.
