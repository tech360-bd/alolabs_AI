// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createRealDb, seedCompany, type RealDb } from '../helpers/real-db'
import { DELETE as disconnectOAuth } from '@/app/api/company/integrations/oauth/[provider]/route'
import { POST as startOAuth } from '@/app/api/company/integrations/oauth/[provider]/route'
import { GET as oauthCallback } from '@/app/api/company/integrations/oauth/callback/route'
import { GET as listOAuthProviders } from '@/app/api/company/integrations/oauth/providers/route'
import {
  oauthBrowserCookieName,
  oauthStateSettingKey,
  openPendingOAuthState,
} from '@/lib/integrations/oauth/flow'

let real: RealDb
let companyId = ''
let userId = ''
let sessionToken = ''
const githubToken = 'provider-token-for-oauth-route-test'
const githubRefreshToken = 'provider-refresh-token-for-oauth-route-test'
let revokeAdminDuringIdentityLookup = false

const providerFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = input instanceof Request ? input.url : String(input)
  if (url === 'https://github.com/login/oauth/access_token') {
    expect(init?.method).toBe('POST')
    expect(String(init?.body)).toContain('code_verifier=')
    return Response.json({ access_token: githubToken, refresh_token: githubRefreshToken, token_type: 'bearer', scope: 'read:user' })
  }
  if (url === 'https://api.github.com/user') {
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${githubToken}`)
    if (revokeAdminDuringIdentityLookup) {
      revokeAdminDuringIdentityLookup = false
      await real.db.companyUser.update({
        where: { companyId_userId: { companyId, userId } },
        data: { role: 'member' },
      })
    }
    return Response.json({ id: 1842, login: 'oauth-user', name: 'OAuth Route User' })
  }
  if (url === 'https://api.github.com/applications/test-github-client/grant') {
    expect(init?.method).toBe('DELETE')
    expect(String(init?.body)).toContain(githubToken)
    return new Response(null, { status: 204 })
  }
  throw new Error(`Unexpected provider request in OAuth route test: ${url}`)
})

function sessionRequest(url: string, init: Omit<RequestInit, 'signal'> & { signal?: AbortSignal } = {}) {
  const headers = new Headers(init.headers)
  headers.set('authorization', `Bearer ${sessionToken}`)
  return new NextRequest(url, { ...init, headers })
}

beforeAll(async () => {
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('JWT_SECRET', 'oauth-route-test-jwt-secret-with-sufficient-entropy-0123456789')
  vi.stubEnv('ENCRYPTION_KEY', 'oauth-route-test-encryption-key-with-sufficient-entropy-0123456789')
  vi.stubEnv('NEXT_PUBLIC_APP_URL', '')
  vi.stubEnv('ALO_OAUTH_GITHUB_CLIENT_ID', 'test-github-client')
  vi.stubEnv('ALO_OAUTH_GITHUB_CLIENT_SECRET', 'test-github-client-secret')

  real = await createRealDb('company-oauth-routes')
  const company = await seedCompany(real.db, 'OAuth route tenant')
  companyId = company.id
  const user = await real.db.user.create({
    data: {
      email: 'oauth-route-admin@test.local',
      name: 'OAuth Route Admin',
      passwordHash: 'test-password-hash',
      role: 'admin',
      isActive: true,
    },
  })
  userId = user.id
  await real.db.companyUser.create({ data: { companyId, userId, role: 'owner' } })
  const { createSessionToken } = await import('@/lib/auth')
  sessionToken = await createSessionToken(user.id)
  vi.stubGlobal('fetch', providerFetch)
})

afterAll(async () => {
  await real?.cleanup()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('company OAuth start, callback, list, and disconnect routes', () => {
  it('runs a one-use, tenant-bound GitHub OAuth connection without exposing provider tokens', async () => {
    const listBefore = await listOAuthProviders(sessionRequest('http://localhost/api/company/integrations/oauth/providers'))
    expect(listBefore.status).toBe(200)
    const beforePayload = await listBefore.json()
    expect(beforePayload.providers).toHaveLength(4)
    expect(beforePayload.providers.find((provider: { id: string }) => provider.id === 'github')).toMatchObject({
      configured: true,
      connection: null,
    })

    const startResponse = await startOAuth(
      sessionRequest('http://localhost/api/company/integrations/oauth/github', { method: 'POST' }),
      { params: Promise.resolve({ provider: 'github' }) },
    )
    expect(startResponse.status).toBe(200)
    const startPayload = await startResponse.json() as { authorizationUrl: string; provider: string }
    expect(startPayload.provider).toBe('github')
    const authorization = new URL(startPayload.authorizationUrl)
    expect(authorization.origin).toBe('https://github.com')
    expect(authorization.searchParams.get('redirect_uri')).toBe('http://localhost/api/company/integrations/oauth/callback')
    expect(authorization.searchParams.get('scope')).toBe('read:user')
    expect(authorization.searchParams.get('code_challenge_method')).toBe('S256')

    const state = authorization.searchParams.get('state')
    expect(state).toBeTruthy()
    const stateRow = await real.db.settings.findUnique({ where: { key: oauthStateSettingKey(state!) } })
    expect(stateRow).not.toBeNull()
    expect(stateRow?.value).not.toContain(state!)
    const pending = openPendingOAuthState(stateRow!.value)
    expect(pending).toMatchObject({ provider: 'github', companyId, redirectUri: 'http://localhost/api/company/integrations/oauth/callback' })
    const cookieName = oauthBrowserCookieName(state!)
    const nonceCookie = startResponse.cookies.get(cookieName)
    expect(nonceCookie).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/api/company/integrations/oauth/callback' })
    expect(nonceCookie?.value).toBeTruthy()

    const callbackResponse = await oauthCallback(sessionRequest(
      `http://localhost/api/company/integrations/oauth/callback?state=${encodeURIComponent(state!)}&code=provider-auth-code`,
      { headers: { cookie: `${cookieName}=${nonceCookie!.value}` } },
    ))
    expect(callbackResponse.status).toBe(303)
    expect(callbackResponse.headers.get('location')).toContain('/dashboard?view=connected-services&integration_oauth=connected&provider=github')
    expect(await real.db.settings.findUnique({ where: { key: oauthStateSettingKey(state!) } })).toBeNull()
    expect(providerFetch).toHaveBeenCalledTimes(2)

    const listAfter = await listOAuthProviders(sessionRequest('http://localhost/api/company/integrations/oauth/providers'))
    expect(listAfter.status).toBe(200)
    const afterPayload = await listAfter.json()
    const github = afterPayload.providers.find((provider: { id: string }) => provider.id === 'github')
    expect(github.connection).toMatchObject({
      provider: 'github',
      displayName: 'OAuth Route User',
      accountHint: '@oauth-user',
      scopes: ['read:user'],
      status: 'connected',
    })
    expect(JSON.stringify(github)).not.toContain(githubToken)
    expect(JSON.stringify(github)).not.toContain(githubRefreshToken)

    const duplicateCallback = await oauthCallback(sessionRequest(
      `http://localhost/api/company/integrations/oauth/callback?state=${encodeURIComponent(state!)}&code=provider-auth-code`,
      { headers: { cookie: `${cookieName}=${nonceCookie!.value}` } },
    ))
    expect(duplicateCallback.headers.get('location')).toContain('integration_oauth=failed')
    expect(providerFetch).toHaveBeenCalledTimes(2)

    const disconnectResponse = await disconnectOAuth(
      sessionRequest('http://localhost/api/company/integrations/oauth/github', { method: 'DELETE' }),
      { params: Promise.resolve({ provider: 'github' }) },
    )
    expect(disconnectResponse.status).toBe(200)
    expect(await disconnectResponse.json()).toMatchObject({
      disconnected: true,
      providerAuthorization: 'revoked',
    })
    expect(providerFetch).toHaveBeenCalledTimes(3)

    const listAfterDisconnect = await listOAuthProviders(sessionRequest('http://localhost/api/company/integrations/oauth/providers'))
    const disconnectedPayload = await listAfterDisconnect.json()
    expect(disconnectedPayload.providers.find((provider: { id: string }) => provider.id === 'github')?.connection).toBeNull()
  })

  it('rechecks current company-admin membership after provider identity lookup before persisting', async () => {
    const membershipWhere = { companyId_userId: { companyId, userId } }
    await real.db.companyUser.update({ where: membershipWhere, data: { role: 'owner' } })

    const startResponse = await startOAuth(
      sessionRequest('http://localhost/api/company/integrations/oauth/github', { method: 'POST' }),
      { params: Promise.resolve({ provider: 'github' }) },
    )
    expect(startResponse.status).toBe(200)
    const startPayload = await startResponse.json() as { authorizationUrl: string }
    const authorization = new URL(startPayload.authorizationUrl)
    const state = authorization.searchParams.get('state')
    expect(state).toBeTruthy()
    const cookieName = oauthBrowserCookieName(state!)
    const nonceCookie = startResponse.cookies.get(cookieName)
    expect(nonceCookie?.value).toBeTruthy()

    providerFetch.mockClear()
    revokeAdminDuringIdentityLookup = true
    try {
      const callbackResponse = await oauthCallback(sessionRequest(
        `http://localhost/api/company/integrations/oauth/callback?state=${encodeURIComponent(state!)}&code=provider-auth-code`,
        { headers: { cookie: `${cookieName}=${nonceCookie!.value}` } },
      ))
      expect(callbackResponse.status).toBe(303)
      expect(callbackResponse.headers.get('location')).toContain('integration_oauth=reauth_required')
      expect(callbackResponse.headers.get('location')).toContain('reason=session_changed')
      expect(providerFetch).toHaveBeenCalledTimes(2)
      expect(await real.db.integrationCredential.findFirst({
        where: { companyId, integrationType: 'oauth.github' },
      })).toBeNull()
      expect(await real.db.settings.findUnique({ where: { key: oauthStateSettingKey(state!) } })).toBeNull()
    } finally {
      revokeAdminDuringIdentityLookup = false
      await real.db.companyUser.update({ where: membershipWhere, data: { role: 'owner' } })
    }
  })
})
