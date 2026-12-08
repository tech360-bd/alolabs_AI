import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { readOAuthTokenBundle } from '@/lib/integrations/oauth/connections'
import {
  buildAuthorizationUrl,
  createOAuthMaterial,
  normalizeSlackWebhookUrl,
  oauthRedirectUri,
  openOAuthTokenBundle,
  openPendingOAuthState,
  resolveOAuthBaseUrl,
  sealOAuthTokenBundle,
  sealPendingOAuthState,
  type OAuthTokenBundle,
} from '@/lib/integrations/oauth/flow'

const ENV_KEYS = [
  'ENCRYPTION_KEY',
  'ENCRYPTION_KEYS',
  'ENCRYPTION_KEY_ACTIVE',
  'ENCRYPTION_KEY_PREVIOUS',
  'APP_SECRET',
  'NEXT_PUBLIC_APP_URL',
  'ALO_OAUTH_GITHUB_CLIENT_ID',
  'ALO_OAUTH_GITHUB_CLIENT_SECRET',
] as const
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test')
  process.env.ENCRYPTION_KEY = 'oauth-flow-test-encryption-key-which-is-long-enough-0123456789'
  delete process.env.ENCRYPTION_KEYS
  delete process.env.ENCRYPTION_KEY_ACTIVE
  delete process.env.ENCRYPTION_KEY_PREVIOUS
  delete process.env.APP_SECRET
  delete process.env.ALO_OAUTH_GITHUB_CLIENT_ID
  delete process.env.ALO_OAUTH_GITHUB_CLIENT_SECRET
})

afterAll(() => {
  vi.unstubAllEnvs()
  for (const key of ENV_KEYS) {
    const value = savedEnv[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('company integration OAuth flow', () => {
  it('creates a high-entropy state and S256 PKCE challenge', () => {
    const material = createOAuthMaterial()
    expect(material.state).toMatch(/^[A-Za-z0-9_-]{40,50}$/)
    expect(material.codeVerifier).not.toBe(material.state)
    // lgtm[js/insufficient-password-hash] The PKCE verifier and nonce are high-entropy CSPRNG tokens, not passwords; PKCE requires SHA-256.
    expect(material.codeChallenge).toBe(createHash('sha256').update(material.codeVerifier).digest('base64url'))
    // lgtm[js/insufficient-password-hash] This assertion verifies the expected digest of a high-entropy OAuth nonce, not a password hash.
    expect(material.browserNonceHash).toBe(createHash('sha256').update(material.browserNonce).digest('hex'))
    expect(material.expiresAt).toBeGreaterThan(Date.now())
  })

  it('uses fixed provider endpoints, least-privilege scopes and PKCE where supported', () => {
    const material = createOAuthMaterial()
    const redirectUri = oauthRedirectUri('https://app.example.test/')
    const github = new URL(buildAuthorizationUrl({
      provider: 'github',
      clientId: 'github-client-id',
      redirectUri,
      state: material.state,
      codeChallenge: material.codeChallenge,
    }))
    expect(github.origin).toBe('https://github.com')
    expect(github.pathname).toBe('/login/oauth/authorize')
    expect(github.searchParams.get('scope')).toBe('read:user')
    expect(github.searchParams.get('redirect_uri')).toBe(redirectUri)
    expect(github.searchParams.get('code_challenge_method')).toBe('S256')
    expect(github.searchParams.get('code_challenge')).toBe(material.codeChallenge)

    const slack = new URL(buildAuthorizationUrl({
      provider: 'slack',
      clientId: 'slack-client-id',
      redirectUri,
      state: material.state,
      codeChallenge: material.codeChallenge,
    }))
    expect(slack.origin).toBe('https://slack.com')
    expect(slack.searchParams.get('scope')).toBe('incoming-webhook')
    expect(slack.searchParams.has('code_challenge')).toBe(false)

    const google = new URL(buildAuthorizationUrl({
      provider: 'google',
      clientId: 'google-client-id',
      redirectUri,
      state: material.state,
      codeChallenge: material.codeChallenge,
    }))
    expect(google.searchParams.get('scope')).toBe('openid email profile')
    expect(google.searchParams.get('access_type')).toBe('offline')
    expect(google.searchParams.get('include_granted_scopes')).toBe('false')
  })

  it('binds a development/preview OAuth callback to the actual request origin', () => {
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3011'
    expect(resolveOAuthBaseUrl('https://3011-preview-sandbox.e2b.app')).toBe('https://3011-preview-sandbox.e2b.app')
    expect(resolveOAuthBaseUrl('http://localhost:3011')).toBe('http://localhost:3011')
  })

  it('encrypts one-use pending state and OAuth token bundles at rest', () => {
    const material = createOAuthMaterial()
    const pending = {
      provider: 'github' as const,
      companyId: 'company-private-123',
      userId: 'user-private-456',
      redirectUri: 'https://app.example.test/api/company/integrations/oauth/callback',
      codeVerifier: material.codeVerifier,
      browserNonceHash: material.browserNonceHash,
      expiresAt: material.expiresAt,
    }
    const sealedState = sealPendingOAuthState(pending)
    expect(sealedState).not.toContain(pending.companyId)
    expect(sealedState).not.toContain(material.codeVerifier)
    expect(openPendingOAuthState(sealedState)).toEqual(pending)

    const bundle: OAuthTokenBundle = {
      version: 1,
      accessToken: 'provider-access-secret',
      refreshToken: 'provider-refresh-secret',
      tokenType: 'Bearer',
      expiresAt: '2030-01-01T00:00:00.000Z',
      scope: ['read:user'],
    }
    const encryptedBundle = sealOAuthTokenBundle(bundle)
    expect(encryptedBundle).not.toContain(bundle.accessToken)
    expect(encryptedBundle).not.toContain(bundle.refreshToken)
    expect(openOAuthTokenBundle(encryptedBundle)).toEqual(bundle)
  })

  it('loads an encrypted token bundle from IntegrationCredential storage exactly once', async () => {
    const bundle: OAuthTokenBundle = {
      version: 1,
      accessToken: 'stored-provider-access-secret',
      refreshToken: 'stored-provider-refresh-secret',
      tokenType: 'Bearer',
      expiresAt: null,
      scope: ['read:user'],
    }
    const encrypted = sealOAuthTokenBundle(bundle)
    await expect(readOAuthTokenBundle(encrypted)).resolves.toEqual(bundle)
    await expect(readOAuthTokenBundle('not-encrypted')).resolves.toBeNull()
  })

  it('only accepts Slack incoming-webhook URLs on the provider-owned HTTPS host', () => {
    const valid = 'https://hooks.slack.com/services/T1234567/B1234567/abcdef_1234567890'
    expect(normalizeSlackWebhookUrl(valid)).toBe(valid)
    expect(normalizeSlackWebhookUrl('http://hooks.slack.com/services/T1234567/B1234567/abcdef_1234567890')).toBeNull()
    expect(normalizeSlackWebhookUrl('https://hooks.slack.com.evil.test/services/T1234567/B1234567/abcdef_1234567890')).toBeNull()
    expect(normalizeSlackWebhookUrl(`${valid}?redirect=https://evil.test`)).toBeNull()
    expect(normalizeSlackWebhookUrl('https://attacker.example.test/services/T1234567/B1234567/abcdef_1234567890')).toBeNull()
  })
})
