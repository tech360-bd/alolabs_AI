# ALO Labs — PR #108 Final Security Review, Exposure Containment & Production Readiness

| Field | Value |
|---|---|
| Report date | 2026-12-03 (UTC); second verification pass 2026-12-04 (UTC) |
| Repository | `tech360-bd/alolabs_AI` (public) |
| Pull request | #108 `arena/fe339399-alolabs-ai` → `main` |
| PR head / base | `f2ea8e31b068222e8ed0cdb64862dfb584991272` / `99bfaf53e254a51b75def9881f2c4e6d4c6455bd` |
| Review mode | Read-only. No push, merge, deploy, branch, PR, production change, dependency change or secret retrieval. |
| Evidence sources | GitHub REST via `gh api`; local git (full clone); source reading; static analysis; `npm audit`; npm registry advisory bulk endpoint (read-only POST). Second pass: local vitest (full suite), eslint, two typecheck runs, two mutation runs in a disposable worktree |
| Corrections | The first pass mis-stated the PR file breakdown (B.2), the untracked count (B.3), route-test coverage (F.4) and several backlog figures (K.2). All are corrected in this revision; see M.2 |
| Secret handling | No secret value is printed. Variable names only; suspected values are masked or described by shape. |

**Status legend**

- **VERIFIED** — observed directly in this session.
- **NOT VERIFIED** — could not be checked; the reason is stated.
- **RECOMMENDATION** — proposed, not executed.
- **OWNER DECISION** — requires the owner's authority.

---

## A. Executive Summary

**A.1 What was executed (all read-only)**

| Action | Result |
|---|---|
| GitHub baseline (repo, branch, PR, collaborators, forks, issues, releases, artifacts, security endpoints) | VERIFIED — Section B |
| Full history fetch (`git fetch --unshallow`; local `.git` only, no working-tree or remote change) | VERIFIED — 443 commits, 26 refs, 0 tags |
| Source review of every changed file in PR #108 (57 files) | VERIFIED — Section C |
| Static measurement of emergency-gate coverage across all 590 route files | VERIFIED — 41 of 526 mutating methods gated |
| Dependency Audit root-cause analysis | VERIFIED — `cross-spawn@7.0.6` in `bun.lock` (critical advisory) |
| Repository exposure inventory (working tree, full history, archives, fork, artifacts) | VERIFIED — Section E |
| Second pass: baseline re-verification (PR state, CI, history, working-tree integrity) | VERIFIED — unchanged; B, F.1, M.1 |
| Second pass: full local test suite, lint, typecheck, typecheck of tests | VERIFIED — 298 files, 3,256 tests, 0 failures; lint 0; both typechecks 0; F.3 |
| Second pass: mutation testing of the emergency gates (59 distinct mutations) | VERIFIED — 47 killed, 11 survived, 1 equivalent; F.5 |
| Production verification | NOT VERIFIED — SSH reset by Cloudflare; HTTPS blocked by sandbox network policy; no infrastructure connector is available in this session (G.1) |
| Staging acceptance (24 scenarios) | NOT VERIFIED — plan only, Section H |

**A.2 Findings in brief**

1. **PR #108 is well built but incomplete in coverage.** The emergency service, loader, fail-closed behaviour, audit trail and tests are sound. The stop is enforced at chosen chokepoints, not platform-wide: **41 of 526 mutating HTTP methods are gated; 485 are not**. Six classes of outbound or queue bypass exist (Section C.4).
2. **The Dependency Audit failure is pre-existing and now has a root cause.** `bun.lock` resolves `cross-spawn@7.0.6`, which carries a critical advisory (GHSA-ghv9-86vm-4v8m, range `>=7.0.0 <7.1.0`). `package-lock.json` resolves `7.1.2`; `npm audit` reports zero. PR #108 touches no dependency file.
3. **The public repository exposes source archives, an origin IP and probable personal data.** A 6.8 MB project zip and a 729 KB "production" tarball are tracked in every commit and mirrored in a public fork. The production origin address is written in clear text in four tracked files, one of them a `gh secret set PRODUCTION_HOST --body '<address>'` example. The legacy `audit/alo-labs` application contains consumer email addresses that need owner review. **No live credential was found in the working tree**; the only `.env` entries inside the archives are copies of the same example files, and the earlier pass over the zip found no credential in it.
4. **The tests do not pin every gate.** Mutation testing killed 47 of 59 gate mutations; 11 survive even against 72 test files (875 tests). Each survivor is a check that exists in the code but that no test would notice if it were removed (F.5). They are regression risks, not defects in the stop.
5. **Production and staging are unverified.** No production command was run. No staging scenario was run.
6. **Release gate: BLOCKED.** Recommendation: **C** (Section I).

**A.3 What was not executed**

Merge, deploy, restart, production database or Redis access, emergency-control activation, credential rotation, dependency or lockfile change, history rewrite, visibility change, branch protection change, artifact deletion, fork contact, outbound messaging.

**A.4 Disclosure of one earlier mutation**

During PR-1 implementation (before this review) the PR #108 description was edited once through the API to add a `## CI` section. No code, branch or history was changed during this review.

---

## B. Repository and PR Evidence

**B.1 Repository (VERIFIED, 2026-12-03T23:59:35Z and after)**

