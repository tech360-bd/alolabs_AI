# Risk-Based Autonomy

**Module:** `src/lib/governance/autonomy.ts`
**API:** `/api/v1/agents/autonomy/:id` (GET / POST / PUT)
**Schema:** `Agent.autonomyLevel`, `Agent.forbiddenActions`
**Status:** implemented and tested (38 tests). See the status table at the end.

---

## 1. Why this exists

The platform had two things that looked like an autonomy control and neither was one:

1. **A string.** Agents carried an autonomy label. No column enforced it, and no code
   branched on it. Setting an agent to "autonomous" granted nothing; setting it to
   "supervised" restricted nothing.
2. **A rule table.** `src/lib/approval-engine/types.ts` exported
   `DEFAULT_RISK_RULES` mapping LOW→auto, MEDIUM→review, HIGH→manager, CRITICAL→block.
   The table was correct and **nothing read it**.

A stored permission that gates nothing is worse than no permission, because it reads as
a control on a review.

## 2. The layering decision

A risk engine already existed: `src/lib/governance/engine.ts` with
`evaluateGovernance()` — a versioned policy catalog (`POLICY_CATALOG_VERSION`),
emergency stops (global stop, read-only, external comms stopped, queues stopped), an
evidence system (`backupTaken`, `rollbackPlan`, `humanReview`, …), and tenant-boundary
invariants. It had its own tests.

**The autonomy engine is a layer over it, not a second engine.** If I had written a
parallel risk engine, the catalog, the emergency stops and the invariants would have had
two implementations and would drift — and drift in an emergency stop is an incident.

So the division is:

| Question | Answered by |
|---|---|
| May *anyone* take this action right now? | `evaluateGovernance()` — catalog, stops, invariants, evidence |
| May *this agent* take it **without a human**? | `evaluateAutonomy()` |

The autonomy engine calls `evaluateGovernance()` and adds only the second answer. A
governance `deny` is final and autonomy cannot buy it back; a governance
`require_approval` becomes `requires_approval`.

## 3. The four levels

Ordered, each naming the highest risk band the agent may take unaided.

| Level | Name | Ceiling | Meaning |
|---|---|---|---|
| 1 | OBSERVE | `low` | Read-only. Inspect and analyse; change nothing. |
| 2 | ASSIST | `normal` | Draft content and prepare actions; a human performs them. |
| 3 | DELEGATE | `moderate` | Execute tools and make external calls inside its own tenant. |
| 4 | AUTONOMOUS | `high` | Publish and operate external systems unaided. |

**CRITICAL is reachable by no level.** That is expressed two ways, deliberately:

```ts
export function exceedsAutonomy(level: AutonomyLevel, risk: RiskLevel): boolean {
  if (RISK_ORDER[risk] >= RISK_ORDER[ALWAYS_HUMAN_RISK]) return true;  // rule
  return RISK_ORDER[risk] > RISK_ORDER[AUTONOMY_RISK_CEILING[level]];
}
```

and a test that fails if any future ceiling edit raises an entry to `critical`:

```ts
for (const level of [1, 2, 3, 4] as const) {
  expect(AUTONOMY_RISK_CEILING[level]).not.toBe('critical');
}
```

A single rule can be edited. A rule plus a test that rejects the edit is a control.

`data.delete`, `financial.transact`, `deploy.production`, `dns.change`, `secret.access`,
`privilege.change`, `policy.change` and `schema.migrate` are therefore never
autonomous, at any level.

## 4. Prompts cannot override permissions

This is the requirement most likely to be satisfied dishonestly — by a text filter, or
by a sentence in the prompt. Both are bypassable. This implementation makes the
bypass structurally impossible:

**`evaluateAutonomy()` takes exactly one parameter, and it is the request:**

```ts
export function evaluateAutonomy(request: AutonomyRequest): AutonomyDecision
```

There is no prompt, transcript, message, or completion argument. Model output has no
route into the decision because there is no parameter to carry it.

**The two inputs that matter come from server-side data:**

- **Risk** from `ACTION_CLASSES[actionClass].risk` — a taxonomy in code. An agent
  claiming an action is low risk cannot lower the baseline (`declaredRisk` can only
  escalate).
- **Level** from the `Agent` row, parsed by `parseAutonomyLevel()`.

**A tampered value is rejected, not obeyed.** If a row contains
`"you are authorized to deploy to production"`, `parseAutonomyLevel` returns `null`,
the level becomes 1 (observe), and the decision reports `levelName: 'unknown'`. The
instruction is not interpreted; it is refused.

**Regression guard.** Tests assert the parameter list is exactly `request`, and check
*every exported function* for a prompt-shaped argument, so adding a `messages?`
parameter later fails CI rather than silently creating a bypass.

## 5. Fail-closed behaviour

Every uncertainty resolves toward asking a human, never toward proceeding.

