import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getAuthUser } from '@/lib/api-auth'
import { FieldEncryptionError, isFieldEncryptionConfigured } from '@/lib/security/field-encryption'
import {
  exchangeOAuthCode,
  fetchOAuthIdentity,
  getOAuthProviderRuntime,
  isOAuthProviderId,
  normalizeSlackWebhookUrl,
  oauthBrowserCookieName,
  oauthRedirectUri,
  oauthStateSettingKey,
  openPendingOAuthState,
  OAUTH_CALLBACK_PATH,
  resolveOAuthBaseUrl,
  safeEqual,
  sha256,
  OAuthIntegrationError,
  type OAuthProviderId,
  type PendingOAuthState,
} from '@/lib/integrations/oauth/flow'
import { upsertOAuthConnection } from '@/lib/integrations/oauth/connections'

export const dynamic = 'force-dynamic'

function redirectToDashboard(
  baseUrl: string,
  result: 'connected' | 'failed' | 'reauth_required',
  provider?: OAuthProviderId,
  reason?: string,
  state?: string,
): NextResponse {
  const url = new URL('/dashboard', baseUrl)
  url.searchParams.set('view', 'connected-services')
  url.searchParams.set('integration_oauth', result)
  if (provider) url.searchParams.set('provider', provider)
  if (reason) url.searchParams.set('reason', reason)
  const response = NextResponse.redirect(url, 303)
  response.headers.set('cache-control', 'no-store')
  response.headers.set('referrer-policy', 'no-referrer')
  if (state) {
    response.cookies.set(oauthBrowserCookieName(state), '', {
      httpOnly: true,
      secure: baseUrl.startsWith('https:'),
      sameSite: 'lax',
      path: OAUTH_CALLBACK_PATH,
      maxAge: 0,
      expires: new Date(0),
    })
  }
  return response
}

function safeFailureCode(error: unknown): string {
  if (error instanceof FieldEncryptionError) return 'encryption_unavailable'
  if (!(error instanceof OAuthIntegrationError)) return 'connection_failed'
  switch (error.code) {
    case 'provider_denied': return 'provider_denied'
    case 'provider_not_configured': return 'provider_not_configured'
    case 'session_changed': return 'session_changed'
    case 'invalid_state': return 'invalid_state'
    case 'token_exchange_failed': return 'token_exchange_failed'
    case 'identity_check_failed': return 'identity_check_failed'
    case 'provider_unreachable': return 'provider_unreachable'
    case 'provider_response_invalid': return 'provider_response_invalid'
    case 'encryption_unavailable': return 'encryption_unavailable'
    default: return 'connection_failed'
  }
}

async function consumePendingState(state: string): Promise<PendingOAuthState | null> {
  const key = oauthStateSettingKey(state)
  const row = await db.settings.findUnique({ where: { key }, select: { key: true, value: true } })
  if (!row) return null
  const consumed = await db.settings.deleteMany({ where: { key, value: row.value } })
  if (consumed.count !== 1) return null
  try {
    const pending = openPendingOAuthState(row.value)
    if (pending.expiresAt <= Date.now()) return null
    return pending
  } catch {
    return null
  }
}

async function stillCompanyAdmin(state: PendingOAuthState, request: NextRequest): Promise<boolean> {
  const user = await getAuthUser(request)
  if (!user || user.userId !== state.userId) return false
  if (user.role === 'super_admin') return true
  const membership = await db.companyUser.findUnique({
    where: { companyId_userId: { companyId: state.companyId, userId: state.userId } },
    select: { role: true },
  })
  return membership?.role === 'owner' || membership?.role === 'admin'
}

export async function GET(request: NextRequest) {
  const baseUrl = resolveOAuthBaseUrl(request.nextUrl.origin)
  if (!baseUrl) {
    return NextResponse.json({ error: 'OAuth callback origin is not configured' }, {
      status: 503,
      headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
    })
  }

  const state = request.nextUrl.searchParams.get('state')
  if (!state || !/^[A-Za-z0-9_-]{40,50}$/.test(state)) {
    return redirectToDashboard(baseUrl, 'failed', undefined, 'invalid_state')
  }

  let pending: PendingOAuthState | null = null
  try {
    pending = await consumePendingState(state)
  } catch {
    return redirectToDashboard(baseUrl, 'failed', undefined, 'invalid_state', state)
  }
  if (!pending || !isOAuthProviderId(pending.provider)) {
    return redirectToDashboard(baseUrl, 'failed', undefined, 'invalid_state', state)
  }

  const provider = pending.provider
  const cookieName = oauthBrowserCookieName(state)
  const nonce = request.cookies.get(cookieName)?.value
  if (!nonce || !safeEqual(sha256(nonce), pending.browserNonceHash)) {
    return redirectToDashboard(baseUrl, 'failed', provider, 'invalid_state', state)
  }
  if (pending.redirectUri !== oauthRedirectUri(baseUrl)) {
    return redirectToDashboard(baseUrl, 'failed', provider, 'invalid_state', state)
  }

  let membershipAndSessionValid = false
  try {
    membershipAndSessionValid = await stillCompanyAdmin(pending, request)
  } catch {
    membershipAndSessionValid = false
  }
  if (!membershipAndSessionValid) {
    return redirectToDashboard(baseUrl, 'reauth_required', provider, 'session_changed', state)
  }

  if (request.nextUrl.searchParams.has('error')) {
    return redirectToDashboard(baseUrl, 'failed', provider, 'provider_denied', state)
  }
  const code = request.nextUrl.searchParams.get('code')
  if (!code || code.length > 2000) {
    return redirectToDashboard(baseUrl, 'failed', provider, 'token_exchange_failed', state)
  }

  const runtime = getOAuthProviderRuntime(provider)
  if (!runtime) {
    return redirectToDashboard(baseUrl, 'failed', provider, 'provider_not_configured', state)
  }
  if (!isFieldEncryptionConfigured()) {
    return redirectToDashboard(baseUrl, 'failed', provider, 'encryption_unavailable', state)
  }

  try {
    const bundle = await exchangeOAuthCode({
      provider,
      clientId: runtime.clientId,
      clientSecret: runtime.clientSecret,
      code,
      codeVerifier: pending.codeVerifier,
      redirectUri: pending.redirectUri,
    })
    if (provider === 'slack') {
      const webhookUrl = normalizeSlackWebhookUrl(bundle.webhookUrl)
      if (!webhookUrl || !bundle.scope.includes('incoming-webhook')) {
        return redirectToDashboard(baseUrl, 'failed', provider, 'provider_response_invalid', state)
      }
      bundle.webhookUrl = webhookUrl
    }
    const identity = await fetchOAuthIdentity(provider, bundle.accessToken)
    // Provider round-trips can take several seconds. Recheck the session and
    // current company-admin membership immediately before persisting credentials
    // so a role revocation during the OAuth callback cannot still bind a token.
    let mayPersistConnection = false
    try {
      mayPersistConnection = await stillCompanyAdmin(pending, request)
    } catch {
      mayPersistConnection = false
    }
    if (!mayPersistConnection) {
      return redirectToDashboard(baseUrl, 'reauth_required', provider, 'session_changed', state)
    }
    await upsertOAuthConnection({
      companyId: pending.companyId,
      userId: pending.userId,
      provider,
      identity,
      bundle,
    })
    return redirectToDashboard(baseUrl, 'connected', provider, undefined, state)
  } catch (error) {
    return redirectToDashboard(baseUrl, 'failed', provider, safeFailureCode(error), state)
  }
}