| Item | Value |
|---|---|
| Owner | user account `tech360-bd` (`orgs/tech360-bd` → 404) |
| Visibility | public |
| Created / last push | 2026-10-12T08:07:46Z / 2026-12-03T20:46:26Z |
| Default branch | `main` at `99bfaf53…` |
| Branch protection | `protected: false`; rulesets: none; no required status checks or reviewers |
| Collaborators | `tech360-bd` (admin), `alaminiubateee969-cmd` (write) |
| Forks | 1 — `alaminiubateee969-cmd/alolabs_AI`, public, created 2026-11-05T05:44:18Z, last push 2026-11-09T12:40:51Z |
| Open issues | 1 issue (#104) + PR #108 |
| Releases / tags | 0 / 0 |
| History | 443 commits, 26 refs |
| Actions artifacts | 814 (Section E.5) |
| Dependabot, secret-scanning, code-scanning, vulnerability-alert endpoints | HTTP 403 — **NOT VERIFIED** (token scope) |
| Repository security advisories | 0 |

**B.2 Pull request #108 (VERIFIED)**

| Item | Value |
|---|---|
| State | OPEN; `mergeable: true`; `mergeable_state: unstable` |
| Commits | `48bf8d03…`, `f2ea8e31…` |
| Files | 57 (51 modified, 6 added); +3,491 / −301 |
| New source | `src/lib/governance/emergency.ts`, `src/lib/governance/emergency-state.ts` (665 lines) |
| New tests | `__tests__/security/emergency-controls.test.ts`, `emergency-enforcement.test.ts`, `emergency-campaigns.test.ts`, `emergency-worker-loop.test.ts` (1,519 lines) |
| Reviews | 0 |
| Dependency files touched | none |

File count (corrected 2026-12-04): GitHub `changed_files`, the GitHub files API and `git diff --name-status 99bfaf5...f2ea8e3` all return the same 57 paths — 51 modified, 6 added (`emergency.ts`, `emergency-state.ts` and the four new suites). The first pass of this report said "53 modified, 4 added"; that breakdown was wrong and is superseded.

**B.3 Local checkout (VERIFIED)**

HEAD is the branch base `2f724b1`; the working tree is dirty (90 modified tracked files, 26 untracked paths). A blob-hash comparison against the PR head tree shows the working tree is **byte-identical to `f2ea8e3` for all 2,889 paths tracked at the PR head (0 missing, 0 differing)**. This was re-checked on 2026-12-04 after the full test suite, lint, both typechecks and both mutation runs, with the same result. The 26 untracked paths are the six files the PR adds (four emergency suites, `emergency.ts`, `emergency-state.ts`), the Redis workflow and its test, the technology-innovation-studio, legal and central-platform work, `prisma/baselines/`, two studio migrations with their test scripts, and this report. None was modified by this review.

**B.4 PR file list (VERIFIED)**

- Emergency control plane: `src/lib/governance/{emergency,emergency-state}.ts` (new), `engine.ts`, `http.ts`, `runtime.ts`, `autonomy.ts`, `types.ts`, `index.ts`
- Auth and HTTP gates: `src/lib/auth.ts`, `v1-auth.ts`, `api/bearer-session.ts`, `api/secure-route.ts`, `platform/principal.ts`, `api-gateway.ts`, `src/app/api/tenant-gateway/route.ts`, `src/lib/access/audit.ts`
- Queue: `src/lib/job-queue.ts`, `src/app/api/queues/**` (5 routes)
- AI router and paid providers: `src/lib/ai-router/router.ts`, `src/lib/integrations/workflows/lead-followup.ts`
- Outbound: `src/app/api/whatsapp/send/route.ts`, `whatsapp/campaigns/route.ts`, `sms/campaigns/route.ts`, `src/lib/voice/queue-worker.ts`, `voice/dialer.ts`
- Workers and schedulers: `src/lib/cron-jobs.ts`, `src/instrumentation.node.ts`, `src/lib/self-healing/index.ts`
- Control endpoints and UI: `src/app/api/emergency/route.ts`, `emergency/action/route.ts`, `src/components/panels/emergency-panel.tsx`
- Autonomy: `src/app/api/v1/agents/autonomy/[id]/route.ts`
- Tests: 4 new suites, `__tests__/setup.ts`, and 16 updated suites

---

## C. Emergency Governance Review

### C.1 Control model (VERIFIED)

Eight controls are defined in `emergency.ts`: `global_stop`, `stop_communication`, `block_apikeys`, `disable_paid`, `stop_queues`, `stop_gpu`, `read_only`, `revoke_sessions`.

- **Authority:** `POST /api/emergency` and `POST /api/emergency/action` require `super_admin`; the service re-checks the role. `GET /api/emergency` allows `super_admin` and `admin` (read only).
- **Lift:** requires a reason of at least 8 characters.
- **Audit:** the intent `AuditEvent` must succeed before any write. Activation order puts global stop first and lift last. Each change writes canonical `emergency_<name>` and legacy `emergency:<name>` `Settings` rows plus a `ServerLog`. The outcome event `emergency.effects` is best-effort.
- **Loader:** `emergency-state.ts` reads `Settings` keys that start with `emergency`, caches on `globalThis` for 5 s (1 s when unavailable), and treats an unreadable state as *all flags false with `source: 'unavailable'`*, which callers interpret as fail-closed.
- **Side effects:** session revocation and floor, cancellation of queued and processing jobs (GPU-filtered for `stop_gpu`), blocked-key counts.

### C.2 Where each control is enforced (VERIFIED)

| Control | Enforcement points | Notes |
|---|---|---|
| `global_stop` | `secureRoute`, `authenticateBearerSession`, 5 queue routes, 4 outbound routes, AI router, `job-queue` dispatch, cron, AgentOS and voice poll loops, self-healing | HTTP gate returns 503 `emergency_stop` with `retry-after: 60`; GET/HEAD/OPTIONS always allowed |
| `read_only` | same HTTP chokepoints; queue mutations; background loops | |
| `stop_communication` | HTTP gate for `kind: 'outbound'` routes; per-recipient re-check in WhatsApp and SMS campaigns; per voice job; per dial contact; engine denies `external.communicate` and `content.publish` | bypasses in C.4 |
| `block_apikeys` | `authenticateV1`, `verifyApiKey`, `resolvePrincipal`, tenant-gateway validate/execute → 503 `EMERGENCY_API_KEY_BLOCKED`; violation event `emergency_api_key_blocked` (high, risk 90) | fails closed |
| `disable_paid` | AI router paid ceiling closed until a successful state read | `SKIP_PAID_SERVICES=true` unchanged |
| `stop_queues` | `enqueue`, `dequeue`, `processQueue`, `reclaimExpiredLeases`, `retryDeadLetterJob`; queue routes → 503 `QUEUE_STOPPED` | socket bypass in C.4 |
| `stop_gpu` | `isGpuJobType` classification; GPU jobs left queued; GPU-class jobs cancelled in the database | handlers must poll `isJobCancelled()` |
| `revoke_sessions` | floor `emergency_sessions_revoked_at` in `verifyJwtSession` and `verifyLegacySession`; rows created at or before the floor are revoked and refused; legacy Settings-backed sessions deleted | the owner's own session is revoked too |

The policy engine denies everything except `safeRead` when the state is unavailable, denies `credentialKind: 'api_key'` when keys are blocked, denies `gpu: true` and `media.generate` when GPU is stopped, and denies `queue.dispatch` when queues are stopped. Autonomy now reads the real loader.

### C.3 Coverage measurement (VERIFIED)

Method: for every `src/app/api/**/route.ts`, each exported `POST`/`PUT`/`PATCH`/`DELETE` body was checked for a gated helper (`secureRoute`, `secureCrud`, `authenticateBearerSession`) or an explicit gate call (`emergencyMutationResponse`, `evaluateHttpEmergency`, `enforceHttpGovernance`, `enforceGovernance`, `enforceAgentExecution`, `assertDispatchAllowed`).

| Measure | Count |
|---|---|
| Route files | 590 |
| Mutating method exports | 526 |
| **With an emergency gate** | **41** |
| **Without any emergency gate** | **485** |

The 41 gated methods: `agent-runtime/execute` (POST, DELETE), `ai-security/events`, `billing/invoices`, `billing/payments`, `billing/subscriptions` (POST), `billing/subscriptions/[id]` (PATCH), `crm/pipelines` (POST, PUT, DELETE), `db/restore`, `email/send`, `enterprise/agent-factory/create`, `enterprise/conversations` (DELETE), `governance/evaluate`, `infra/ping`, `logs` (POST, DELETE), `marketplace/installs`, `marketplace/templates`, `memory` (POST, DELETE), `memory/[id]` (DELETE), `queues` (POST), `queues/[id]/items` (POST, PATCH), `queues/[id]/items/[itemId]` (PATCH), `queues/[id]/process`, `queues/dead-letter` (POST, DELETE), `research/analyze`, `seo` (POST, PUT), `sms/campaigns`, `sms`, `social/publish`, `sync`, `v1/agents/execute` (POST, DELETE), `whatsapp/campaigns`, `whatsapp/send`.

The 485 ungated methods by the first auth token found in the method body:

| Auth path | Ungated methods |
|---|---|
| `api-auth.requireAuth` | 94 |
| `api-auth.requireCompanyAuth` | 80 |
| `api-auth.requireRole` | 68 |
| `voice.withCompany` | 53 |
| v1 wrapper (`authenticateV1`: API-key block only) | 34 |
| `legacyTenant` | 32 |
| `verifySessionToken` direct | 21 |
| `internalRoute` wrapper | 17 |
| `api-auth.requireCompanyAdmin` | 5 |
| machine token | 3 |
| cron secret / webhook signature | 3 |
| helper not in the token list (portal, super-admin studio, mail, protocol gateway) or public auth endpoints | 75 |

### C.4 Confirmed gaps (VERIFIED)

1. **Global stop and read-only do not cover most mutations.** 485 of 526 mutating methods are ungated, including `users`, `api-keys`, `deploy`, `backups/restore`, `infra/redis/keys`, `infra/postgres/query`, `tenant-admin/users`, `super-admin/*`, all `voice/*` company routes and all `v1/*` routes except `v1/agents/execute`.
2. **Communication stop can be bypassed by authenticated callers.**
   - `src/app/api/whatsapp/inbox/[id]/route.ts` POST → `client.sendText(...)` (line 71), auth `requireCompanyAuth`.
   - `src/app/api/voice/calls/route.ts` POST → `startCall(...)` (line 141) → `adapter.placeCall(...)`; auth `withCompany`. `startCall` has no emergency check.
   - `src/app/api/v1/voice/calls/route.ts` POST → `startCall(...)` (line 88); auth `v1Handler` (API-key block only).
   - `src/app/api/public/contact/route.ts` POST (line 125) and `src/app/api/auth/password-reset/route.ts` POST (line 63) send through `SMTPEmailService` with no gate. `email/send` is the only gated SMTP path (`enforceHttpGovernance`, `actionClass: 'external.communicate'`).
   - `src/lib/webhooks/dispatcher.ts`, `src/lib/notifications/operator.ts` and `httpsmsSendSms` contain no emergency reference.
3. **Queue stop can be bypassed through the queue service socket.** `mini-services/queue-service/index.ts` handles `job:enqueue` with a direct `db.queueItem.create`, not `enqueue()`, so `assertDispatchAllowed` is never called. The socket requires an internal session or `QUEUE_SERVICE_TOKEN` and binds to `SOCKET_BIND_HOST || 127.0.0.1:3004`, which limits but does not remove the path.
4. **`setAllEmergencyControls` is sequential and not transactional** (loop at `emergency.ts:445`). A failure mid-sequence leaves a mixed state, for example global stop engaged but sessions not revoked.
5. **Cron pause is broader than the stop.** `runJob` and the scheduler pause *every* registered job when the state is unavailable, on global stop, or on queue stop — including `health-check`, `session-cleanup`, `notification-cleanup`, `usage-aggregation`, `temporary-agent-cleanup` and `weekly-model-discovery` — and return `{ skipped: 'emergency' }` without an alert.
6. **Session floor uses the application clock.** `sessionRevocationFloor()` parses the stored timestamp and compares it with the database `createdAt` of each session. Clock skew between the app and the database can revoke too many or too few sessions.
7. **GPU stop is classification plus database cancellation.** There is no preemption; a running handler continues until it polls `isJobCancelled()`.
8. **Cache is per process.** Each process (app, queue service, realtime service) keeps its own 5 s cache; `resetGovernanceStateCache()` affects only the calling process. Propagation is therefore bounded by 5 s per process, not instantaneous.

### C.5 Investigated and dismissed (VERIFIED)

- **`completeJob` and cancelled jobs.** `completeJob` updates with `where: { id, status: 'processing', ...claim }`, and `processQueue` checks `current?.status === 'cancelled'` before completing. A cancelled job cannot be marked completed. The only difference from `failJob` is that `failJob` returns the existing row while `completeJob` would raise; this is a robustness detail, not a correctness hole.
- **Session paths that bypass the floor.** `session-manager.ts`, `portal/auth.ts`, `internal/auth.ts`, `security/session-manager.ts`, `mini-services/shared/internal-auth.ts` and the realtime server all call `verifySessionToken`, which applies the floor. The request proxy's `verifyEdgeJwt` checks signature and claims only, so a revoked but correctly signed token passes the proxy; the route must refuse it. A search found no route that reads identity from proxy-set headers or unverified claims, and the sampled routes re-verify the session against the database. Live sockets re-verify every 30 s through `guardLiveSession`.
- **Multi-process deployment on the production model.** `ecosystem.config.js` defines one PM2 app (`alolabs-agentos`, `instances: 1`, `exec_mode: 'fork'`, port 3011). The queue and realtime services are separate processes only in the Docker Compose topology. The production topology is **NOT VERIFIED**.

---

## D. Security Findings

| ID | Severity | Finding | Evidence | Impact | Proposed fix (separate PR) |
|---|---|---|---|---|---|
| F-01 | High | Global stop / read-only enforced on 41 of 526 mutating methods | C.3 | An incident responder believes writes are frozen while most routes still accept them | Apply the HTTP gate inside the shared auth helpers (`api-auth.requireAuth/requireCompanyAuth/requireRole`, `voice.withCompany`, `legacyTenant`, `internalRoute`, `v1Handler`) or in the request proxy for `/api/**` |
| F-02 | High | Communication stop bypassed by WhatsApp inbox reply, manual dial, v1 voice calls, contact form and password-reset email | C.4.2 | Outbound messages and calls can still be sent during an incident | Add `kind: 'outbound'` gate to those routes and to `startCall`; decide policy for transactional email |
| F-03 | High | Queue-service socket enqueue bypasses the queue stop | C.4.3 | Work can be queued while queues are stopped | Route the socket handler through `enqueue()` or call `assertDispatchAllowed` before `db.queueItem.create` |
| F-04 | Medium | `main` is unprotected; PR #108 has no review | B.1, B.2 | Any push can land on `main`; no required checks | Enable branch protection with required checks and one reviewer |
| F-05 | Medium | Dependency Audit fails on `main` and on PR #108 | F.2 | Every PR inherits a red gate | Owner-run lockfile fix (WP-3) |
| F-06 | Medium | Production origin address disclosed in four tracked files, including a `gh secret set PRODUCTION_HOST --body '<address>'` example | E.4 | Attackers can target the origin directly, bypassing Cloudflare | Remove the address from docs; restrict origin access (owner action; not performed) |
| F-07 | Medium | Source archives tracked in every commit and mirrored in a public fork | E.2, E.6 | Full historical source and deploy scripts are public; removal from HEAD does not remove history | Remove from HEAD; decide on history rewrite (J1) |
| F-08 | Medium | Probable personal data in `audit/alo-labs` (consumer email addresses, organisation addresses) | E.3 | Privacy exposure | Owner review, then remove or redact the directory |
| F-09 | Low | `setAllEmergencyControls` is non-transactional | C.4.4 | Partial stop state after a failure | Wrap in `db.$transaction` or record a resumable intent |
| F-10 | Low | Session floor compares application time with database time | C.4.6 | Over- or under-revocation under clock skew | Use database time for both sides |
| F-11 | Low | Cron pause stops maintenance jobs and reports no alert | C.4.5 | Silent loss of health checks and cleanup during a stop | Allowlist maintenance jobs; emit an audit event per skip |
| F-12 | Low | GPU stop has no preemption | C.4.7 | A running GPU job continues until it polls | Document the contract; add a cooperative check to each GPU handler |
| F-13 | Low | Production paths, database user name and schema name appear in `deploy/cron/alolabs-cron` and docs (no passwords) | E.4 | Reconnaissance value | Genericise the examples |
| F-14 | Info | Lockfile drift: `typescript@7.0.2` for `scripts/typecheck` in `bun.lock` versus 5.9.3 in `package-lock.json`; 7 version-set divergences reported by `check-lockfiles.mjs` | F.2 | Toolchain inconsistency between CI paths | Reconcile lockfiles (WP-3) |
| F-15 | Info | 252 `command-center-browser-evidence` artifacts (206.7 MB) are downloadable from the public repository | E.5 | Possible disclosure of UI screenshots with seeded data | Shorten retention or stop uploading |

---

## E. Repository Exposure Incident

### E.1 Timeline (VERIFIED)

| Date (UTC) | Event |
|---|---|
| 2026-10-12T08:07:46Z | Repository created (public) |
| 2026-10-13 05:44 +06 | `87349b8` "Import sanitized ALO Labs AI source" — adds both archives and `audit/alo-labs` |
| 2026-10-31 | `docs/phase0/resource-evidence.json` added |
| 2026-11-05T05:44:18Z | Public fork `alaminiubateee969-cmd/alolabs_AI` created |
| 2026-11-09T12:40:51Z | Last push to the fork |
| 2026-11-18 21:17 | `43481a8` replaces the zip with a smaller build (6,780,552 B); the older 8,335,272 B blob stays in history |
| 2026-12-03T20:46:26Z | Last push to the repository (PR #108 head) |

### E.2 Inventory (VERIFIED)

| Item | Path / blob | Size | History | In HEAD | In fork | Content class |
|---|---|---|---|---|---|---|
| Project zip (current) | `download/alolabs-aismh-full-project.zip` / `753f520d4aba` | 6,780,552 B | 2026-11-18 → HEAD (297 commits) | yes | no (fork has the older blob) | 935 entries; contains `my-project/.env.example`, `my-project/audit/alo-labs/.env.example` and the nested tarball |
| Project zip (older) | blob `5961099a102c` | 8,335,272 B | 2026-10-13 → 2026-11-18 (146 commits) | no | yes | same structure |
| "Production" tarball | `download/alolabs-agent-hub-2000-agents-production.tar.gz` / `87a1962046ad` | 729,469 B | 2026-10-13 → HEAD (443 commits) | yes | yes | 550 entries: source, deploy scripts, `src/middleware.ts.bak`; no `.env` |
| Audit env example | `audit/alo-labs/.env.example` / `26e173b42205` | 1,760 B | 2026-10-13 → HEAD (443 commits) | yes | yes | placeholders plus origin address, a Gmail address, database user and host names |
| Audit application | `audit/alo-labs/**` (`App.tsx` 465 KB, `server.ts`, `data.ts`, `docker-compose.yml`, `DEPLOYMENT.md`, CRM HTML) | — | 2026-10-13 → HEAD | yes | yes | legacy app source and seed data; email addresses; five public IP literals in `data.ts`; origin address in `DEPLOYMENT.md` and compose |
| Origin address in docs | `DEPLOY_AUTOLIVE_VERIFICATION.md:92,105` | — | — | yes | yes | `gh secret set PRODUCTION_HOST … --body '<address>'` |
| Root env example | `.env.example` (13 blobs over time; current 29,953 B) | — | 2026-10-13 → HEAD | yes | yes | commented generation commands and placeholders; no literal secret |
| Production env example | `deploy/env.production.example` (5 blobs; current 6,758 B) | — | — | yes | yes | `replace-…` placeholders |
| Phase-0 evidence | `docs/phase0/resource-evidence.json` | 1,231,880 B | 2026-10-31 → HEAD (405 commits) | yes | yes | no personal data (the "addresses" are package specifiers) |

The initial import commit is contained by 26 refs. No tag or release exists.

### E.3 Secret-shaped content assessment (VERIFIED; names only)

- **High-confidence patterns across 2,806 tracked text files:** no AWS access key, Slack token, Stripe live key, Google API key or JWT literal. Private-key blocks appear only in generated agent-skill content and two test files. GitHub-token-shaped strings appear only in one unit test.
- **`audit/alo-labs/.env.example`:** `JWT_SECRET`, `COOKIE_SECRET`, `ENCRYPTION_KEY`, `POSTGRES_PASSWORD`, `DATABASE_URL`, `MINIO_SECRET_KEY` are placeholders. `MINIO_ACCESS_KEY` and `MINIO_SECRET_KEY` are the word-based placeholders `USE_STRONG_ACCESS_KEY` and `USE_STRONG_SECRET_KEY`. `SUPER_ADMIN_EMAIL` is a Gmail address (local part 15 characters; not printed). `SERVER_IP` is the public origin address. `POSTGRES_USER` and `POSTGRES_HOST` are literal names.
- **`.env.example` and `deploy/env.production.example`:** every credential-shaped value is a commented generation command or a `replace-…` placeholder.
- **Database URLs:** 16 distinct literal passwords across the tree. Fifteen are documentation or test fixtures (dictionary words, a test fixture and a documented example; values not printed). The only production-adjacent match, `deploy/cron/alolabs-cron:37`, is a `sed` expression that reads `DATABASE_URL` from the server's `.env` at run time — no credential is embedded.
- **Email addresses in `audit/alo-labs`:** `server.ts` holds 20 addresses (8 Gmail, 1 Yahoo, 7 `alolabs.net`, 2 `brightventures.co.uk`, 1 `aloeducation.com`, 1 `tech360.io`); `data.ts` holds 5; the CRM HTML template holds 8 (mostly fictional companies). **Owner review required**; addresses are not printed here.
- **History scan:** the Secret Scan job (gitleaks, full history, `fetch-depth: 0`) passed on `f2ea8e3`. The `.gitleaks.toml` allowlist is one synthetic test-key pattern.
- **Not verified:** commit `87349b8` was re-examined after the full fetch and contains the items above; no additional secret was found in it. Dependabot and secret-scanning alerts could not be read (HTTP 403).

### E.4 Infrastructure disclosure (VERIFIED)

The production origin address (masked: `103.239.•••.•••`, Dhaka ISP, reverse-DNS label present in the doc) appears in:

- `DEPLOY_AUTOLIVE_VERIFICATION.md:92` and `:105`
- `audit/alo-labs/.env.example` (`SERVER_IP`)
- `audit/alo-labs/DEPLOYMENT.md:12` (`alolabs.net ➔ <address>`)
- `audit/alo-labs/docker-compose.yml:44` (Traefik host rule)

`deploy/cron/alolabs-cron` and several docs disclose the production application path, a database user name and a schema name. No password is present.

### E.5 Actions artifacts (VERIFIED)

| Artifact | Count | Total bytes | Latest | Workflow | Retention |
|---|---|---|---|---|---|
| `gitleaks-results.sarif` | 556 | 256,815 | 2026-12-03T20:46:43Z | Security Scan | — |
| `command-center-browser-evidence` | 252 | 206,664,788 | 2026-12-03T20:49:09Z | CI | 14 days |
| `dependency-audit` | 2 | 434 | 2026-11-30T18:30:30Z | Security Scan (Weekly Deep Audit) | 14 days |
| `production-safety-scripts` | 1 | 21,543 | 2026-12-03T18:33:33Z | Production database-safe deployment | 1 day |
| `model-discovery-2026-11-30` / `-11-23` / `-11-16` | 3 | ≈11,210 | 2026-11-30 | Weekly Model Discovery | — |

`production-safety-scripts` contains only repository scripts (`deploy.sh`, `backup.sh`, `database-safety-scan.sh` and five library files). The `dependency-audit` artifact (217 B) could not be downloaded: the redirect target is blocked by the sandbox network policy — **NOT VERIFIED**.

### E.6 Fork (VERIFIED)

The fork's default branch contains `download/alolabs-aismh-full-project.zip` (8,335,272 B), `download/alolabs-agent-hub-2000-agents-production.tar.gz` (729,469 B), `audit/alo-labs/.env.example` and the `audit/alo-labs` tree. One fork commit touches the zip. The fork's owner is a write collaborator on the main repository.

### E.7 Containment options (OWNER DECISION; nothing executed)

1. Remove both archives and `audit/alo-labs` from HEAD in a normal commit (reversible).
2. Decide whether to rewrite history. Consequences: force-push to all refs, the fork keeps its copy, GitHub caches and clones keep the old objects, and `git filter-repo` is irreversible for other clones. A rewrite does not remove the fork's copy.
3. Decide on repository visibility.
4. Remove the origin address from docs and restrict direct origin access.
5. Reduce artifact retention.
6. Contact the fork owner or use GitHub's takedown process for personal data.

---

## F. Test and CI Evidence

### F.1 CI on `f2ea8e3` (VERIFIED)

| Check | Run / job | Result |
|---|---|---|
| CI (push) | 47199519844 | PASS |
| CI (pull request) | 47199528561 / job 144586962119, 4 m 21 s, steps 1–27 | PASS |
| Login / MFA | job 144586961628 | PASS |
| CodeQL | 47199528539 | PASS |
| Dependency Review | 47199528654 | PASS |
| Secret Scan | job 144586961644 | PASS |
| Dependency Audit | 47199528579 / job 144586961055, 1 m 13 s | **FAIL** — annotation "Process completed with exit code 1" at `.github:20` |

The first run (47198776876) failed at step 12 because a comment in `emergency-state.ts` matched the Prisma delegate check; `f2ea8e3` fixed it. The Dependency Audit step is `bun audit --audit-level=critical` (`.github/workflows/security.yml:58-59`).

Re-checked 2026-12-04T12:44:51Z: PR state, head, base, `mergeable_state`, the seven check results and the absence of reviews are unchanged. `security.yml` failed on every 2026-12-03 run (push, pull request and dispatch, for `f2ea8e3`, `48bf8d0`, `84ddcc1`, `c9a095b`, and for `main` at `99bfaf5`), while the weekly `security-scan.yml` runs from 2026-10-26 to 2026-11-30 all reported success.

### F.2 Dependency Audit root cause (VERIFIED)

| Evidence | Result |
|---|---|
| `npm audit --json` on `package-lock.json` | 0 vulnerabilities (info 0, low 0, moderate 0, high 0, critical 0) |
| Independent parse | `bun.lock` 898 resolved name@version entries; `package-lock.json` 902 |
| Only in `bun.lock` | `cross-spawn@7.0.6`, `typescript@7.0.2` |
| Only in `package-lock.json` | `@emnapi/core@1.11.1`, `@emnapi/runtime@1.11.1`, `@emnapi/wasi-threads@1.2.2`, `@napi-rs/wasm-runtime@1.1.4`, `@tybys/wasm-util@0.10.2`, `cross-spawn@7.1.2` |
| npm registry advisory bulk endpoint for all `bun.lock` resolutions | exactly one match: **CRITICAL** `cross-spawn@7.0.6` — "cross-spawn: Command injection on Windows when spawning batch files", GHSA-ghv9-86vm-4v8m, range `>=7.0.0 <7.1.0` |
| Dependent | `eslint@9.39.5` declares `cross-spawn ^7.0.6`; `package.json` `overrides` has no `cross-spawn` entry |
| History on `main` | fails 2026-12-03T18:29Z and 2026-12-01T14:06Z (latest main run 47174278483); passed 2026-12-01T03:31Z, 2026-11-30, 2026-11-29 |
| PR #108 | touches no dependency or lockfile file |

Conclusion: the failure is caused by `bun.lock` pinning `cross-spawn@7.0.6` while npm resolves the patched `7.1.2`. The advisory title states a Windows vector; production is reported as Ubuntu 22.04. I did not read the advisory body — **NOT VERIFIED**. `typescript@7.0.2` belongs to the `scripts/typecheck` workspace in `bun.lock`; no advisory matches it.

### F.3 Test counts (VERIFIED locally; CI logs NOT VERIFIED)

| Measure | Value |
|---|---|
| Full local run, first pass (exit 0) | 298 files (296 passed, 2 skipped); 3,238 passed, 18 skipped (3,256); 421.19 s |
| Full local run, second pass 2026-12-04 (exit 0) | 298 files; 3,256 tests: 3,238 passed, 18 skipped, 0 failed; 345.7 s |
| Four emergency suites alone, second pass (exit 0) | 4 files, 38 tests, 6.69 s |
| Lint (`eslint .`), second pass | exit 0; no errors or warnings |
| Typecheck and typecheck of tests, second pass | exit 0 and exit 0 |
| Build | not run locally in either pass; the CI build step passed on `f2ea8e3` (F.1) |
| New suites | 14 + 12 + 7 + 5 = 38 tests; 216 `expect()` calls; 1,519 lines |
| Updated suites | +17 `it()`/`test()` lines (autonomy-route +1, whatsapp +3, cron-jobs +5, job-queue +8); 12 further suites changed without new cases |
| Validators | routes 590 (931 handlers, 22 allowlist, 2 exceptions); Prisma delegates 258; migrations 24/21; workflows 14 (51 pinned refs, 8 secrets); lockfiles 91 declared deps (859 bun / 856 npm); compose 8/10; environment OK with `DATABASE_URL='file:./ci.db'` |

### F.4 Test quality (VERIFIED)

- Three of the four new suites run against a real SQLite database. `emergency-worker-loop` uses 13 module mocks and fake timers.
- `emergency-campaigns` mocks `next/headers` and `@/lib/whatsapp/config`. The SMS campaign route has no provider call (a comment says to replace the block in production), so the SMS tests prove the gate, not delivery.
- No test covers the bypasses in C.4: `whatsapp/inbox/[id]`, `voice/calls`, `v1/voice/calls`, the queue-service socket, `public/contact`, `auth/password-reset`.
- Route-test coverage (corrected): **133 of 590 route files are imported or path-referenced by a test** (76 distinct route imports); 457 are not. The first pass's "116 of 572" was a counting error.
- Vacuous assertions (pre-existing). In `__tests__/api/f6-webhook-delivery-tenant-isolation.test.ts` three tests assert `expect(true).toBe(true)` (lines 67, 73, 78) and the other six only match a `contract` string that the test itself defines; `f8-idempotency.test.ts:74` asserts that the string `'companyId + key unique'` matches `/unique/`; `f9-rollback-cli.test.ts` tests a copy of the `flagValue` helper on hand-built argv, not `scripts/migrate-roles.ts`. Eight further tests assert nothing but `toBeDefined()` (`__tests__/unit/lib/ai-router.test.ts:51,92,126`, `unit/lib/solutions.test.ts:82`, `unit/lib/storage.test.ts:59,64`, `unit/lib/security/csrf.test.ts:31,77`). These tests pass whatever the code does.

### F.5 Mutation evidence (VERIFIED, second pass)

**Method.** A disposable git worktree was created at detached `f2ea8e3` with `node_modules` symlinked to the main checkout. Each mutant is one textual substitution in one source file; the runner writes the mutated file, runs the selected tests, restores the file and asserts byte equality with the original. After the last mutant `git status --porcelain` in the worktree was empty (`WORKTREE-CLEAN`, runner exit 0), and the worktree was then removed. The main checkout was never mutated (B.3).

- **Run 1** — 58 mutants against the four emergency suites (38 tests): 36 killed, 20 survived, 2 not executed because the pattern occurred twice (M33, M47).
- **Run 2** — 22 mutants against 72 test files (875 tests) selected because they import one of the 35 changed source modules; baseline exit 0 in 101.84 s: 11 killed, 11 survived.

The runners and raw logs live in `/tmp`, outside the repository, and are not preserved; the table below is the record.

| ID | File | Mutation | Run 1 (38 tests) | Run 2 (875 tests) |
|---|---|---|---|---|
| M01 | governance/emergency-state.ts | unreadable state labelled as a database read | KILLED | — |
| M02 | governance/emergency-state.ts | legacy `{active}` row ignored | SURVIVED | SURVIVED |
| M03 | governance/emergency-state.ts | GPU classification always false | KILLED | — |
| M04 | governance/emergency-state.ts | state cache TTL 5 s → 10 min | SURVIVED | SURVIVED |
| M05 | governance/emergency-state.ts | unavailable cache TTL 1 s → 10 min | SURVIVED | SURVIVED |
| M06 | governance/emergency-state.ts | revocation-floor key never read | SURVIVED | not re-run (equivalent, see below) |
| M07 | governance/http.ts | every method treated as a safe read | KILLED | — |
| M08 | governance/http.ts | HTTP gate fails open on unreadable state | KILLED | — |
| M09 | governance/http.ts | HTTP gate ignores global stop | KILLED | — |
| M10 | governance/http.ts | HTTP gate ignores read-only | KILLED | — |
| M11 | governance/http.ts | HTTP gate ignores communication stop | KILLED | — |
| M12 | governance/engine.ts | engine ignores paid disablement | SURVIVED | KILLED (`unit/governance-policy-engine`) |
| M13 | governance/engine.ts | engine ignores communication stop | SURVIVED | KILLED (`unit/governance-policy-engine`) |
| M14 | governance/engine.ts | engine ignores queue stop | SURVIVED | KILLED (`unit/governance-policy-engine`) |
| M15 | governance/engine.ts | engine ignores API-key block | KILLED | — |
| M16 | governance/engine.ts | engine ignores GPU stop | KILLED | — |
| M17 | governance/engine.ts | engine ignores read-only | KILLED | — |
| M18 | governance/engine.ts | engine fails open on unreadable state | KILLED | — |
| M19 | job-queue.ts | enqueue ignores queue stop | KILLED | — |
| M20 | job-queue.ts | enqueue ignores GPU stop | KILLED | — |
| M21 | job-queue.ts | dequeue ignores queue stop | SURVIVED | KILLED (`src/__tests__/lib/job-queue`) |
| M22 | job-queue.ts | lease reclaim ignores queue stop | SURVIVED | KILLED (`src/__tests__/lib/job-queue`) |
| M23 | job-queue.ts | `processQueue` ignores queue stop | SURVIVED | SURVIVED |
| M24 | job-queue.ts | dead-letter retry ignores queue stop | KILLED | — |
| M25 | job-queue.ts | `processQueue` GPU filter removed | SURVIVED | SURVIVED |
| M26 | ai-router/router.ts | paid ceiling always open | KILLED | — |
| M27 | ai-router/router.ts | router ignores global stop | KILLED | — |
| M28 | ai-router/router.ts | router never raises the stop error | KILLED | — |
| M29 | ai-router/router.ts | unknown state treated as all clear | SURVIVED | SURVIVED |
| M30 | auth.ts | JWT sessions ignore the revocation floor | KILLED | — |
| M31 | auth.ts | legacy sessions ignore the revocation floor | KILLED | — |
| M32 | governance/emergency.ts | any role may change controls | KILLED | — |
| M33a | governance/emergency.ts | lift without a reason (`setEmergencyControl`) | not executed (pattern ×2) | KILLED (`security/emergency-controls`) |
| M33b | governance/emergency.ts | lift without a reason (`setAllEmergencyControls`) | not executed (pattern ×2) | SURVIVED |
| M34 | governance/emergency.ts | session revocation effect skipped | KILLED | — |
| M35 | governance/emergency.ts | queue cancellation effect skipped | KILLED | — |
| M36 | governance/emergency.ts | GPU cancellation effect skipped | KILLED | — |
| M37 | governance/emergency.ts | intent audit action name changed | KILLED | — |
| M38 | v1-auth.ts | API-key block ignored | KILLED | — |
| M39 | v1-auth.ts | API keys accepted when state unreadable | KILLED | — |
| M40 | api-gateway.ts | gateway ignores API-key block | SURVIVED | SURVIVED |
| M41 | platform/principal.ts | principal ignores API-key block | SURVIVED | SURVIVED |
| M42 | api/secure-route.ts | `secureRoute` gate always allows | KILLED | — |
| M43 | api/bearer-session.ts | bearer-session gate always allows | KILLED | — |
| M44 | cron-jobs.ts | cron ignores global stop | SURVIVED | KILLED (`src/__tests__/lib/cron-jobs`) |
| M45 | cron-jobs.ts | cron ignores queue stop | SURVIVED | KILLED (`src/__tests__/lib/cron-jobs`) |
| M46 | cron-jobs.ts | cron runs when state unreadable | SURVIVED | KILLED (`src/__tests__/lib/cron-jobs`) |
| M47 | instrumentation.node.ts | AgentOS poll-loop gate removed | not executed (pattern ×2) | KILLED (`security/emergency-worker-loop`) |
| M48 | instrumentation.node.ts | voice poll-loop gate removed | KILLED | — |
| M49 | self-healing/index.ts | self-healing ignores unreadable state | SURVIVED | SURVIVED |
| M50 | self-healing/index.ts | self-healing ignores global stop | SURVIVED | SURVIVED |
| M51 | self-healing/index.ts | self-healing ignores read-only | KILLED | — |
| M52 | voice/dialer.ts | per-contact gate always allows | KILLED | — |
| M53 | voice/queue-worker.ts | worker gate always allows | KILLED | — |
| M54 | api/whatsapp/campaigns | per-recipient gate always allows | KILLED | — |
| M55 | api/whatsapp/campaigns | campaign start gate always allows | KILLED | — |
| M56 | api/sms/campaigns | per-recipient gate always allows | KILLED | — |
| M57 | api/sms/campaigns | campaign start gate always allows | KILLED | — |
| M58 | api/whatsapp/send | send gate always allows | SURVIVED | KILLED (`api/whatsapp`) |

**Result.** 59 distinct mutations were executed: **47 killed, 11 survived, 1 equivalent**. The 11 survivors are not defects — in every case the unmutated code contains the check — but no test would fail if that check were removed or weakened:

| ID | Unpinned behaviour | Check at | Why it matters |
|---|---|---|---|
| M02 | a legacy `{active: true}` row is honoured | `emergency-state.ts:116` | dropping the `active` term makes a legacy writer's stop read as "off" |
| M04 | state cache TTL is 5 s | `emergency-state.ts:30` | the propagation bound in C.4.8 is a promise no test checks |
| M05 | unavailable cache TTL is 1 s | `emergency-state.ts:31` | same |
| M23 | `processQueue` returns `[]` while queues are stopped | `job-queue.ts:504` | the function that actually dispatches work has no stop test; enqueue, dequeue, reclaim and dead-letter retry do |
| M25 | `processQueue` filters GPU-class jobs | `job-queue.ts:536` | a GPU stop would not reach already-queued work |
| M29 | router keeps the last posture when the state read returns nothing | `router.ts:268` | "fail closed by default" is unpinned |
| M33b | "stop all" refuses a lift without a reason | `emergency.ts:435` | only the single-control path is tested |
| M40 | API-key block in the gateway | `api-gateway.ts:83` | only `v1-auth` is tested |
| M41 | API-key block in principal resolution | `platform/principal.ts:414` | same |
| M49 | self-healing pauses when the state is unreadable | `self-healing/index.ts:223` | only the read-only term is tested |
| M50 | self-healing pauses on global stop | `self-healing/index.ts:224` | same |

M06 is equivalent under the tests: the writer (`emergency.ts:255,262`) and the reader (`emergency-state.ts:199`) share one exported constant, so renaming it changes nothing observable in a fresh database. It would matter only if the key were ever renamed, because an existing floor row would then be ignored.

**RECOMMENDATION:** add one regression test per survivor as part of WP-1.

---

## G. Production Verification

### G.1 Access attempts (VERIFIED)

| Attempt | Result |
|---|---|
| SSH to the production host | Connection reset by Cloudflare (earlier session). Not retried. |
| One HTTPS `HEAD https://alolabs.net/` | `SSL_ERROR_SYSCALL` — blocked by the sandbox network policy. Not retried. |
| Infrastructure connectors (AWS, SSH, Cloudflare, DigitalOcean) | Not available in this session (connector lookup returned "unsupported" on 2026-12-04). No authorised path to production exists; only the owner-run commands in G.3 can be prepared. |

### G.2 Status

**NOT VERIFIED.** No production state, service, database, Redis, Nginx, PM2 or log was observed. The production details in the brief (Ubuntu 22.04.5, PM2 `alolabs-agentos`, port 3011, MySQL, Redis, Nginx, Ollama, faster-whisper, LiveKit) are historical reference only.

### G.3 Owner-run read-only commands (RECOMMENDATION; none executed)

Run as the deploy user. Record the output verbatim. Do not print secret values.

| # | Purpose | Command | What to record |
|---|---|---|---|
| 1 | Deployed revision | `git -C <APP_DIR> rev-parse HEAD && git -C <APP_DIR> log -1 --format='%H %cd %s'` | commit hash and date |
| 2 | Working-tree state | `git -C <APP_DIR> status --porcelain=v1 -uall` | list of modified and untracked paths |
| 3 | Preservation of untracked paths | `ls -la deploy/nginx-central-platform.conf scripts/sync-from-github.sh services src/lib/central-platform && sha256sum deploy/nginx-central-platform.conf scripts/sync-from-github.sh` | existence and checksums |
| 4 | Process | `pm2 status && pm2 describe alolabs-agentos` | script path, instances, exec mode, uptime, restarts |
| 5 | Listeners | `ss -ltnp` | ports 3011, 80, 443 and any 3004/3005 |
| 6 | Nginx syntax (only if authorised) | `sudo nginx -t` | result; **never reload or restart** |
| 7 | Emergency rows | `mysql --defaults-extra-file=<OWNER_FILE> -N -e "SELECT key, LEFT(value,5) FROM Settings WHERE key LIKE 'emergency%'"` | key names and a truncated value; no PII |
| 8 | Emergency audit trail | `mysql … -e "SELECT createdAt, action, resource FROM AuditEvent WHERE resource='emergency-control' ORDER BY createdAt DESC LIMIT 20"` | timestamps and actions |
| 9 | Redis (read-only) | `redis-cli --no-auth-warning INFO server \| head -20` and `redis-cli --scan --pattern '*emergency*' \| head` | server info and key names; **no flush, no delete** |
| 10 | Logs | `pm2 logs alolabs-agentos --lines 300 --nostream \| grep -iE 'emergency\|governance\|QUEUE_STOPPED' \| head -50` | matching lines |
| 11 | Schedulers | `crontab -l 2>/dev/null; systemctl list-timers --all --no-pager \| head -20` | timer list |
| 12 | Resources | `uptime; free -m; df -h /` | load, memory, disk |

Prohibited in every case: `git pull`, `git reset --hard`, `git clean`, service restart or reload, database writes or dumps, Redis writes, file deletion.

---

## H. Staging Emergency Acceptance Plan

### H.1 Isolation requirements (mandatory)

- A separate staging host with its own MySQL, Redis and Ollama. No production credentials, no production data, no production hostnames.
- `SKIP_PAID_SERVICES=true` unchanged. Outbound providers replaced by mocks: SMTP sink, WhatsApp and SMS mock servers, voice adapter stub that records calls and places none.
- Egress log enabled so that any real outbound attempt is detectable.
- The PR head `f2ea8e3` built and deployed to staging only.

### H.2 Scenarios (24)

| ID | Control(s) | Action | Expected result | Evidence |
|---|---|---|---|---|
| S01 | none | Baseline: gated POST, queue enqueue, local AI route, mock campaign send | all succeed; no real outbound | responses, queue rows, mock counters |
| S02 | `global_stop` | Owner engages; call a `secureRoute` POST and a GET | POST 503 `emergency_stop` + `retry-after`; GET 200; audit event | HTTP responses, audit row |
| S03 | `global_stop` | Legacy bearer route POST, queue route POST, outbound route POST | all 503 | responses |
| S04 | `global_stop` | Observe AgentOS and voice poll loops, cron, self-healing for 15 s | no dequeue; cron `{skipped:'emergency'}`; no recovery | logs, queue rows |
| S05 | `global_stop` | Local and paid AI requests | `AIEmergencyStopError` 503, non-retryable; paid ceiling closed | responses |
| S06 | `read_only` | Gated mutations and reads; queue mutations | mutations 503; reads 200 | responses |
| S07 | `stop_queues` | API enqueue, dead-letter retry, dequeue, process, reclaim | 503 `QUEUE_STOPPED` / null / `[]` / no-op; queued and processing items cancelled with reason | responses, queue rows |
| S08 | `stop_queues` | Queue-service socket `job:enqueue` | **expected gap (F-03):** item is created; record it | socket log, queue rows |
| S09 | `stop_gpu` | Enqueue GPU-class and ordinary jobs; inspect running jobs | GPU enqueue refused; GPU jobs cancelled; ordinary jobs unaffected | queue rows |
| S10 | `block_apikeys` | v1 API key request, tenant-gateway validate/execute, session request | API key 503 `EMERGENCY_API_KEY_BLOCKED`; session succeeds; violation event (high, risk 90) | responses, audit row |
| S11 | `revoke_sessions` | Use an existing session, a pre-floor token and a legacy session; open a live socket | all refused; socket disconnected within 30 s; new login works | responses, socket log |
| S12 | `stop_communication` | Start WhatsApp and SMS campaigns; run the dialer; run the voice worker; call `email/send` | campaign start 503; running campaign halts at the next recipient; no call placed; `email/send` 503 | mock counters, responses |
| S13 | `stop_communication` | `whatsapp/inbox/[id]` POST, `voice/calls` POST, `v1/voice/calls` POST, `public/contact`, `auth/password-reset` | **expected gap (F-02):** messages, calls and emails are still produced; record each | mock counters |
| S14 | `disable_paid` | Request a paid model and a local model | paid provider absent; local model answers; no egress to paid hosts | router state, egress log |
| S15 | fail-closed | Make `Settings` unreadable for the app user | mutations, dispatch, API keys and paid routing denied; reads served; `retry-after: 60` | responses |
| S16 | propagation | Engage and lift a control; measure time to effect in each process | ≤ 5 s in app, queue service and realtime service | timestamps |
| S17 | multi-process | With app, queue service and realtime service running, engage `global_stop` | each process enforces within its TTL; socket gap recorded | logs per process |
| S18 | authority | Admin, company admin and API key attempt to engage or lift | refused; no rows written; refusal audited | responses, audit rows |
| S19 | lift | Lift without a reason, with a short reason, then with a valid reason | 400, 400, then cleared with audit reason; controls resume within TTL | responses, audit rows |
| S20 | `stop all` | Engage all controls in one call; then repeat with a simulated mid-sequence database failure | all eight audited in order; partial state recorded for the failure case | audit rows, settings rows |
| S21 | audit | Review every activation, lift, effect and blocked request | `AuditEvent` with actor, resource `emergency-control`, details; `emergency.effects` present | audit export |
| S22 | UI | Open the emergency panel as owner and as admin | live state; confirmation required; controls disabled for admin; no secret shown | screenshots |
| S23 | restart | Restart the staging app with controls engaged | state persists; gates still enforced after restart | responses, logs |
| S24 | regression | Full test, lint, typecheck and build on `f2ea8e3`; confirm mock counters | all green; zero real outbound; `SKIP_PAID_SERVICES=true` | test log, counters |

### H.3 Exit criteria

S01–S07, S09–S12, S14–S16, S18–S24 pass. S08 and S13 are recorded as known gaps and must be either fixed or accepted in writing by the owner before release.

---

## I. Release Gate

| # | Gate | Status | Basis | Condition to clear |
|---|---|---|---|---|
| G1 | PR #108 CI (typecheck, tests, lint, build, CodeQL, secret scan, dependency review) | **PASS** | F.1 | — |
| G2 | Dependency Audit | **FAIL** (pre-existing on `main`) | F.2 | WP-3 |
| G3 | Emergency service correctness (authority, reason, audit, fail-closed loader) | **PASS** | C.1, C.2, F.3 | — |
| G4 | Emergency enforcement coverage (HTTP, outbound, queue, workers) | **FAIL** | C.3, C.4 | WP-1 |
| G5 | Session revocation | **PASS** with note | C.2, C.5 | Document that "stop all" revokes the owner's session |
| G6 | Test evidence | **PASS** with note — 11 surviving mutants are coverage gaps | F.3–F.5 | One regression test per surviving mutant (WP-1) |
| G7 | Repository exposure containment | **OWNER DECISION REQUIRED** | E | WP-2 |
| G8 | Branch protection and review | **FAIL** | B.1 | Enable protection |
| G9 | Production verification | **NOT VERIFIED** | G | Owner-run commands |
| G10 | Staging acceptance | **NOT VERIFIED** | H | WP-5 |
| G11 | Pre-existing backlog | **OPEN** | K.2 | WP-4 |

**Overall release gate for production: BLOCKED.**

### Recommendation (exactly one): **C**

- **A** — Merge PR #108 and deploy now.
- **B** — Merge to `main` now; deploy after follow-ups and staging acceptance.
- **C** — Hold the merge. Close the blockers in PR #108 or a stacked PR, fix the Dependency Audit on `main`, run the staging acceptance plan, then merge and deploy. **← recommended**
- **D** — Close PR #108 and redesign enforcement as a platform-wide layer.

Why C: `main` is unprotected, so merging buys no review guarantee. The PR's central claim — an emergency stop — is incomplete in ways that are small to fix now (F-01 to F-03) and awkward to retrofit later. A red Dependency Audit on `main` is inherited by every subsequent PR until it is fixed. Staging acceptance has not been run, so no production release decision can be evidence-based.

---

## J. Owner Decision Required

| # | Decision | Options | My view |
|---|---|---|---|
| J1 | History rewrite for the archives and `audit/alo-labs` | keep history / rewrite | Decide after J2; a rewrite does not remove the fork's copy |
| J2 | Repository visibility | public / private | Private removes future exposure; the fork stays public either way |
| J3 | Origin address | remove from docs and restrict origin access / leave | Remove from docs; restricting origin access is an owner action outside this review |
| J4 | Personal data in `audit/alo-labs` | remove / redact / keep | Review, then remove or redact |
| J5 | Branch protection on `main` | enable with required checks and one reviewer / leave | Enable |
| J6 | Dependency fix on `main` | add a `cross-spawn` override and refresh both lockfiles / other | Override plus lockfile refresh; I did not change any manifest or lockfile |
| J7 | Outbound bypasses (F-02) | fix in code / accept with compensating controls | Fix; they are the purpose of the control |
| J8 | "Stop all" revokes the owner's session | keep / exempt the acting owner | Keep, but document it in the runbook |
| J9 | Artifact retention | shorten / stop uploading / keep | Shorten for browser evidence |
| J10 | Production verification window | authorise the read-only commands in G.3 / defer | Authorise; they are read-only |

---

## K. Recommended Next Steps

### K.1 Immediate (RECOMMENDATION)

1. Do not merge or deploy PR #108 yet.
2. Open a stacked PR for F-01 to F-03 (WP-1).
3. Open a PR on `main` for the Dependency Audit (WP-3).
4. Authorise the read-only production commands (G.3) and provision staging (H.1).
5. Decide J1–J4.

### K.2 Backlog status

**High**

- Emergency gate coverage: F-01, F-02, F-03.
- Dependency Audit red on `main`: F-05.
- `main` unprotected: F-04.
- Public exposure: F-06, F-07, F-08.
- Pre-existing: `webhooks/deliveries` ownership; tenant-isolation gaps; `infra/postgres/query` route.

**Medium** (figures measured on the PR head tree)

- `src/proxy.ts:534` answers 403 to nine named crawlers on page routes only, while `public/robots.txt` allows `/` for every agent — two policies that contradict each other.
- Rate limits exist only in Nginx (`agentos.conf`: API 60 r/m, auth 5 r/m; `alolabs.conf`: API 60 r/m, panel 30 r/m, auth 5 r/m; `deploy/nginx.conf`: general 10 r/s, AI chat 5 r/s) and in an in-process `Map` limiter in `src/proxy.ts` (login 10, public 100, AI chat 60, agent run 30 per minute). Nothing is shared across processes or enforced at the edge.
- A CSP exists, but `next.config.ts:58` allows `script-src 'self' 'unsafe-inline'` and `style-src 'self' 'unsafe-inline'`.
- `TRUST_PROXY` handling: the proxy header is trusted only for the literal values `'true'` and `'1'`; `TRUSTED_PROXY_HOPS` defaults to 1.
- Hardcoded gateway limit of 120 requests per minute; portal `clientRoute` allows 120 reads and 30 writes per minute.
- `infra/postgres/query`: `super_admin` only, a `SELECT`/`WITH` prefix check and an 11-keyword denylist, but no read-only transaction, statement timeout or row cap; a `SELECT` that calls a server function is not blocked by the filter.
- 104 of 175 `await fetch(` call sites in `src/`, `scripts/` and `mini-services/` pass no `AbortSignal` (concentrated in 28 files).
- `password-reset` uses `SMTP_*!` non-null assertions.
- `security-scan.yml:55` pipes `bun audit` into `tee` without `pipefail`, so a failing audit can report success; the weekly run 46484836172 is recorded as successful.
- `backup-monitor.yml`, `weekly-model-discovery.yml` and `docker.yml` have no `concurrency:` group.
- Duplicate audit schedules.
- Lockfile drift: F-14.
- Artifact retention: F-15.
- Documentation drift: `ALO_LABS_COMPLETE_FILE_INVENTORY.md` (captured 2026-10-09) lists 1,141 paths of which 28 no longer exist, for example `__tests__/e2e/login-flow.test.ts`, `mini-services/{queue,realtime}-service/bun.lock`, `src/app/api/v1/agents/[id]/{route.ts,run/route.ts}`, `src/middleware.ts.bak` and 17 `src/components/**` files.

**Low**

- 389 `JSON.parse` call sites in `src/`, `scripts/` and `mini-services/`, and 13 empty `catch {}` blocks (scheduler ×6, orchestrator 431/522, self-healing 148/190, `layout.tsx:69`, `billing-panel.tsx:574`, `marketplace-panel.tsx:536`).
- Multi-megabyte generated blobs in git.
- 457 of 590 route files are not referenced by any test; vacuous assertions in f6, f8, f9 and eight `toBeDefined()`-only tests (F.4).
- 11 gate behaviours are not pinned by any test (F.5).
- Production paths and database names in docs: F-13.
- Figures in documents and UI that are not measured: `strategic-command.tsx:641-647` shows hardcoded targets (5-10x, 10x, 99.9 %, ≥70, <2 s, 9/9) in an executive KPI panel; `queue-panel.tsx:146-168` draws a random progress bar capped at 95 %; `super-admin-ecosystem-hub.tsx:411` reports "deduplication simulated" after a real preview request.

### K.3 Work packages (RECOMMENDATION)

| WP | Title | Priority | Scope | Files / systems | Dependencies | Plan | Tests | Rollback | Approvals | Separate PR |
|---|---|---|---|---|---|---|---|---|---|---|
| WP-1 | PR #108 blockers | P0 | F-01, F-02, F-03, F-09, F-10, F-11 | `src/lib/api-auth.ts`, `src/lib/voice/api-helpers.ts`, `src/lib/api/legacy-session.ts`, `src/lib/v1.ts`, `src/lib/internal/auth.ts`, `src/app/api/whatsapp/inbox/[id]/route.ts`, `voice/calls/route.ts`, `v1/voice/calls/route.ts`, `public/contact/route.ts`, `auth/password-reset/route.ts`, `mini-services/queue-service/index.ts`, `src/lib/governance/emergency.ts`, `src/lib/cron-jobs.ts` | none | add the HTTP gate to the shared auth helpers and to `startCall`; route socket enqueue through the queue gate; wrap "stop all" in a transaction; use database time for the floor; allowlist maintenance cron jobs | new suites for each bypass; one regression test per surviving mutant (F.5); re-run the four emergency suites; full vitest, lint, typecheck | revert the PR commits; no data migration | owner | yes — stacked on #108 or after it |
| WP-2 | Exposure incident | P0 | E.2–E.6 | `download/**`, `audit/alo-labs/**`, `DEPLOY_AUTOLIVE_VERIFICATION.md`, artifact retention settings | J1–J4 | remove archives and audit app from HEAD; redact the origin address; owner review of personal data; decide on history rewrite and visibility; contact the fork owner | gitleaks full-history scan; `git log --all --diff-filter=A -- download/` returns nothing after the rewrite | revert the removal commit; a history rewrite cannot be rolled back for existing clones | owner | yes |
| WP-3 | Dependency Audit on `main` | P1 | F-05, F-14 | `package.json` (`overrides`), `bun.lock`, `package-lock.json` | J6 | add `cross-spawn` `^7.1.2` to overrides; refresh both lockfiles; reconcile the `scripts/typecheck` TypeScript version | `bun audit --audit-level=critical`; `npm audit`; `check-lockfiles.mjs`; CI Security Scan | revert the manifest and lockfile commit | owner | yes — on `main` |
| WP-4 | Backlog | P1–P2 | K.2 | per item | WP-1 for the high items | triage by severity; one PR per item | per item | revert per PR | owner | yes, per item |
| WP-5 | Production readiness | P1 | G, H, I | staging host; branch protection; release runbook | WP-1, WP-3 | provision staging; run S01–S24; run the read-only production commands; enable branch protection; write the emergency runbook | the 24 scenarios; exit criteria H.3 | staging only; production commands are read-only | owner | n/a (process) |

---

## L. Final Verdict

PR #108 delivers a sound emergency control service with a correct fail-closed loader, an owner-only authority model, a complete audit trail and 38 new tests, and its CI is green except for a Dependency Audit failure that predates the PR and is now traced to `cross-spawn@7.0.6` in `bun.lock`. It is **not** a complete emergency stop: 485 of 526 mutating HTTP methods are ungated, outbound WhatsApp, voice and email paths remain open during a communication stop, and the queue-service socket can enqueue work while queues are stopped.

The public repository exposes two source archives in every commit, a public fork that mirrors them, the production origin address in four files, and probable personal data in a legacy audit application. No live credential was found. Production and staging remain unverified.

A second verification pass on 2026-12-04 re-confirmed the baseline, ran the full suite (3,238 passed, 18 skipped, 0 failed), lint and both typechecks clean, and mutation-tested the gates (47 of 59 mutations killed; 11 survive as test-coverage gaps, 1 is equivalent). It corrected four counting errors in the first pass and found no new blocker. The verdict is unchanged.

**Release gate: BLOCKED. Recommendation: C — hold the merge, close the blockers, fix the audit on `main`, run the staging acceptance plan, then merge and deploy.**

---

## M. Second Verification Pass (2026-12-04)

### M.1 Scope and results

| Check | Result |
|---|---|
| PR #108 state, head, base, mergeability, review count | OPEN; `f2ea8e3` / `99bfaf5`; `mergeable: true`; `mergeable_state: unstable`; 0 reviews — unchanged |
| CI on `f2ea8e3` | Security Scan fails; all other checks pass — unchanged (F.1) |
| History and refs | 443 commits, 26 refs, 0 tags — unchanged |
| Working tree against the PR head | 2,889 paths, 0 missing, 0 differing, before and after all local runs (B.3) |
| Manifests, lockfiles, schema | no difference from the PR head |
| Dependency restore | `npm ci --ignore-scripts --no-audit --no-fund`; `better-sqlite3` and `bcrypt` rebuilt from source; engine-less Prisma client generated with `scripts/dev-generate-client.sh` |
| Full vitest suite | exit 0 — 298 files, 3,256 tests, 3,238 passed, 18 skipped, 0 failed, 345.7 s (F.3) |
| Lint, typecheck, typecheck of tests | exit 0, 0, 0 (F.3) |
| Mutation runs 1 and 2 | `WORKTREE-CLEAN`, runner exit 0; worktree removed (F.5) |
| Infrastructure connectors | AWS, SSH, Cloudflare, DigitalOcean: not available (G.1) |

### M.2 Corrections to the first pass

| Location | First pass | Corrected |
|---|---|---|
| B.2 | 57 files (53 modified, 4 added) | 57 files (51 modified, 6 added); all three sources agree |
| B.3 | 25 untracked paths | 26 untracked paths, listed by category |
| F.4, K.2 | 116 of 572 routes imported by tests | 133 of 590 route files imported or path-referenced; 457 not |
| K.2 | 30 `await fetch(` sites without `AbortSignal`; 12 empty catches; 364 `JSON.parse`; "no CSP" | 104 of 175; 13; 389; a CSP exists with `unsafe-inline` |
| F.5 | 37-mutant run from PR-1 implementation, artifacts not preserved | replaced by the two runs recorded in F.5 |

### M.3 Evidence that is not preserved

The mutation runners (`/tmp/mut_runner2.py`, `/tmp/mut_runner3.py`), their logs and the JSON results were written outside the repository and will not survive the sandbox. The vitest JSON report and the lint/typecheck log are likewise in `/tmp`. The tables in F.3 and F.5 are the durable record. **RECOMMENDATION:** attach the runner scripts and logs to the PR or to an internal evidence store if the mutation result is to be audited later.

### M.4 Still not verified

Production state (G); staging acceptance (H); the exact `bun audit` output and the advisory body (F.2); Dependabot, secret-scanning and code-scanning alerts (HTTP 403); the contents of the `dependency-audit` artifacts (download blocked); a local production build (CI's build step passed); the fork's current contents beyond its default branch.

### M.5 What this pass did not do

No push, merge, deploy, branch or PR was created; no production or staging system was touched; no manifest, lockfile or schema was changed; no history was rewritten; no secret was read or printed; no emergency control was activated.
