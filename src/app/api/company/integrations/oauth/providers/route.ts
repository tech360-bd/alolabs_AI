import { NextRequest } from 'next/server'
import { getOAuthProviderCatalog, oauthRedirectUri, resolveOAuthBaseUrl } from '@/lib/integrations/oauth/flow'
import { oauthActor, oauthJson } from '@/lib/integrations/oauth/http'
import { listOAuthConnections } from '@/lib/integrations/oauth/connections'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const auth = await oauthActor(request)
  if (auth.error) return auth.error

  try {
    const baseUrl = resolveOAuthBaseUrl(request.nextUrl.origin)
    const callbackUri = baseUrl ? oauthRedirectUri(baseUrl) : null
    const [catalog, connections] = await Promise.all([
      Promise.resolve(getOAuthProviderCatalog(callbackUri)),
      listOAuthConnections(auth.actor.companyId),
    ])
    return oauthJson({
      providers: catalog.map((provider) => ({
        ...provider,
        connection: connections.find((connection) => connection.provider === provider.id) ?? null,
      })),
      setup: {
        ready: Boolean(callbackUri),
        callbackUri,
        callbackConfiguration: process.env.NODE_ENV === 'production'
          ? 'Set NEXT_PUBLIC_APP_URL to the public HTTPS origin before registering this callback.'
          : 'Development callback uses this application origin. Register the same callback in the shared provider app.',
      },
    })
  } catch {
    return oauthJson({ error: 'Could not load company integration settings' }, 500)
  }
}
