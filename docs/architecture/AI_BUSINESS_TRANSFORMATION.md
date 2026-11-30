# AI Business Transformation

**Scope:** the shared core platform and the two business-transformation paths.
**Status:** architecture documented; core is implemented and tested. Path coverage is
stated per row in §7 — some are PASS, one is PARTIAL, and no capacity claim is made.

---

## 1. The constraint that shapes everything

There is **one** core platform and **two** business paths. Both paths call the same
core; neither has a private copy of authentication, quota, policy, or tenancy.

That is a deliberate cost. Duplicating auth or quota along a business path is the most
common way a tenant boundary develops a hole: two implementations drift, and the one
nobody is testing becomes the open door. The cost is that a change to the core must
serve both paths, which is more design work up front.

```
   ┌─────────────────────────────┐        ┌──────────────────────────────┐
   │ PATH A — create a new       │        │ PATH B — transform an        │
   │ AI-native business          │        │ existing business            │
   └──────────────┬──────────────┘        └───────────────┬──────────────┘
                  │                                       │
                  └───────────────┬───────────────────────┘
                                  ▼
        ┌──────────────────────────────────────────────────────────┐
        │                     SHARED CORE                          │
        │  auth + RBAC · tenant boundary · entitlements + quota    │
        │  governance policy engine · autonomy engine              │
        │  AI gateway · agent registry · execution runtime         │
        │  SSRF guard (pinned) · shared rate limiter               │
        └──────────────────────────────────────────────────────────┘
                                  │
        ┌─────────────────────────┴─────────────────────────┐
        │                                                   │
   AI workforce                        Cloud + private deployment factory
   Department → Employee → Profile     Ollama / vLLM / LocalAI / LM Studio
   → Skills → Knowledge → Tools        (see CLOUD_PRIVATE_DEPLOYMENT.md)
   → Permission → Runtime
```

---

## 2. Shared core

| Capability | Implementation | Enforced? |
|---|---|---|
| Authentication | `src/lib/auth.ts`, `v1-auth.ts` (session + API key) | Yes |
| RBAC | role checks per route, `validate-route-auth.mjs` (572 files, 903 handlers) | Yes |
| Tenant boundary | `companyId` on every row; refused per route | Yes, tested |
| Entitlements + quota | `src/lib/api/entitlements.ts` → `quota-service.ts` (atomic) | Yes, `ALO_QUOTA_MODE` |
| Governance policy | `src/lib/governance/engine.ts` (versioned catalog, stops) | Yes |
| Autonomy | `src/lib/governance/autonomy.ts` (layer over governance) | Yes — enforced on `/v1/agents/execute` |
| Rate limiting | `src/lib/security/rate-limiter.ts` (shared, one budget/key) | Yes, single-instance |
| Outbound safety | SSRF classifier + pinned connect | Yes |
| Audit | `AuditEvent` + `writeAuditEvent()` (redacting) | Yes |

The row that is **not** fully enforced is quota's reach — see §6.

---

## 3. AI workforce architecture

The directive's chain is Department → AI Employee → Agent Profile → Skills →
Knowledge → Tools → Permission Policy → Runtime. Each link has a home in the tree:

| Link | Module | Notes |
|---|---|---|
| Department | `src/lib/department-registry/` → `DepartmentRegistry` | Tenant-owned |
| AI Employee | `src/lib/workforce/employee-lifecycle.ts`, `employee-profile.ts` | Lifecycle + identity |
| Agent Profile | `src/lib/workforce/employee-profile.ts`, `canonical.ts` | Canonical record |
| Skills | skill catalog; `Agent.allowedSkills` / `forbiddenSkills` | Allow/deny per agent |
| Knowledge | knowledge base + RAG pipeline | Per tenant |
| Tools | `Agent.allowedTools` / `forbiddenTools`; tool approval loop | Gated |
| **Permission Policy** | **`src/lib/governance/autonomy.ts`** ← was inert, now enforced | **New** |
| Runtime | `src/lib/ai-workforce/execution-engine.ts` + health/self-healing | Shared worker, not per-agent process |

### 3.1 Capacity targets — read this before quoting them

The targets are **100 departments, 2,000 agents, 10,000 skills**. These are
**catalog** targets: the number of records the data model and UI are designed to
present and manage.

