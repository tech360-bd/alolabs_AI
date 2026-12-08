/**
 * GET /api/v1/gateway/openai/v1/models
 *
 * OpenAI-compatible model discovery for IDE clients such as Cline. The list is
 * the intersection of live command-router deployments and the company's
 * multi-tenant authorization policy; it is not the platform-wide catalog.
 */

import { platformRoute, json, PlatformError } from '@/lib/platform/http'
import { listCommandRouterChatModels } from '@/lib/ai-router/command-router'

export const GET = platformRoute(
  { scope: 'models:read', allowCompanyScope: true },
  async ({ principal, requestId }) => {
    if (principal.projectId) {
      throw new PlatformError(403, 'forbidden', 'Project-scoped keys cannot discover company-wide AI models; use a workspace-wide key.');
    }
    const companyId = principal.companyId
    if (!companyId) {
      return json({ object: 'list', data: [] }, requestId)
    }
    const models = await listCommandRouterChatModels({
      companyId,
      userId: principal.userId,
      role: principal.role,
    })
    const created = Math.floor(Date.now() / 1000)
    return json({
      object: 'list',
      data: models.map((model) => ({
        id: model.id,
        object: 'model',
        created,
        owned_by: 'alo-labs',
        // Non-standard metadata is deliberately additive; OpenAI-compatible
        // clients that ignore it still receive the standard `id`/`object`.
        alo_provider: model.provider,
        alo_local: model.isLocal,
        context_length: model.contextLength,
        capabilities: model.capabilities,
      })),
    }, requestId)
  },
)
