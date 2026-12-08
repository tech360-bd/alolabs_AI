import { NextRequest } from 'next/server'
import { checkLimit } from '@/lib/security/rate-limiter'
import { isOAuthProviderId } from '@/lib/integrations/oauth/flow'
import { sendSlackWebhookTest } from '@/lib/integrations/oauth/connections'
import { oauthActor, oauthJson } from '@/lib/integrations/oauth/http'

export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ provider: string }> }

export async function POST(request: NextRequest, { params }: RouteContext) {
  const { provider } = await params
  if (!isOAuthProviderId(provider)) return oauthJson({ error: 'Unsupported OAuth provider' }, 404)
  if (provider !== 'slack') return oauthJson({ error: 'This provider has no test action in this connector.' }, 400)

  const auth = await oauthActor(request, { requireAdmin: true })
  if (auth.error) return auth.error

  const rate = await checkLimit(`company-oauth-test:${auth.actor.companyId}:${provider}`, 5, 60_000)
  if (!rate.allowed) return oauthJson({ error: 'Too many integration tests. Try again shortly.' }, 429)

  try {
    const result = await sendSlackWebhookTest({
      companyId: auth.actor.companyId,
      userId: auth.actor.userId,
    })
    return oauthJson({ success: true, ...result })
  } catch (error) {
    return oauthJson({
      error: error instanceof Error ? error.message : 'Slack test could not be delivered.',
    }, 502)
  }
}
