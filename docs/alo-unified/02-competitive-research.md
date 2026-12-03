# 02 — Competitive research and repository evidence

**Status:** `PARTIAL — source-backed ecosystem and GitHub metadata inventory recorded; complete 40-company feature-by-feature assessment remains outstanding`.
**Observation date:** 2026-12-02 UTC. Provider timestamps may be ahead of the observation date; do not treat those values as independently verified chronology.

## Scope and evidence standard

The master assignment supplies 40 named competitors and repository links. This document records only sources that were actually inspected or resolved in this work session; it does **not** claim that all 40 companies or every linked repository received a full product review. Search results and GitHub metadata are discovery evidence, not proof of production availability, security, quality, legal clearance, or commercial entitlement. Features, pricing, limits, regions, and API terms change; verify primary sources at implementation time. Do not copy code until license text, notices, dependencies, and compatibility are reviewed.

## Company/source inventory (initial primary-source discovery)

This is a dated source map, not a scored or complete comparison. URLs below were identified in preliminary research; some were searched, and the sources summarized in session notes were inspected. Product claims and prices require revalidation before decision-making.

| Segment | Companies / platforms | Primary source leads and evidence to verify |
|---|---|---|
| AI models, inference, and routing | OpenAI, Anthropic, Google Gemini, AWS Bedrock, OpenRouter, Together AI, Fireworks AI, Replicate | Official API pricing and model/routing docs. OpenRouter documents model catalog, pricing and fallback routing; Together and Fireworks publish model/service pricing and limits; Replicate documents prediction limits and deployment options. Confirm model availability, data controls, per-region terms, and actual account entitlements. Sources: [OpenAI pricing](https://openai.com/api/pricing/), [Anthropic pricing](https://docs.anthropic.com/en/docs/about-claude/pricing), [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing), [Bedrock pricing](https://aws.amazon.com/bedrock/pricing/), [OpenRouter FAQ](https://openrouter.ai/docs/faq), [OpenRouter pricing](https://openrouter.ai/pricing), [OpenRouter fallbacks](https://openrouter.ai/docs/guides/routing/model-fallbacks), [Together pricing](https://docs.together.ai/docs/inference/pricing), [Fireworks pricing](https://docs.fireworks.ai/serverless/pricing), [Replicate limits](https://replicate.com/docs/topics/predictions/rate-limits). |
| Voice, messaging, and communications | Twilio, Vonage, Telnyx, Sinch, Infobip, KrispCall | Official API, channel and pricing references. Pricing varies by destination, number, channel, configuration and contract; no provider is represented as enabled in ALO. Sources: [Twilio voice pricing API](https://www.twilio.com/docs/voice/pricing), [Vonage API](https://developer.vonage.com/en/api), [Vonage WhatsApp](https://developer.vonage.com/en/messages/concepts/whatsapp), [Telnyx docs index](https://developers.telnyx.com/llms.txt), [Sinch Conversation API](https://developers.sinch.com/docs/conversation), [Infobip SMS](https://www.infobip.com/docs/sms), [Infobip voice](https://www.infobip.com/docs/voice-and-video), [Infobip WhatsApp](https://www.infobip.com/docs/whatsapp), [KrispCall pricing](https://krispcall.com/pricing/). |
| Customer support | Intercom, Zendesk, Freshdesk, Jarvis Helpdesk | API/add-on and outcome-pricing references. Distinguish vendor claims from independently measured resolution quality and eligibility. Sources: [Intercom Fin API](https://developers.intercom.com/docs/references/2.14/rest-api/api.intercom.io/fin-agent), [Intercom outcomes](https://www.intercom.com/help/en/articles/8205718-fin-ai-agent-outcomes), [Zendesk AI Agents](https://developer.zendesk.com/documentation/ai-agents/), [Freshdesk Freddy add-ons](https://support.freshdesk.com/support/solutions/articles/50000011515-manage-freddy-ai-add-ons), [Jarvis pricing](https://jarvis.cx/pricing/). |
| CRM and lifecycle marketing | HubSpot, Zoho CRM, Brevo, Klaviyo, Salesforce Marketing Cloud | Official webhook, API limits, catalog and permissions references. Scope, tier and endpoint limitations need product-by-product verification. Sources: [HubSpot webhooks](https://developers.hubspot.com/docs/api-reference/latest/webhooks/guide), [HubSpot catalog](https://legal.hubspot.com/hubspot-product-and-services-catalog/products), [Zoho API limits](https://www.zoho.com/crm/developer/docs/api/api-limits.html), [Brevo pricing/features](https://www.brevo.com/pricing/see-all-features/), [Brevo API](https://developers.brevo.com/docs/getting-started), [Klaviyo webhooks](https://developers.klaviyo.com/en/reference/webhooks_api_overview), [Salesforce data access scopes](https://developer.salesforce.com/docs/marketing/marketing-cloud/guide/data-access-permissions.html). |
| Workflow automation | Zapier, Make, n8n, Workato | Pricing and execution/webhook docs identified. Compare task/execution billing, retries, hosting, retention and connector scope before integration choices. Sources: [Zapier pricing](https://zapier.com/pricing), [Make webhooks](https://www.help.make.com/en/help/tools/webhooks), [n8n executions](https://docs.n8n.io/workflows/executions/), [Workato recipes](https://docs.workato.com/recipes.html), [Workato API](https://docs.workato.com/workato-api.html). |
| Collaboration and coding | Lark, Slack, Microsoft Teams, Kiro, Cursor, GitHub Copilot | Pricing, OAuth, API and permission references identified. Verify tenant consent, enterprise policy and plan constraints; listing a public API is not evidence of ALO credentials or a configured connection. Sources: [Lark plans](https://www.larksuite.com/en_us/plans), [Lark developer platform](https://open.larksuite.com/), [Slack Web API](https://docs.slack.dev/apis/web-api/), [Slack OAuth](https://docs.slack.dev/authentication/installing-with-oauth/), [Teams Graph](https://learn.microsoft.com/en-us/graph/api/resources/teams-api-overview?view=graph-rest-1.0), [Kiro pricing](https://kiro.dev/pricing/), [Kiro permissions](https://kiro.dev/docs/permissions/), [Cursor pricing](https://cursor.com/docs/account/pricing), [Copilot plans](https://github.com/features/copilot/plans). |
| Social publishing | Buffer, Hootsuite | Pricing/API references identified. Confirm network-specific publish permissions, API access, approval and retention conditions. Sources: [Buffer API](https://support.buffer.com/article/859-does-buffer-have-an-api), [Buffer pricing](https://buffer.com/pricing), [Hootsuite plans](https://www.hootsuite.com/plans), [Hootsuite platform](https://developer.hootsuite.com/v1.0/docs/the-hootsuite-platform). |

These groups cover 35 named services from the preliminary notes; that count is **not** a claim that they are the user's exact 40-target list or that five additional competitors have been reviewed. The remaining supplied targets, per-company capabilities, prices, contract terms, security posture, market position, and comparison scoring must be checked against the original list and dated official sources. Avoid inferring missing names.

## GitHub repository source inventory

A GitHub API metadata capture is saved at [`data/github-catalog.tsv`](data/github-catalog.tsv). On 2026-12-02, it contains 542 repository rows collected from public repository listings for the organizations/users anomalyco, LibreChat-AI, SWE-agent, MeiGen-AI, MirrorFly, temporalio, directus, nocobase, jarves and user rasonyang, plus 15 directly queried repository URLs (some overlap). It records source group, full repository name, default branch, provider-reported `pushed_at`, SPDX identifier if GitHub supplies one, archived/fork flags and open issue count. It is a broad metadata snapshot, not a review of 542 codebases. A `NOASSERTION` license value means unresolved, not permission to reuse. Organization repository lists do not establish which exact supplied links are relevant.

| Directly queried repository | Branch | GitHub-declared SPDX | Notes / limitation |
|---|---|---|---|
| [`Alishahryar1/free-claude-code`](https://github.com/Alishahryar1/free-claude-code) | `main` | none | Name does not establish official affiliation, free provider access or license permission. |
| [`abdiraimov-otabek/dashboard-design-skill`](https://github.com/abdiraimov-otabek/dashboard-design-skill) | `main` | MIT | Metadata only. |
| [`anomalyco/browse`](https://github.com/anomalyco/browse) | `dev` | MIT | Browser/operator project reference; metadata only. |
| [`perrypixel/10x-Tool-Calls`](https://github.com/perrypixel/10x-Tool-Calls) | `main` | none | Resolve license before any reuse. |
| [`sahilatahar/Code-Sync`](https://github.com/sahilatahar/Code-Sync) | `main` | MIT | Collaborative coding reference; metadata only. |
| [`amulchapla/AI-Powered-Call-Center-Intelligence`](https://github.com/amulchapla/AI-Powered-Call-Center-Intelligence) | `main` | MIT | GitHub reports last push 2023-06-29; historical reference, not proof of current support. |
| [`twilio-labs/call-gpt`](https://github.com/twilio-labs/call-gpt) | `main` | MIT | Sample code is not evidence of Twilio entitlement or production support. |
| [`livekit/livekit`](https://github.com/livekit/livekit) | `master` | Apache-2.0 | Real-time communications infrastructure reference; metadata only. |
| [`joincalldotco/Call`](https://github.com/joincalldotco/Call) | `main` | MIT | Metadata only. |
| [`neondatabase/autoscaling`](https://github.com/neondatabase/autoscaling) | `main` | Apache-2.0 | Infrastructure reference; metadata only. |
| [`nocobase/NocoCRM`](https://github.com/nocobase/NocoCRM) | `main` | none | License unresolved; no reuse absent legal review. |
| [`activepieces/activepieces`](https://github.com/activepieces/activepieces) | `main` | none | License unresolved in GitHub metadata; inspect exact terms. |
| [`postmill-ai/postmill-app`](https://github.com/postmill-ai/postmill-app) | `main` | AGPL-3.0 | Copyleft obligations require legal review before incorporation. |
| [`ripienaar/free-for-dev`](https://github.com/ripienaar/free-for-dev) | `master` | none | Service directory is not a provider availability or “free” guarantee. |
| [`obsproject/obs-studio`](https://github.com/obsproject/obs-studio) | `master` | GPL-2.0 | Copyleft obligations require legal review before incorporation. |

GitHub metadata is mutable; branches and push dates are observations from API responses, not archived source snapshots. Some reported timestamps were later than the session date. No source code was copied or published. No audit of dependency licenses, source history, vulnerabilities, architecture or runtime behavior is implied by this metadata table.

## Preliminary integration implications

- Prefer existing ALO gateway, workspace/key/usage, AgentOS, workflow, CRM and communications foundations over parallel services; repository presence and route classification alone do not establish functional acceptance.
- Build provider adapters only where official API, consent, credentials, tenant scope, terms, rates and region are verified. Keep external credentials server-side, usage attributed, retries idempotent and failover policy explicit.
- Reuse only compatible, properly licensed dependencies after legal and supply-chain review. Treat missing SPDX and copyleft licenses as blockers to copying until resolved.
- No paid provider service was called, no campaign/call/message sent, no third-party integration activated and no source repository overwritten.

## Target-by-target status register (as of 2026-12-02)

The available research notes name 35 services below, each **PARTIAL**: source leads exist, but feature claims, pricing/legal/security terms and/or full product variant comparison have not been completed. The exact five remaining names from the original 40-target benchmark are not present in the continuation text available to this work session; they remain explicitly `UNIDENTIFIED`, not silently replaced with guessed competitors. This register therefore provides 40 status slots, but does not satisfy completion or assert that these 35 are an exact match to the original list. Source leads are grouped in the segment table above.

| # | Target as named in available notes | Research status | Evidence / outstanding work |
|---:|---|---|---|
| 1 | OpenAI | PARTIAL | Official API pricing lead; verify capabilities, terms, privacy, limits and product variants. |
| 2 | Anthropic | PARTIAL | Official pricing documentation lead; verify API, terms and current features. |
| 3 | Google Gemini | PARTIAL | Official Gemini API pricing lead; verify variants, scopes, regions and terms. |
| 4 | AWS Bedrock | PARTIAL | Official pricing lead; verify models, regional availability and account configuration. |
| 5 | OpenRouter | PARTIAL | FAQ, model catalog, pricing and fallback docs identified; verify model/provider data controls and current routing. |
| 6 | Together AI | PARTIAL | Inference pricing/serverless docs identified; inspect limits, terms and model support. |
| 7 | Fireworks AI | PARTIAL | Serverless pricing docs identified; inspect tier/rate limits, data controls and terms. |
| 8 | Replicate | PARTIAL | Prediction limit/deployment docs identified; inspect model licensing and terms per model. |
| 9 | Twilio | PARTIAL | Voice pricing API docs identified; verify destination pricing, channel APIs and enablement. |
| 10 | Vonage | PARTIAL | API and WhatsApp docs identified; verify channel, country and contract constraints. |
| 11 | Telnyx | PARTIAL | Official developer docs index identified; inspect relevant Voice/SMS/WhatsApp APIs and prices. |
| 12 | Sinch | PARTIAL | Conversation API docs identified; verify supported channel matrix and regional conditions. |
| 13 | Infobip | PARTIAL | SMS, voice and WhatsApp docs identified; verify rates and account/channel access. |
| 14 | KrispCall | PARTIAL | Pricing lead identified; API capabilities, terms and destination coverage not independently reviewed. |
| 15 | Intercom | PARTIAL | Fin API and outcome pricing docs identified; verify eligibility, meter, data terms and current API. |
| 16 | Zendesk | PARTIAL | AI Agents developer docs identified; verify product/tier, endpoints and pricing. |
| 17 | Freshdesk | PARTIAL | Freddy AI add-on docs identified; verify plan availability, API and terms. |
| 18 | Jarvis Helpdesk | PARTIAL | Pricing lead identified; API/integration and feature evidence remain incomplete. |
| 19 | HubSpot | PARTIAL | Webhook guide/catalog identified; verify tier, quotas, OAuth scopes and product variants. |
| 20 | Zoho CRM | PARTIAL | API limits docs identified; verify edition-specific limits and integration scopes. |
| 21 | Brevo | PARTIAL | Pricing/features and API docs identified; verify channel features, quotas and data terms. |
| 22 | Klaviyo | PARTIAL | Webhooks API overview identified; verify object/API coverage, permissions and tier limits. |
| 23 | Salesforce Marketing Cloud | PARTIAL | Data-access permissions docs identified; verify products, scopes, pricing and data terms. |
| 24 | Zapier | PARTIAL | Pricing lead identified; inspect API, task accounting and enterprise restrictions. |
| 25 | Make | PARTIAL | Webhooks docs identified; inspect execution limits, retries, pricing and data handling. |
| 26 | n8n | PARTIAL | Execution docs identified; inspect licensing, self-hosting obligations, queue and retention behavior. |
| 27 | Workato | PARTIAL | Recipes and API docs identified; verify tenant, connector, pricing and contract scope. |
| 28 | Lark | PARTIAL | Plans and developer platform identified; inspect API/OAuth capabilities and regional terms. |
| 29 | Slack | PARTIAL | Web API and OAuth docs identified; verify plan scopes, review and rate limits. |
| 30 | Microsoft Teams | PARTIAL | Microsoft Graph Teams API overview identified; verify specific endpoints and tenant consent. |
| 31 | Kiro | PARTIAL | Pricing and permissions docs identified; inspect product integrations and terms. |
| 32 | Cursor | PARTIAL | Pricing docs identified; inspect API availability, enterprise controls and terms. |
| 33 | GitHub Copilot | PARTIAL | Plans page identified; inspect organization policy, API/agent capabilities and data terms. |
| 34 | Buffer | PARTIAL | API availability and pricing support pages identified; verify network-specific publish/API scope. |
| 35 | Hootsuite | PARTIAL | Plans and developer platform docs identified; verify API access and channel-specific restrictions. |
| 36 | Original target not recoverable in available continuation text | UNIDENTIFIED | No name or source URL available; no substitute inferred. |
| 37 | Original target not recoverable in available continuation text | UNIDENTIFIED | No name or source URL available; no substitute inferred. |
| 38 | Original target not recoverable in available continuation text | UNIDENTIFIED | No name or source URL available; no substitute inferred. |
| 39 | Original target not recoverable in available continuation text | UNIDENTIFIED | No name or source URL available; no substitute inferred. |
| 40 | Original target not recoverable in available continuation text | UNIDENTIFIED | No name or source URL available; no substitute inferred. |

## Repository audit snapshot (GitHub API, 2026-12-02)

Inspected repository metadata, default branch, README, root/source structure, license file, dependency manifest locations, test/deploy configuration paths and maintenance indicators for the following 13 repositories. This is source inspection, not a full vulnerability audit, actual test run, legal clearance, or production integration proof. GitHub `pushed_at` values sometimes report timestamps later than the observation date and are retained only as provider-reported metadata. Before adoption inspect pinned commit source, all manifests/transitive licenses, threat model and CI results.

| Repository | Evidence inspected | License/commercial caveat | ALO integration assessment |
|---|---|---|---|
| [anomalyco/opencode](https://github.com/anomalyco/opencode) | `dev`; monorepo README; packages include AI/core/app/CLI and Rust CLI; `package.json`, Bun lock, many tests and `.github/workflows` including test/release/deploy paths; not executed. | Root LICENSE text declares MIT; still inspect notices and all subpackage dependencies. | Relevant coding-agent/CLI reference; adapting tool capability/security concepts is more feasible than adopting a large parallel runtime. Sandbox, policy, secrets and audit integration not verified. |
| [LibreChat-AI/LibreChat](https://github.com/LibreChat-AI/LibreChat) | `main`; README; client/API/data provider/package workspaces; Docker, compose and Helm; Mongo-oriented deployment artifacts; extensive tests/workflows. | Root license text declares MIT; inspect vendored/subpackage notices separately. | Relevant multi-provider chat product, but overlaps ALO gateway/UI and adds a separate client/API/data layer. Adapter-level comparison is preferable to duplicating platform or tenant state. |
| [SWE-agent/SWE-agent](https://github.com/SWE-agent/SWE-agent) | `main`; Python `pyproject.toml`; `sweagent/`, `tools/`, `tests/`, test Docker fixtures, security/workflow docs and CI. | Root license text declares MIT; dependencies and model terms need separate review. | Coding agent and benchmark reference. Execution requires hardened disposable sandbox and explicit tool permissions; do not execute arbitrary repo test tasks inside ALO workspace. |
| [activepieces/activepieces](https://github.com/activepieces/activepieces) | `main`; Bun/Turborepo TypeScript monorepo; core, server, pieces; extensive tests; Docker/compose/Pulumi/workflow paths. | GitHub metadata is `NOASSERTION`; root LICENSE describes MIT for some code with distinct `packages/ee`/enterprise terms. Legal scope must be analyzed by path/version. | Strong workflow/connector reference; duplicate execution engine is unnecessary. Evaluate individual protocol/adapter patterns only after license and security review. |
| [livekit/livekit](https://github.com/livekit/livekit) | `master`; Go server (`cmd`, `pkg`, tests); Docker, deployment config and CI; README describes real-time voice/video infrastructure. | Apache-2.0 declared; review NOTICE and dependencies. | Relevant media plane; ALO would need authorized self-hosted/managed deployment, tenant isolation, token/webhook security, metering and recording/retention controls. No account or server tested. |
| [livekit/sip](https://github.com/livekit/sip) | `main`; Go SIP service (`cmd`, `pkg`, tests), Docker Compose, build/release paths and README. | Apache-2.0 declared; dependencies and NOTICE still require review. | Specific SIP integration reference, complementary to LiveKit rather than stand-alone ALO telephony. Requires carrier/provider configuration, consent, emergency/routing and security work. |
| [temporalio/temporal](https://github.com/temporalio/temporal) | `main`; Go server with client/common/service/schema/api modules, Docker/dev environment, extensive tests and deployment workflows. | MIT declared; dependency and trademark review remains necessary. | Durable workflow architecture reference; adopting the server is a major operational change and duplicates ALO workflow foundations. Prefer targeted resilience patterns unless a measured gap justifies migration. |
| [nocobase/NocoCRM](https://github.com/nocobase/NocoCRM) | `main`; `client`, `server`, `database`, `ai`, `tests`; package/Playwright/Vitest manifests; deployment scripts; README describes B2B sales CRM on NocoBase. | Custom NocoBase License Agreement in `LICENSE.txt`, GitHub API `NOASSERTION`; commercial use/redistribution requires counsel review. | Relevant CRM product reference, but ALO already has CRM and NocoCRM depends on separate NocoBase product stack. Compare workflows, don't merge or copy. |
| [nocobase/nocobase](https://github.com/nocobase/nocobase) | `v3`; TypeScript/pnpm monorepo with packages, app host/server/websocket, tests, Docker and workflows; README describes extensible no-code platform. | Custom NocoBase License Agreement; GitHub API `NOASSERTION`; do not treat as OSI-approved or freely reusable. | Hosting/extension architecture reference; substantial platform overlap and license restrictions make embedding inappropriate absent explicit legal/commercial review. |
| [directus/directus](https://github.com/directus/directus) | `main`; Node/pnpm monorepo with API, app, SDK, storage adapters, tests, Docker/compose and workflows; README describes SQL-backed REST/GraphQL/MCP. | LICENSE text is Monospace Sustainable Core License v1.0 (MSCL-1.0-GPL); README advertises eligibility-based grant terms. Commercial conditions require legal review. | API/database admin reference; avoid code incorporation and avoid duplicating ALO's APIs/storage. Could benchmark schema/admin patterns only. |
| [postmill-ai/postmill-app](https://github.com/postmill-ai/postmill-app) | `main`; Node/pnpm monorepo; backend/frontend/SDK/provider packages, OpenAPI, tests, containers and deployment configs; README describes cross-network social tool. | AGPL-3.0 declared; copyleft/network obligations require counsel before any incorporation. | Social integration reference; do not embed/copy. Consider official platform APIs and ALO's existing communication/marketing tools instead. |
| [neondatabase/autoscaling](https://github.com/neondatabase/autoscaling) | `main`; Go/Kubernetes autoscaling controller, multiple Docker deploys, tests and workflows; README explicitly says Neon-specific assumptions and not officially supported externally. | Apache-2.0 declared; internal-use limitations in README are support/compatibility caveats, not a license restriction. | Infrastructure reference, not a general database hosting product. No suitability for ALO CloudOS established; do not deploy or base production infra on it without architecture/security review. |
| [twilio-labs/call-gpt](https://github.com/twilio-labs/call-gpt) | `main`; small Node demo `app.js`, package lock, Docker/Fly examples and four tests; README identifies Twilio Media Streams, Deepgram STT/TTS and OpenAI. | MIT declared; upstream provider APIs and all provider terms/costs are separate. | Historical example only; last push reported 2024-12-13. Not a maintained call-center architecture or evidence of account availability; do not run against live telephony. |

Further deep audits remain outstanding for each repo: inspect exact source commit and API/database code paths, dependency/license tree, security advisories, CI outcomes, release history and operational hardening. This table marks all rows **PARTIAL** and records no software imports or external side effects.

## Outstanding work

Complete source-level review of all 40 supplied competitors and each supplied repository link: confirm exact target mapping; inspect official product/API/security/pricing/legal pages as applicable; inspect repository source, dependency/build posture, tests and deployment controls where access allows; note access failure rather than infer; record inspection dates, evidence, ALO relevance, risks and unknowns. The five missing target names are an explicit blocker until available; do not guess. Then perform fair capability comparison and derive acceptance criteria. Until then this deliverable remains `PARTIAL`.
