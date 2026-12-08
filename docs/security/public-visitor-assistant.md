# Public visitor assistant — security boundary and release gate

## Release status

This is an implementation-only feature. It is **disabled by default** and has not been deployed or activated. In the current sandbox, `PUBLIC_SITE_ASSISTANT_ENABLED`, `PUBLIC_SITE_ASSISTANT_COMPANY_ID`, `PUBLIC_SITE_ASSISTANT_USER_ID`, local-inference endpoint variables, Redis variables, and a runtime `.env` file are absent. No real service identity or deployed inference URL can therefore be named from this checkout. Do not set the enable flag until the release gates below have been satisfied and activation is explicitly approved.

## Existing ALO Labs route and AI path

- Public launcher: `/` and public `/site/**` pages, excluding paths classified as internal by `isInternalPagePath`.
- Public API: `POST /api/public/assistant` (`src/app/api/public/assistant/route.ts`). The existing `src/proxy.ts` public-route table permits `/api/public/**`; the handler supplies its own feature, validation, identity, rate-limit, emergency, and AI-policy checks.
- Existing AI path: `POST /api/public/assistant` → `executeCompanyAIChat` in `src/lib/multi-tenant-ai/service.ts` → company policy/budget/provider selection → the existing AI router. No new gateway, provider router, contact handler, or customer-assistant service was added.
- The handler hard-codes the `local_general` routing profile. Its definition in `src/lib/multi-tenant-ai/policy.ts` is `localOnly: true` and `permitsPaidWithAuthorization: false`. Candidate assessment rejects a non-local provider with `profile_requires_local_model`; if no authorized local candidate can complete, the public API returns a generic controlled `503`. There is no public setting for hosted-free or paid routing. The existing server-side AI policy and audit/usage records remain in force.
- The actual local provider endpoint is deployment configuration (`LOCAL_INFERENCE_URL`, `OLLAMA_BASE_URL`, or another approved local adapter); none is configured in this sandbox. The endpoint and model must be verified on the target server before activation.

## Service identity and authorization

The server requires `PUBLIC_SITE_ASSISTANT_COMPANY_ID` and `PUBLIC_SITE_ASSISTANT_USER_ID`. At request time it verifies:

1. the configured company exists, is active, and has `accountType: internal`;
2. the configured user exists, is active, has the least-privilege `account_manager` role, and is recognized as an internal role; and
3. that user has membership in the configured internal company.

Administrator, Super Admin, platform-admin, AI-model-admin, and client roles are rejected. The visitor request cannot supply or override either ID. The service user is not an AI employee: the call passes no `agentId`, `departmentId`, `workflowId`, `runId`, or `taskId`. A dedicated, real `account_manager` service user must be selected on the target system; this code intentionally does not invent a tenant, create a user, or put an identity value in source control.

## Request, tool, and data boundary

- The launcher is rendered only when `PUBLIC_SITE_ASSISTANT_ENABLED=true`; the API independently returns `404` before database, limiter, or model work otherwise.
- The request schema is strict: body ≤ 16 KiB, message ≤ 1,200 characters, at most eight history entries and 3,000 aggregate conversation characters, UUID session/turn IDs, and no visitor-supplied system role, provider, model, tenant, identity, tools, agent, or policy fields.
- The server constructs the system prompt and serializes the visitor transcript into one untrusted user-data message. Visitor-supplied assistant role labels are data, not replayed as model assistant turns. The AI request includes an empty tools list and no tool execution path; provider-returned tool calls are rejected.
- The route passes `dataClassification: public`, does not attach internal memory or retrieval, and contains no microphone or repository/employee/infrastructure access. Browser code calls only the relative same-site API and includes no provider key, internal token, or privileged credential.
- Responses are capped at 384 generated tokens and 6,000 characters. Public errors omit provider details, internal codes, and request IDs. API responses are `no-store`.
- The public route does not log prompt text, conversation history, email, raw IP, provider credentials, or provider error messages. AI usage/routing is recorded through the existing company gateway, without transcript content in this route's usage calls.
- The existing company AI service has structural prompt-injection defenses (fixed system message, strict roles, untrusted JSON envelope, no tools). This does not mathematically guarantee that every local model will resist every prompt attack; pre-release adversarial testing against the exact approved model remains required.

