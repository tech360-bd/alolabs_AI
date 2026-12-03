# 01 — Repository and product inventory

**Status:** `PARTIAL — primary repository inventory sampled; sibling code and complete route inventory not yet audited`.

## Existing shared platform foundations

| Capability | Evidence in repository | Audit disposition |
|---|---|---|
| Multi-tenant AI API and API keys | `src/app/api/v1/platform/`, `/api/v1/gateway/openai/`, `src/lib/platform/` | Extend the existing platform; no second key/usage system. Exact tenant edge cases require tests. |
| AI provider/model routing | `src/lib/ai-gateway/`, `src/lib/model-routing-policy/`, `src/lib/ai-router/` | Existing routing/fallback and OpenAI-compatible routes; provider credentials/availability must be verified per environment. |
| Agent runtime | `/api/agents/`, `src/lib/agent-runtime/` | Existing AgentOS surfaces; high-impact tools need explicit authorization and audit. |
| Workflow/automation | `/api/automation/`, `src/lib/workflow-engine/`, `src/lib/event-bus/` | Reuse and audit idempotency, retries, tenant boundaries, and side-effect gates. |
| CRM | `/api/crm/` | Existing CRM surface; do not create a parallel CRM while sibling repository is inaccessible. |
| Communications | `/api/voice/`, `/api/sms/`, `/api/whatsapp/`, `/api/email/` | Existing APIs; do not send messages or place calls during verification. |
| Billing and integration | `src/lib/billing/`, `src/lib/integrations/` | Deeper audit pending; no paid-service provisioning. |
| Technology Innovation Studio | `src/lib/technology-studio/`, corresponding API/dashboard/components and Prisma schema | Additive Studio slice is implemented on the active local branch; migration unapplied; separate readiness audit at `docs/technology-innovation-studio/`. |

## Repository facts

The primary repo is public, default branch `main`, TypeScript/Next.js. Existing GitHub workflows cover CI, deploy quality, CodeQL, MySQL verification, and backups. At inspection, main's CI/deploy-quality runs failed at the production dependency advisory step; CodeQL and MySQL verification passed; backup freshness monitor passed while production backup failed due to unavailable SSH secrets.

## Not yet established

A directory or route existing does not prove a product is complete, available in production, or integrated with external providers. No inventory of configured secrets, provider contracts, live production records, sibling-repository architecture, customer tenants, or deployment runtime has been accessed. These remain `UNKNOWN` pending authorized evidence.

## Integration rule

Keep the primary repository as the shared-services integration point. Audit and adapt existing APIs and data ownership first. Separate codebases remain separate; do not overwrite siblings, infer their access, or merge source without explicit authority and compatibility evidence.