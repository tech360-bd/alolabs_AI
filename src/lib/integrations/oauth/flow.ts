import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { decryptField, encryptField, fingerprint, isFieldEncryptionConfigured } from '@/lib/security/field-encryption'

export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000
export const OAUTH_STATE_KEY_PREFIX = 'integration_oauth_state:'
export const OAUTH_CALLBACK_PATH = '/api/company/integrations/oauth/callback'
export const OAUTH_TOKEN_BUNDLE_VERSION = 1

export const OAUTH_PROVIDER_IDS = ['github', 'slack', 'google', 'microsoft'] as const
export type OAuthProviderId = (typeof OAUTH_PROVIDER_IDS)[number]

type ManualSetupStep = { title: string; detail: string; url: string }

type ProviderDefinition = {
  id: OAuthProviderId
  name: string
  category: string
  description: string
  clientIdEnv: string
  clientSecretEnv: string
  authorizationUrl: string
  tokenUrl: string
  scopes: string[]
  usesPkce: boolean
  dashboardUrl: string
  documentationUrl: string
  capabilities: string[]
  manualSetup: ManualSetupStep[]
}

type ProviderIdentity = {
  subjectId: string
  displayName: string
  accountHint?: string
  webhookUrl?: string
  webhookChannel?: string
}

export type OAuthTokenBundle = {
  version: typeof OAUTH_TOKEN_BUNDLE_VERSION
  accessToken: string
  refreshToken: string | null
  tokenType: string
  expiresAt: string | null
  scope: string[]
  /** Slack incoming webhook URL is a secret and is kept inside this encrypted bundle. */
  webhookUrl?: string
  webhookChannel?: string
}

export type OAuthConnectionSettings = {
  version: 1
  provider: OAuthProviderId
  subjectId: string
  displayName: string
  accountHint: string | null
  scopes: string[]
  connectedAt: string
  expiresAt: string | null
  webhookReady: boolean
  webhookChannel: string | null
}

export type PendingOAuthState = {
  provider: OAuthProviderId
  companyId: string
  userId: string
  redirectUri: string
  codeVerifier: string
  browserNonceHash: string
  expiresAt: number
}

export class OAuthIntegrationError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message)
    this.name = 'OAuthIntegrationError'
  }
}