## Abuse protection and failure behavior

- Limits: 12 requests per IP and 12 per session UUID per 10 minutes. IP keys are SHA-256-derived; unresolvable addresses share one bucket.
- In production the public route requires the shared Redis-backed limiter. If Redis or the atomic shared-limit operation is unavailable, it returns a controlled `503` rather than falling back to per-process memory. Development retains the existing bounded in-process fallback.
- JSON is parsed from a bounded stream; non-JSON, malformed, oversized, invalid-role, and unexpected-field requests are rejected before AI execution. A honeypot is checked without forwarding its value.
- The existing emergency outbound gate applies before inference. Repeated rate-limit events, limiter failure, rejected tool output, empty output, and generic inference failures emit structured server events without visitor content.
- Local model failure is surfaced as a generic unavailable response. The route never selects an external paid provider as a fallback.

## Voice and contact

- Text is the default and never invokes speech playback.
- Optional read-aloud uses only the browser's local `SpeechSynthesis` after an explicit visitor action. No microphone permission, voice cloning, or voice authentication is used.
- The optional email form appears only after **End chat**. It requires consent, uses the existing `/api/public/contact` pipeline, sends a fixed follow-up note and email only (no transcript), and includes a **Skip** action. The existing route validates the accepted fields and persists the visitor email plus that fixed note as a CRM contact/note; notification email is best-effort. The widget never supplies the conversation text.
- The existing contact route also has a process-local limit of five submissions per IP per 10 minutes; the proxy applies a separate process-local general public-API limit. These controls are not the assistant route's shared Redis limiter. Verify target edge/shared protection for `/api/public/contact` across replicas before enabling this follow-up path; harden its existing limiter if the deployment needs a shared limit, without adding a duplicate contact pipeline.
- The conversation exists only in component memory while the panel is open. Closing clears it. The only browser-persisted preference is an explicit “Hide assistant for this tab” flag in `sessionStorage`; no transcript, email, cookie, or local-storage tracking is written.

## Pre-activation release gates

Do not activate or deploy until all are checked on the actual target deployment:

- [ ] Record and review the real internal company ID and dedicated `account_manager` service-user ID; verify active status, membership, role, and least-privilege account ownership.
- [ ] Record the exact approved local inference provider, endpoint, model, endpoint trust classification, and operator ownership. Confirm the company AI routing policy selects only local candidates and has no paid fallback.
- [ ] Verify Redis is reachable and the production limiter uses the shared atomic store across replicas. Test limit exhaustion, proxy-IP trust configuration, and Redis outage behavior.
- [ ] Verify anonymous calls cannot provide tool, provider, model, tenant, user, employee-agent, workflow, or system-prompt controls; test injection attempts against the exact local model.
- [ ] Verify model/provider failure returns only the controlled unavailable response and causes no external/paid provider request or hidden billing.
- [ ] Verify the optional contact request contains no transcript and is never sent without consent; verify text-only mode remains silent and voice mode never requests microphone access.
- [ ] Verify `/api/public/contact` has adequate shared/edge rate controls across target replicas for the assistant's optional follow-up, or harden the existing limiter before enabling that path.
- [ ] Verify `/` and public `/site/**` placement, internal-page exclusion, responsive layouts, and disabled-by-default behavior on the target build.
- [ ] Review server logs and existing AI audit/usage records for the absence of visitor content and verify that allowed inference is attributable to the dedicated service identity.
- [ ] Obtain explicit release approval before setting `PUBLIC_SITE_ASSISTANT_ENABLED=true` in any public deployment.

## Current local evidence

Automated evidence is maintained by the route/widget unit tests and `tests/browser/visitor-assistant.test.mjs`. Browser screenshots are generated under `tests/browser/artifacts/visitor-assistant-*.png` during the isolated local browser run. These are design/responsive evidence only; they do not prove target-host identity, Redis, local model availability, production logging, or deployment authorization.
