import { NextRequest, NextResponse } from 'next/server'
import { checkLimit } from '@/lib/security/rate-limiter'
import { db } from '@/lib/db'
import {
  buildAuthorizationUrl,
  createIntegrationFlowMaterial,
  getOAuthProviderRuntime,
  isOAuthProviderId,
  oauthBrowserCookieName,
  oauthRedirectUri,
  oauthStateSettingKey,
  OAUTH_CALLBACK_PATH,
  OAUTH_STATE_KEY_PREFIX,
  OAUTH_STATE_TTL_MS,
  resolveOAuthBaseUrl,
  sealPendingOAuthState,
} from '@/lib/integrations/oauth/flow'
import { deleteOAuthConnection } from '@/lib/integrations/oauth/connections'
import { requireCompanyIntegrationActor, integrationJson } from '@/lib/integrations/oauth/http'
import { isFieldEncryptionConfigured } from '@/lib/security/field-encryption'

export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ provider: string }> }

export async function POST(request: NextRequest, { params }: RouteContext) {
  const { provider: rawProvider } = await params
  if (!isOAuthProviderId(rawProvider)) return integrationJson({ error: 'Unsupported OAuth provider' }, 404)

  const auth = await requireCompanyIntegrationActor(request, { requireAdmin: true })
  if (auth.error) return auth.error

  const provider = rawProvider
  const runtime = getOAuthProviderRuntime(provider)
  if (!runtime) {
    return integrationJson({
      error: `${provider} is not configured for this ALO Labs deployment yet.`,
      code: 'provider_not_configured',
      remediation: 'An ALO Labs administrator must finish the one-time provider app setup and add the server-side client credentials.',
    }, 503)
  }
  if (!isFieldEncryptionConfigured()) {
    return integrationJson({
      error: 'Secure integration storage is unavailable.',
      code: 'encryption_unavailable',
      remediation: 'Configure the deployment encryption key before connecting provider accounts.',
    }, 503)
  }

  const baseUrl = resolveOAuthBaseUrl(request.nextUrl.origin)
  if (!baseUrl) {
    return integrationJson({
      error: 'The canonical HTTPS application URL is not configured.',
      code: 'callback_origin_unavailable',
      remediation: 'Set NEXT_PUBLIC_APP_URL to the public HTTPS origin, then register the callback shown in Connected Services.',
    }, 503)
  }

  const rate = await checkLimit(`company-oauth-start:${auth.actor.companyId}:${auth.actor.userId}:${provider}`, 5, 60_000)
  if (!rate.allowed) {
    return integrationJson({ error: 'Too many OAuth connection attempts. Try again shortly.', code: 'rate_limited' }, 429)
  }

  const material = createIntegrationFlowMaterial()
  const redirectUri = oauthRedirectUri(baseUrl)
  let sealed: string
  try {
    sealed = sealPendingOAuthState({
      provider,
      companyId: auth.actor.companyId,
      userId: auth.actor.userId,
      redirectUri,
      codeVerifier: material.codeVerifier,
      browserNonceHash: material.browserNonceHash,
      expiresAt: material.expiresAt,
    })
  } catch {
    return integrationJson({ error: 'Secure state storage is unavailable.', code: 'encryption_unavailable' }, 503)
  }

  try {
    await db.settings.deleteMany({
      where: {
        key: { startsWith: OAUTH_STATE_KEY_PREFIX },
        createdAt: { lt: new Date(Date.now() - OAUTH_STATE_TTL_MS) },
      },
    })
    await db.settings.create({
      data: {
        key: oauthStateSettingKey(material.state),
        value: sealed,
        type: 'encrypted-json',
      },
    })
  } catch {
    return integrationJson({ error: 'Could not start the secure provider connection flow.', code: 'state_storage_failed' }, 503)
  }

  const authorizationUrl = buildAuthorizationUrl({
    provider,
    clientId: runtime.clientId,
    redirectUri,
    state: material.state,
    codeChallenge: material.codeChallenge,
  })
  const response = NextResponse.json({ authorizationUrl, provider }, {
    headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  })
  response.cookies.set(oauthBrowserCookieName(material.state), material.browserNonce, {
    httpOnly: true,
    secure: baseUrl.startsWith('https:'),
    sameSite: 'lax',
    path: OAUTH_CALLBACK_PATH,
    maxAge: Math.floor(OAUTH_STATE_TTL_MS / 1000),
  })
  return response
}

export async function DELETE(request: NextRequest, { params }: RouteContext) {
  const { provider: rawProvider } = await params
  if (!isOAuthProviderId(rawProvider)) return integrationJson({ error: 'Unsupported OAuth provider' }, 404)

  const auth = await requireCompanyIntegrationActor(request, { requireAdmin: true })
  if (auth.error) return auth.error

  try {
    const result = await deleteOAuthConnection({
      companyId: auth.actor.companyId,
      userId: auth.actor.userId,
      provider: rawProvider,
    })
    if (!result.deleted) return integrationJson({ error: 'No connection was found for this provider.' }, 404)
    return integrationJson({
      disconnected: true,
      providerAuthorization: result.providerAuthorization,
      message: result.message,
    })
  } catch {
    return integrationJson({ error: 'Could not disconnect this provider for the selected company.' }, 500)
  }
}
