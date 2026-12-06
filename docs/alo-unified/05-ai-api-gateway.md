# 05 — AI API gateway

**Status:** `PARTIAL — gateway surfaces and routing code exist; provider and product-level acceptance is incomplete`.

## Existing implementation to extend

- Versioned platform routes: `src/app/api/v1/platform/{chat,keys,usage,models,workspaces}`.
- OpenAI-compatible paths: `src/app/api/v1/gateway/openai/v1/chat/completions` and `/responses`.
- Routing foundations: `src/lib/ai-gateway/`, `src/lib/model-routing-policy/`, `src/lib/platform/{fallback-engine,providers,model-registry,routing-state}.ts`, plus `src/lib/ai-router/`.
- The chat-completions handler validates request shape, requires `ai:chat`, infers capabilities and delegates execution to the command router. The Responses handler explicitly returns 501 for stateful `previous_response_id` and asynchronous `background` options; this honest limitation must be retained until implemented.
- HTTP abort signals are carried through the command router and AIGateway for OpenAI Chat Completions, OpenAI Responses, Anthropic Messages and Gemini `alt=sse`. Cancelling a streamed response aborts its upstream signal and releases the tenant concurrency slot. A local E2E test confirms the OpenAI Chat path actually closes the mock provider stream; the other protocol streams have framing regression checks, not separate cancellation assertions.

## Gateway invariants

Tenant and key authorization before provider calls; provider allowlists/capabilities; server-only secret resolution; timeouts and cancellation; bounded request/response size; rate/budget checks; fallback only when safe and semantically compatible; usage attribution with request IDs; no prompt/credential leakage in logs. OpenAI-compatible means documented compatibility for tested endpoints, not blanket feature parity.

## Acceptance matrix required

- Chat, streaming, tool calls and error envelopes against a mocked provider; disconnect/cancel behavior; invalid schemas and oversized payloads.
- Model selection, disabled provider, timeout, retry/fallback, and policy denial.
- Cross-tenant key, key-scope, revocation, expiry and rate limit cases.
- Exactly-once/defined-once usage records for success, provider error, retries and interrupted streams.
- Contract tests for each documented OpenAI-compatible parameter; unsupported features return precise 4xx/501 errors, never false success.

No paid provider was called during this audit; availability/pricing/provider status remains configuration-dependent. Neither model catalog presence nor test fixtures prove live integration.