const PROVIDERS: Record<OAuthProviderId, ProviderDefinition> = {
  github: {
    id: 'github',
    name: 'GitHub',
    category: 'Developer tools',
    description: 'Connect a GitHub account with read-only profile access. Repository permissions are not requested.',
    clientIdEnv: 'ALO_OAUTH_GITHUB_CLIENT_ID',
    clientSecretEnv: 'ALO_OAUTH_GITHUB_CLIENT_SECRET',
    authorizationUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    scopes: ['read:user'],
    usesPkce: true,
    dashboardUrl: 'https://github.com/settings/applications/new',
    documentationUrl: 'https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps',
    capabilities: ['Account connection', 'Read basic profile', 'PKCE-protected authorization'],
    manualSetup: [
      {
        title: 'Register one ALO Labs OAuth app',
        detail: 'Create the shared ALO Labs OAuth App once, set its homepage, and register the callback URL shown here. Enable expiring user tokens where available. Do not create an app or copy a key for every customer.',
        url: 'https://github.com/settings/applications/new',
      },
      {
        title: 'Store the shared app credentials on the server',
        detail: 'Put ALO_OAUTH_GITHUB_CLIENT_ID and ALO_OAUTH_GITHUB_CLIENT_SECRET in the deployment secret manager. Never paste them into a tenant connection form or browser.',
        url: 'https://github.com/settings/developers',
      },
    ],
  },
  slack: {
    id: 'slack',
    name: 'Slack',
    category: 'Messaging',
    description: 'Connect a Slack workspace and provision a channel-specific incoming webhook during OAuth consent.',
    clientIdEnv: 'ALO_OAUTH_SLACK_CLIENT_ID',
    clientSecretEnv: 'ALO_OAUTH_SLACK_CLIENT_SECRET',
    authorizationUrl: 'https://slack.com/oauth/v2/authorize',
    tokenUrl: 'https://slack.com/api/oauth.v2.access',
    scopes: ['incoming-webhook'],
    usesPkce: false,
    dashboardUrl: 'https://api.slack.com/apps',
    documentationUrl: 'https://api.slack.com/authentication/oauth-v2',
    capabilities: ['Account connection', 'Choose a destination channel at consent', 'Provision incoming webhook automatically'],
    manualSetup: [
      {
        title: 'Create one shared Slack app',
        detail: 'Create the ALO Labs app once, add the callback URL shown here, enable Incoming Webhooks, and configure the incoming-webhook bot scope. These are platform-owner setup steps; each workspace owner only authorizes the app.',
        url: 'https://api.slack.com/apps',
      },
      {
        title: 'Store the shared app credentials on the server',
        detail: 'Put ALO_OAUTH_SLACK_CLIENT_ID and ALO_OAUTH_SLACK_CLIENT_SECRET in the deployment secret manager. Slack returns the selected channel webhook as part of OAuth; ALO stores that URL encrypted.',
        url: 'https://api.slack.com/apps',
      },
    ],
  },
  google: {
    id: 'google',
    name: 'Google account',
    category: 'Identity',
    description: 'Connect a Google account for OpenID profile identity only. Gmail, Drive, Calendar, and other data scopes are not requested.',
    clientIdEnv: 'ALO_OAUTH_GOOGLE_CLIENT_ID',
    clientSecretEnv: 'ALO_OAUTH_GOOGLE_CLIENT_SECRET',
    authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scopes: ['openid', 'email', 'profile'],
    usesPkce: true,
    dashboardUrl: 'https://console.cloud.google.com/auth/clients',
    documentationUrl: 'https://developers.google.com/identity/protocols/oauth2/web-server',
    capabilities: ['Account connection', 'OpenID profile identity', 'Offline token refresh when granted'],
    manualSetup: [
      {
        title: 'Create the Google OAuth client once',
        detail: 'In the ALO Labs Cloud project, configure the OAuth consent screen and create a Web application client. Add the callback URL shown here as an authorized redirect URI. Google requires an exact HTTPS match.',
        url: 'https://console.cloud.google.com/auth/clients',
      },
      {
        title: 'Complete any Google verification that applies',
        detail: 'Google controls consent-screen publishing and verification. Add the required branding/authorized domains and complete provider review if Google requires it for the production app or requested scopes.',
        url: 'https://console.cloud.google.com/auth/branding',
      },
      {
        title: 'Store the shared client credentials on the server',
        detail: 'Put ALO_OAUTH_GOOGLE_CLIENT_ID and ALO_OAUTH_GOOGLE_CLIENT_SECRET in the deployment secret manager. Customer accounts do not enter Google client secrets or redirect URLs.',
        url: 'https://console.cloud.google.com/auth/clients',
      },
    ],
  },
  microsoft: {
    id: 'microsoft',
    name: 'Microsoft account',
    category: 'Identity',
    description: 'Connect a Microsoft identity using OpenID profile scopes only. Mail, files, calendars, and directory access are not requested.',
    clientIdEnv: 'ALO_OAUTH_MICROSOFT_CLIENT_ID',
    clientSecretEnv: 'ALO_OAUTH_MICROSOFT_CLIENT_SECRET',
    authorizationUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scopes: ['openid', 'profile', 'email', 'offline_access'],
    usesPkce: true,
    dashboardUrl: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
    documentationUrl: 'https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app',
    capabilities: ['Account connection', 'OpenID profile identity', 'Offline token refresh when granted'],
    manualSetup: [
      {
        title: 'Register one multitenant Entra application',
        detail: 'Create the ALO Labs app registration once, choose the supported account types needed for the service, add the callback URL shown here as a Web redirect URI, and create a certificate or client secret.',
        url: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
      },
      {
        title: 'Approve organization consent when required',
        detail: 'A tenant administrator must grant consent if Microsoft Entra policy or the selected account type requires it. The current connector requests OpenID profile scopes only, not Microsoft 365 data permissions.',
        url: 'https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/grant-admin-consent',
      },
      {
        title: 'Store the shared app credentials on the server',
        detail: 'Put ALO_OAUTH_MICROSOFT_CLIENT_ID and ALO_OAUTH_MICROSOFT_CLIENT_SECRET in the deployment secret manager. Do not put a client secret in a browser or customer tenant form.',
        url: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
      },
    ],
  },
}

export function isOAuthProviderId(value: string): value is OAuthProviderId {
  return (OAUTH_PROVIDER_IDS as readonly string[]).includes(value)
}

export function sha256(value: string): string {
  // lgtm[js/insufficient-password-hash] OAuth state and nonces are 256-bit CSPRNG tokens, not human passwords; a fast digest is appropriate for lookup keys.
  return createHash('sha256').update(value).digest('hex')
}