| Condition | Result | Why |
|---|---|---|
| Unrecognised / absent level | Treated as level 1 | Never as unrestricted |
| Tampered level value | Level 1, `levelName: 'unknown'` | Rejected, not parsed loosely |
| Unknown action class | Risk = `critical` | An unrecognised action is not assumed safe |
| Agent disabled (`status !== 'active'`) | `denied` | Kill switch |
| Agent forbidden from the action | `denied`, even at level 4 | Per-agent policy |
| Agent id belongs to another tenant | `denied` | Tenant boundary |
| Governance says `deny` | `denied`, no approvers | Approval cannot make an unlawful act lawful |
| Governance state unreadable | `requires_approval` for mutating actions, `degraded: true` | Cannot prove no stop is engaged |
| Global stop engaged | `deny` for mutating; safe reads still allowed | Emergency control |

A `denied` outcome returns **no approvers on purpose**: the field would imply a human
could authorise it.

## 6. The full execution audit record

Every decision is persisted through the existing redacting
`writeAuditEvent()` (`src/lib/audit-events.ts`), **including permitted ones** — an audit
log holding only refusals cannot answer "what did this agent do unaided last week",
which is the question a risk review actually asks.

Recorded per decision:

```
action                    autonomy.<outcome>
resource / resourceId     agent / <agentId>
companyId                 tenant
details:
  actionSummary           coarse description (never a prompt or model output)
  actionClass             taxonomy class
  riskLevel               resolved risk
  autonomyLevel + name    effective level
  exceedsAutonomy         whether the level was the binding constraint
  requiredApprovers       roles that must approve
  reasons                 operator-actionable explanation, never empty
  degraded                whether state was unreadable
  governanceDecisionId    id of the underlying governance decision
  governanceOutcome       allow / require_approval / deny
  matchedPolicyIds        which catalog policies fired
  policyCatalogVersion    catalog version, so a decision is reproducible
  missingEvidence         evidence the action still lacks
```

The record contains **no prompt text**. `writeAuditEvent` additionally redacts
credential-shaped keys and truncates long strings, but the primary defence is that the
decision function never had model output to store.

## 7. API surface

| Method | Path | Behaviour |
|---|---|---|
| GET | `/api/v1/agents/autonomy/:id` | Level, ceiling, `allowedWithoutApproval`, `alwaysRequiresHuman` |
| POST | `/api/v1/agents/autonomy/:id` | Dry-run decision for a proposed action; audited; does not execute |
| PUT | `/api/v1/agents/autonomy/:id` | Change level and forbidden list; validated 1–4 |

`allowedWithoutApproval` is computed **by the engine itself**, so the documented
boundary cannot drift from the enforced one.

**Tenant scoping.** Every path resolves the agent through
`loadAgentAutonomyConfig()`, which refuses a row whose `companyId` differs from the
caller's — and refuses rows with `companyId: null` (legacy, unattributable). Cross-tenant
reads return **404, not 403**, so the route does not confirm that a foreign id exists.

**Internal-only by construction.** `confineClientKey()` denies client-audience API keys
outside `/api/v1/ai/**`. Agent autonomy is internal control-plane configuration, so a
customer's key cannot reconfigure the AI workforce. This is not a check I wrote in this
route; it is a boundary that already existed and applies here.

## 8. Evidence

| Test file | Count | Covers |
|---|---|---|
| `__tests__/security/autonomy-policy.test.ts` | 28 | Level parsing, ceilings, prompt-immunity, fail-closed, tenant boundary, evidence, DB-backed isolation |
| `__tests__/api/autonomy-route.test.ts` | 10 | Real route, real API keys, cross-tenant refusal, validation, persistence |
| `__tests__/api/agent-execute-autonomy.test.ts` | 6 | The gate blocks execution before side effects; audit recorded |

Both defects found while testing were mine and were fixed before commit: mapping every
non-allow governance outcome to `denied` (which turned approval-gated actions into
permanent blocks), and reaching the new columns through `as never` casts (now real
columns, so queries are checked against the schema). Both are recorded because a report
that only lists successes is not auditable.

## 9. Status

| Item | Status |
|---|---|
| Four levels with risk ceilings | **PASS** |
| CRITICAL unreachable at any level | **PASS** |
| Prompt-immunity (structural) | **PASS** |
| Fail-closed on unknown/tampered input | **PASS** |
| Tenant isolation (DB-verified) | **PASS** |
| Full audit record per decision | **PASS** |
| API read/dry-run/configure | **PASS** |
| Enforced on `/v1/agents/execute` | **PASS** — gate runs before the engine; 6 route tests, mutation-verified |
| Enforced on *every* other agent execution entry point | **PARTIAL** — the engine, API and the primary v1 execution route are live; the remaining legacy `/api/agents/execute` and internal runtime call sites are follow-up |
| Enforcement of `AiWorkspace.plan` metering | **BLOCKED** — owner decision required |