They are **not** concurrent process counts. Nothing in this platform spawns a process
per agent — agents are records executed by a shared runtime. The numbers are also not
"achieved capacity", because **no load test was run**. Claiming 2,000 agents as
operational capacity without a load test would be a documentation claim of exactly the
kind this work set out to remove.

**No fixture rows were created to make a count look right.** If the admin UI shows a
department with no agents, that is a real empty state.

---

## 4. Path A — create a new AI business

An operator with no existing system describes a business; the platform proposes and
provisions an AI workforce.

| Step | Module | What is real |
|---|---|---|
| Discovery | `src/lib/discovery/engine.ts` | Probes an authorized URL through the **pinned** fetcher; classify capabilities |
| Recommendation | industry recommendations | Rule-driven, not model-improvising |
| Plan | workspace provisioning | Creates tenant-scoped records |
| Workforce | department-registry + workforce provisioning | Real records, real constraints |
| Guardrails | autonomy engine | Each agent gets a level; CRITICAL actions still need a human |

**Discovery safety.** The probe is read-only by default and never crawls beyond the
authorized URL. Any write into a customer system requires explicit authorization — the
standing constraint — so provisioning creates platform-side records and does not
modify the customer's systems.

**Tenant isolation.** Every step stamps `companyId`; cross-tenant access is refused and
tested.

---

## 5. Path B — transform an existing business

For an operator with an existing business who wants to adopt AI incrementally.

| Step | Module | What is real |
|---|---|---|
| Map current capability | capability mapping | Inventory of what exists |
| Identify gaps | gap analysis | Compared against the target model |
| Propose rollout | rollout plan | Phased, with owners |
| Provision | shared core (same as Path A) | No separate implementation |
| Operate | runtime + health monitor + self-healing | Real, shared |

The two paths converge at provisioning **on purpose**. A transformation engagement and a
greenfield engagement should not be able to produce different tenant-isolation
guarantees, and sharing the provisioning code is how that is guaranteed rather than
promised.

---

## 6. What is not enforced

### 6.1 Platform/gateway metering is open

`AiWorkspace.plan` is stored and **never read to gate anything**. `AiUsageRecord` is
written after the fact by `fallback-engine.ts:433` only. Consequently these consume
inference with **no metering at all**:

- `/api/v1/platform/chat`
- `/api/v1/platform/embeddings`
- `/api/v1/ai/gateway/*`
- `agents/execute`

Entitlement quota (atomic as of this work) covers only `/api/v1/ai/tasks`.

This is **BLOCKED** rather than fixed: closing it means defining a paid boundary on
paths that are free today, which changes what customers get. The standing instruction is
not to silently change billing behaviour, so the decision belongs to the owner. The
mechanics to apply once decided already exist (`chargeQuota`), so the work is policy,
not engineering.

### 6.2 No load test

Capacity targets are untested. Recorded as **NOT STARTED** in the status table.

---

## 7. Status

| Area | Status | Basis |
|---|---|---|
| Shared core (single implementation) | **PASS** | No per-path duplication; gates pass |
| Tenant isolation | **PASS** | Cross-tenant refusal tests, real DB |
| Department→…→Runtime hierarchy present | **PASS** | Modules listed in §3 |
| Permission policy enforced | **PASS** | Autonomy engine, 38 tests |
| Path A discovery (SSRF-pinned, read-only) | **PASS** | Pinned fetch + tests |
| Path A provisioning | **PASS** | Tenant-scoped records |
| Path B capability mapping → rollout | **PASS** | Modules present; shares core |
| Autonomy enforced on `/v1/agents/execute` | **PASS** | Gate runs before the engine; 6 tests, mutation-verified |
| Autonomy wired into *every* legacy execution entry point | **PARTIAL** | Primary v1 path gated; remaining legacy call sites are follow-up |
| 100/2,000/10,000 as catalog targets | **PASS** | Designed capacity, no fixture inflation |
| 100/2,000/10,000 as tested capacity | **NOT STARTED** | No load test run |
| Platform/gateway metering | **BLOCKED** | Owner decision on `AiWorkspace.plan` |
| Private-model deployment | **PARTIAL** | See CLOUD_PRIVATE_DEPLOYMENT.md |
