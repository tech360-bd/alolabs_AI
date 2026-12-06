# 06 — AgentOS, tool registry and delegated execution

**Status:** `PARTIAL — agent/runtime endpoints exist; authority and safety need end-to-end verification`.

## Existing foundation

`src/app/api/agents/` and `src/lib/agent-runtime/` provide agent-oriented surfaces. The broader repository also includes workflow execution, event bus, AI routing and admin-facing operations. No claim is made that every agent is a production-ready autonomous worker.

A resource-admission slice measures effective CPU affinity/quota, cgroup-v2 RAM constraints (including readable ancestors), available RAM and filesystem capacity. Async AgentExecutionEngine work remains queued while admission is closed; immediate synchronous calls are refused with `RESOURCE_CAPACITY`. The platform-admin hardware endpoint exposes measured capacity and effective policy. Defaults preserve 4 GiB RAM and 15 GiB disk, reserve 6 GiB per worker and allow at most one worker; environment settings may raise concurrency only within measured capacity. Linux systems without readable cgroup-v2 memory limits fail closed. `AgentOSRun` now preflights before planning/provider calls and writes a delayed durable queue retry when capacity is insufficient; a mid-run synchronous refusal restores the current task to pending, records a deferral event and schedules a new durable job rather than marking the run failed. This remains a partial local admission layer, not global cross-process worker coordination: cgroup v1 and model-specific resident-memory accounting are unverified, and the separate AgentExecutionEngine in-memory queue is not crash-durable.

## Safety boundary

An agent proposes actions; a policy-enforcing service authorizes and executes them. Each tool declares input/output schema, tenant requirements, permissions, risk tier, side effects, timeout, retry/idempotency behavior and audit fields. Require human approval for high-impact actions: external communication/campaigns, purchases, destructive data actions, access grants, production deployments, domain/DNS/critical infrastructure changes, or privileged external execution.

Do not provide arbitrary shell, unrestricted network, credential discovery, or broad production DB access. Sandbox untrusted project code and data. Treat model output, retrieved documents, issue comments, source files and tool results as untrusted data, never policy instructions.

## Required tests before VERIFIED

- Authorization is checked at execution time, not only when a task is created.
- Denied/high-risk actions cause no side effect and produce an audit decision.
- Tenant isolation applies to tools, memory, retrieval, artifacts and events.
- Retries are idempotent; cancellation/timeouts stop work; budgets limit tokens, steps, wall time and tool calls.
- Prompt injection in user content or tool output cannot elevate privileges or bypass approval.
- Audit records capture actor, delegated identity, tool, parameters (redacted), policy, approval and result.

No external action was initiated during this work.