export function oauthStateSettingKey(state: string): string {
  return `${OAUTH_STATE_KEY_PREFIX}${sha256(state)}`
}

export function oauthBrowserCookieName(state: string): string {
  return `alo-int-oauth-${sha256(state).slice(0, 20)}`
}

export function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b)
}

export function oauthRedirectUri(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${OAUTH_CALLBACK_PATH}`
}

export function resolveOAuthBaseUrl(requestOrigin: string): string | null {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, '')
  // Production must use the operator-configured canonical origin. During local
  // development and hosted previews, bind OAuth to the request's actual public
  // origin so the browser cookie and provider callback stay on the same host.
  const requestCandidate = requestOrigin.trim().replace(/\/+$/, '')
  const baseUrl = process.env.NODE_ENV === 'production' ? configured : requestCandidate || configured
  if (!baseUrl) return null
  try {
    const url = new URL(baseUrl)
    if (url.username || url.password || url.search || url.hash) return null
    if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') return null
    if (url.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && url.hostname === 'localhost')) return null
    return url.origin
  } catch {
    return null
  }
}

function clientCredentials(provider: ProviderDefinition): { clientId: string; clientSecret: string } | null {
  const clientId = process.env[provider.clientIdEnv]?.trim()
  const clientSecret = process.env[provider.clientSecretEnv]?.trim()
  return clientId && clientSecret ? { clientId, clientSecret } : null
}

export function getOAuthProviderRuntime(providerId: OAuthProviderId): {
  definition: ProviderDefinition
  clientId: string
  clientSecret: string
} | null {
  const definition = PROVIDERS[providerId]
  const credentials = clientCredentials(definition)
  if (!credentials) return null
  return { definition, ...credentials }
}

export function getOAuthProviderCatalog(callbackUri: string | null) {
  return OAUTH_PROVIDER_IDS.map((providerId) => {
    const definition = PROVIDERS[providerId]
    const configured = Boolean(
      callbackUri &&
      getOAuthProviderRuntime(providerId) &&
      isFieldEncryptionConfigured(),
    )
    return {
      id: definition.id,
      name: definition.name,
      category: definition.category,
      description: definition.description,
      scopes: [...definition.scopes],
      capabilities: [...definition.capabilities],
      configured,
      requiresOneTimeOwnerSetup: true,
      callbackUri,
      dashboardUrl: definition.dashboardUrl,
      documentationUrl: definition.documentationUrl,
      authorizationHost: authorizationHost(providerId),
      manualSetup: definition.manualSetup.map((step) => ({ ...step })),
      webhookProvisioning: providerId === 'slack'
        ? 'created-by-provider-during-oauth-and-stored-encrypted'
        : 'not-automated-by-this-connector',
    }
  })
}

export function buildAuthorizationUrl(params: {
  provider: OAuthProviderId
  clientId: string
  redirectUri: string
  state: string
  codeChallenge: string
}): string {
  const definition = PROVIDERS[params.provider]
  const url = new URL(definition.authorizationUrl)
  url.searchParams.set('client_id', params.clientId)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('redirect_uri', params.redirectUri)
  url.searchParams.set('scope', definition.scopes.join(' '))
  url.searchParams.set('state', params.state)
  if (definition.usesPkce) {
    url.searchParams.set('code_challenge_method', 'S256')
    url.searchParams.set('code_challenge', params.codeChallenge)
  }
  if (params.provider === 'google') {
    url.searchParams.set('access_type', 'offline')
    url.searchParams.set('include_granted_scopes', 'false')
  }
  return url.href
}

export function createOAuthMaterial() {
  const state = randomBytes(32).toString('base64url')
  const codeVerifier = randomBytes(32).toString('base64url')
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
  const browserNonce = randomBytes(32).toString('base64url')
  return {
    state,
    codeVerifier,
    codeChallenge,
    browserNonce,
    browserNonceHash: sha256(browserNonce),
    expiresAt: Date.now() + OAUTH_STATE_TTL_MS,
  }
}

export function sealPendingOAuthState(state: PendingOAuthState): string {
  if (!isFieldEncryptionConfigured()) {
    throw new OAuthIntegrationError('Secure token storage is not configured.', 'encryption_unavailable')
  }
  return encryptField(JSON.stringify(state))
}

export function openPendingOAuthState(value: string): PendingOAuthState {
  try {
    const parsed = JSON.parse(decryptField(value)) as Partial<PendingOAuthState>
    if (
      !parsed ||
      !isOAuthProviderId(String(parsed.provider ?? '')) ||
      typeof parsed.companyId !== 'string' || !parsed.companyId ||
      typeof parsed.userId !== 'string' || !parsed.userId ||
      typeof parsed.redirectUri !== 'string' ||
      typeof parsed.codeVerifier !== 'string' ||
      typeof parsed.browserNonceHash !== 'string' ||
      typeof parsed.expiresAt !== 'number'
    ) {
      throw new Error('invalid state')
    }
    return parsed as PendingOAuthState
  } catch {
    throw new OAuthIntegrationError('The connection request is invalid or expired.', 'invalid_state')
  }
}

export function sealOAuthTokenBundle(bundle: OAuthTokenBundle): string {
  if (!isFieldEncryptionConfigured()) {
    throw new OAuthIntegrationError('Secure token storage is not configured.', 'encryption_unavailable')
  }
  return encryptField(JSON.stringify(bundle))
}

export function openOAuthTokenBundle(value: string): OAuthTokenBundle {
  try {
    const parsed = JSON.parse(decryptField(value)) as Partial<OAuthTokenBundle>
    if (
      parsed.version !== OAUTH_TOKEN_BUNDLE_VERSION ||
      typeof parsed.accessToken !== 'string' ||
      !parsed.accessToken ||
      (parsed.refreshToken !== null && typeof parsed.refreshToken !== 'string') ||
      !Array.isArray(parsed.scope) || parsed.scope.some((scope) => typeof scope !== 'string')
    ) {
      throw new Error('invalid token bundle')
    }
    return parsed as OAuthTokenBundle
  } catch {
    throw new OAuthIntegrationError('The stored provider credential cannot be decrypted.', 'credential_unavailable')
  }
}

function responseSizeAllowed(response: Response, text: string, maxBytes: number): void {
  const declared = Number(response.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new OAuthIntegrationError('The provider response was too large.', 'provider_response_invalid')
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new OAuthIntegrationError('The provider response was too large.', 'provider_response_invalid')
  }
}

async function readCappedJson(response: Response, label: string, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  if (!response.body) throw new OAuthIntegrationError(`${label} returned an empty response.`, 'provider_response_invalid')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        try { await reader.cancel() } catch { /* response already discarded */ }
        throw new OAuthIntegrationError(`${label} returned an oversized response.`, 'provider_response_invalid')
      }
      chunks.push(value)
    }
  } finally {
    try { reader.releaseLock() } catch { /* canceled reader */ }
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
  responseSizeAllowed(response, text, maxBytes)
  let value: unknown
  try { value = JSON.parse(text) as unknown } catch {
    throw new OAuthIntegrationError(`${label} returned invalid JSON.`, 'provider_response_invalid')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new OAuthIntegrationError(`${label} returned an unexpected response.`, 'provider_response_invalid')
  }
  return value as Record<string, unknown>
}

function tokenExpiry(expiresIn: unknown): string | null {
  const seconds = typeof expiresIn === 'number' && Number.isFinite(expiresIn) ? expiresIn : Number(expiresIn)
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 60 * 60 * 24 * 365) return null
  return new Date(Date.now() + seconds * 1000).toISOString()
}

function normalizedScopes(raw: unknown, fallback: string[], provider: OAuthProviderId): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [...fallback]
  const separator = provider === 'slack' ? /[ ,]+/ : /\s+/
  return Array.from(new Set(raw.split(separator).map((scope) => scope.trim()).filter(Boolean)))
}

function stringField(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

async function providerFetch(url: string, init: RequestInit): Promise<Response> {
  let response: Response
  try {
    response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10_000) })
  } catch {
    throw new OAuthIntegrationError('Could not reach the identity provider.', 'provider_unreachable')
  }
  return response
}

export async function exchangeOAuthCode(params: {
  provider: OAuthProviderId
  clientId: string
  clientSecret: string
  code: string
  codeVerifier: string
  redirectUri: string
}): Promise<OAuthTokenBundle> {
  const definition = PROVIDERS[params.provider]
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    client_id: params.clientId,
    client_secret: params.clientSecret,
    redirect_uri: params.redirectUri,
  })
  if (definition.usesPkce) body.set('code_verifier', params.codeVerifier)

  const response = await providerFetch(definition.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: body.toString(),
  })
  if (!response.ok) {
    throw new OAuthIntegrationError('The provider could not exchange the authorization code.', 'token_exchange_failed')
  }
  const data = await readCappedJson(response, 'The token endpoint')
  if (typeof data.error === 'string') {
    throw new OAuthIntegrationError('The provider rejected the authorization code.', 'token_exchange_failed')
  }

  let accessToken = stringField(data.access_token)
  let refreshToken = stringField(data.refresh_token)
  if (params.provider === 'slack' && !accessToken) {
    const authedUser = data.authed_user && typeof data.authed_user === 'object'
      ? data.authed_user as Record<string, unknown>
      : null
    accessToken = stringField(authedUser?.access_token)
    refreshToken = stringField(authedUser?.refresh_token) ?? refreshToken
  }
  if (data.ok === false || !accessToken) {
    throw new OAuthIntegrationError('The provider did not return a usable access token.', 'token_exchange_failed')
  }

  const scopes = normalizedScopes(data.scope, definition.scopes, params.provider)
  const incomingWebhook = data.incoming_webhook && typeof data.incoming_webhook === 'object'
    ? data.incoming_webhook as Record<string, unknown>
    : null
  const webhookUrl = stringField(incomingWebhook?.url)
  const webhookChannel = stringField(incomingWebhook?.channel)
  const expiresAt = tokenExpiry(data.expires_in)

  return {
    version: OAUTH_TOKEN_BUNDLE_VERSION,
    accessToken,
    refreshToken,
    tokenType: stringField(data.token_type) ?? 'Bearer',
    expiresAt,
    scope: scopes,
    ...(params.provider === 'slack' && webhookUrl ? { webhookUrl } : {}),
    ...(params.provider === 'slack' && webhookChannel ? { webhookChannel } : {}),
  }
}

export async function fetchOAuthIdentity(
  provider: OAuthProviderId,
  accessToken: string,
): Promise<ProviderIdentity> {
  let url: string
  let headers: HeadersInit = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }
  if (provider === 'github') {
    url = 'https://api.github.com/user'
    headers = { ...headers, 'X-GitHub-Api-Version': '2022-11-28' }
  } else if (provider === 'slack') {
    url = 'https://slack.com/api/auth.test'
  } else if (provider === 'google') {
    url = 'https://openidconnect.googleapis.com/v1/userinfo'
  } else {
    url = 'https://graph.microsoft.com/oidc/userinfo'
  }

  const response = await providerFetch(url, { method: 'GET', headers })
  if (!response.ok) throw new OAuthIntegrationError('The provider could not verify this account.', 'identity_check_failed')
  const data = await readCappedJson(response, 'The account profile endpoint')
  if (data.ok === false || typeof data.error === 'string') {
    throw new OAuthIntegrationError('The provider could not verify this account.', 'identity_check_failed')
  }

  if (provider === 'github') {
    const subjectId = data.id === undefined || data.id === null ? '' : String(data.id)
    const login = stringField(data.login)
    if (!subjectId || !login) throw new OAuthIntegrationError('The provider returned an incomplete account profile.', 'identity_check_failed')
    return {
      subjectId,
      displayName: stringField(data.name) ?? login,
      accountHint: `@${login}`,
    }
  }
  if (provider === 'slack') {
    const teamId = stringField(data.team_id)
    const userId = stringField(data.user_id)
    if (!teamId || !userId) throw new OAuthIntegrationError('The provider returned an incomplete account profile.', 'identity_check_failed')
    const teamName = stringField(data.team) ?? 'Slack workspace'
    const userName = stringField(data.user) ?? userId
    return {
      subjectId: `${teamId}:${userId}`,
      displayName: teamName,
      accountHint: userName,
    }
  }

  const subjectId = stringField(data.sub)
  if (!subjectId) throw new OAuthIntegrationError('The provider returned an incomplete account profile.', 'identity_check_failed')
  const email = stringField(data.email)
  return {
    subjectId,
    displayName: stringField(data.name) ?? email ?? 'Connected account',
    ...(email ? { accountHint: email } : {}),
  }
}

export async function refreshOAuthTokenBundle(params: {
  provider: OAuthProviderId
  clientId: string
  clientSecret: string
  bundle: OAuthTokenBundle
}): Promise<OAuthTokenBundle> {
  const currentExpiry = params.bundle.expiresAt ? Date.parse(params.bundle.expiresAt) : Number.POSITIVE_INFINITY
  if (!params.bundle.refreshToken || currentExpiry > Date.now() + 60_000) return params.bundle

  const definition = PROVIDERS[params.provider]
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: params.bundle.refreshToken,
    client_id: params.clientId,
    client_secret: params.clientSecret,
  })
  if (params.provider === 'microsoft') body.set('scope', definition.scopes.join(' '))
  const response = await providerFetch(definition.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: body.toString(),
  })
  if (!response.ok) throw new OAuthIntegrationError('The provider could not refresh this connection.', 'refresh_failed')
  const data = await readCappedJson(response, 'The token refresh endpoint')
  const accessToken = stringField(data.access_token)
  if (data.error || !accessToken) throw new OAuthIntegrationError('The provider could not refresh this connection.', 'refresh_failed')

  return {
    ...params.bundle,
    accessToken,
    refreshToken: stringField(data.refresh_token) ?? params.bundle.refreshToken,
    tokenType: stringField(data.token_type) ?? params.bundle.tokenType,
    expiresAt: tokenExpiry(data.expires_in) ?? params.bundle.expiresAt,
    scope: normalizedScopes(data.scope, params.bundle.scope, params.provider),
  }
}

export function oauthConnectionSettings(params: {
  provider: OAuthProviderId
  identity: ProviderIdentity
  bundle: OAuthTokenBundle
  connectedAt?: string
}): OAuthConnectionSettings {
  return {
    version: 1,
    provider: params.provider,
    subjectId: params.identity.subjectId,
    displayName: params.identity.displayName.slice(0, 160),
    accountHint: params.identity.accountHint?.slice(0, 160) ?? null,
    scopes: [...params.bundle.scope],
    connectedAt: params.connectedAt ?? new Date().toISOString(),
    expiresAt: params.bundle.expiresAt,
    webhookReady: Boolean(params.bundle.webhookUrl),
    webhookChannel: params.bundle.webhookChannel?.slice(0, 120) ?? null,
  }
}

export function parseOAuthConnectionSettings(value: string, expectedProvider?: OAuthProviderId): OAuthConnectionSettings | null {
  try {
    const parsed = JSON.parse(value || '{}') as Partial<OAuthConnectionSettings>
    if (
      parsed.version !== 1 ||
      !isOAuthProviderId(String(parsed.provider ?? '')) ||
      (expectedProvider && parsed.provider !== expectedProvider) ||
      typeof parsed.subjectId !== 'string' ||
      typeof parsed.displayName !== 'string' ||
      !Array.isArray(parsed.scopes) ||
      parsed.scopes.some((scope) => typeof scope !== 'string') ||
      typeof parsed.connectedAt !== 'string'
    ) return null
    return {
      version: 1,
      provider: parsed.provider as OAuthProviderId,
      subjectId: parsed.subjectId,
      displayName: parsed.displayName,
      accountHint: typeof parsed.accountHint === 'string' ? parsed.accountHint : null,
      scopes: parsed.scopes as string[],
      connectedAt: parsed.connectedAt,
      expiresAt: typeof parsed.expiresAt === 'string' ? parsed.expiresAt : null,
      webhookReady: parsed.webhookReady === true,
      webhookChannel: typeof parsed.webhookChannel === 'string' ? parsed.webhookChannel : null,
    }
  } catch {
    return null
  }
}

export function makeEncryptedOAuthToken(bundle: OAuthTokenBundle): { encryptedSecret: string; secretFingerprint: string } {
  return {
    encryptedSecret: sealOAuthTokenBundle(bundle),
    secretFingerprint: fingerprint(bundle.accessToken),
  }
}

/** Provider URLs are fixed in the registry; this returns a fixed set for client-side redirect allowlisting. */
export function authorizationHost(provider: OAuthProviderId): string {
  return new URL(PROVIDERS[provider].authorizationUrl).hostname
}

export function oauthCredentialType(provider: OAuthProviderId): string {
  return `oauth.${provider}`
}

export function oauthCredentialName(provider: OAuthProviderId): string {
  return PROVIDERS[provider].name
}

/** Accept only Slack's official HTTPS incoming-webhook host and path formats. */
export function normalizeSlackWebhookUrl(value: string | null | undefined): string | null {
  if (!value || value.length > 1000) return null
  try {
    const url = new URL(value)
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'hooks.slack.com' ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) return null
    const segments = url.pathname.split('/').filter(Boolean)
    const validSegments = (items: string[]) => items.length === 3 && items.every((item) => /^[A-Za-z0-9_-]{4,128}$/.test(item))
    if (segments[0] === 'services') {
      if (!validSegments(segments.slice(1))) return null
    } else if (!validSegments(segments)) {
      return null
    }
    return url.href
  } catch {
    return null
  }
}
