import { db } from '@/lib/db'
import { isFieldEncryptionConfigured } from '@/lib/security/field-encryption'
import {
  getOAuthProviderRuntime,
  makeEncryptedOAuthToken,
  normalizeSlackWebhookUrl,
  oauthConnectionSettings,
  oauthCredentialName,
  oauthCredentialType,
  openOAuthTokenBundle,
  parseOAuthConnectionSettings,
  type OAuthProviderId,
  type OAuthTokenBundle,
} from './flow'

export type OAuthConnectionView = {
  id: string
  provider: OAuthProviderId
  displayName: string
  accountHint: string | null
  scopes: string[]
  connectedAt: string
  expiresAt: string | null
  webhookReady: boolean
  webhookChannel: string | null
  status: string
  lastVerifiedAt: string | null
}

export function oauthConnectionWhere(companyId: string, provider: OAuthProviderId) {
  return {
    companyId,
    integrationType: oauthCredentialType(provider),
    name: oauthCredentialName(provider),
  }
}

export function connectionView(
  row: {
    id: string
    integrationType: string
    settings: string
    status: string
    lastVerifiedAt: Date | null
  },
  provider: OAuthProviderId,
): OAuthConnectionView | null {
  if (row.integrationType !== oauthCredentialType(provider)) return null
  const settings = parseOAuthConnectionSettings(row.settings, provider)
  if (!settings) return null
  return {
    id: row.id,
    provider,
    displayName: settings.displayName,
    accountHint: settings.accountHint,
    scopes: settings.scopes,
    connectedAt: settings.connectedAt,
    expiresAt: settings.expiresAt,
    webhookReady: settings.webhookReady,
    webhookChannel: settings.webhookChannel,
    status: row.status,
    lastVerifiedAt: row.lastVerifiedAt?.toISOString() ?? null,
  }
}

export async function listOAuthConnections(companyId: string): Promise<OAuthConnectionView[]> {
  const rows = await db.integrationCredential.findMany({
    where: {
      companyId,
      integrationType: { in: ['oauth.github', 'oauth.slack', 'oauth.google', 'oauth.microsoft'] },
    },
    orderBy: [{ integrationType: 'asc' }, { updatedAt: 'desc' }],
    select: { id: true, integrationType: true, settings: true, status: true, lastVerifiedAt: true },
  })
  const result: OAuthConnectionView[] = []
  for (const row of rows) {
    const provider = row.integrationType.slice('oauth.'.length)
    if (provider !== 'github' && provider !== 'slack' && provider !== 'google' && provider !== 'microsoft') continue
    const view = connectionView(row, provider)
    if (view) result.push(view)
  }
  return result
}

export async function loadOAuthCredential(companyId: string, provider: OAuthProviderId) {
  return db.integrationCredential.findFirst({
    where: oauthConnectionWhere(companyId, provider),
    select: {
      id: true,
      companyId: true,
      integrationType: true,
      name: true,
      encryptedSecret: true,
      settings: true,
      status: true,
      lastVerifiedAt: true,
    },
  })
}

export async function readOAuthTokenBundle(
  encryptedSecret: string | null,
): Promise<OAuthTokenBundle | null> {
  if (!encryptedSecret || !isFieldEncryptionConfigured()) return null
  try {
    return openOAuthTokenBundle(encryptedSecret)
  } catch {
    return null
  }
}

export async function upsertOAuthConnection(params: {
  companyId: string
  userId: string
  provider: OAuthProviderId
  identity: { subjectId: string; displayName: string; accountHint?: string }
  bundle: OAuthTokenBundle
}): Promise<OAuthConnectionView> {
  const settings = oauthConnectionSettings({
    provider: params.provider,
    identity: params.identity,
    bundle: params.bundle,
  })
  const serializedSettings = JSON.stringify(settings)
  const { encryptedSecret, secretFingerprint } = makeEncryptedOAuthToken(params.bundle)
  const integrationType = oauthCredentialType(params.provider)
  const name = oauthCredentialName(params.provider)
  const where = {
    companyId_integrationType_name: {
      companyId: params.companyId,
      integrationType,
      name,
    },
  }
  const now = new Date()

  const saved = await db.$transaction(async (transaction) => {
    const credential = await transaction.integrationCredential.upsert({
      where,
      create: {
        companyId: params.companyId,
        integrationType,
        name,
        encryptedSecret,
        secretFingerprint,
        settings: serializedSettings,
        status: 'connected',
        createdBy: params.userId,
        lastVerifiedAt: now,
      },
      update: {
        encryptedSecret,
        secretFingerprint,
        settings: serializedSettings,
        status: 'connected',
        createdBy: params.userId,
        lastVerifiedAt: now,
      },
      select: { id: true, integrationType: true, settings: true, status: true, lastVerifiedAt: true },
    })
    await transaction.auditEvent.create({
      data: {
        actorUserId: params.userId,
        companyId: params.companyId,
        action: 'company.integration.oauth.connect',
        resource: 'integration-credential',
        resourceId: credential.id,
        details: JSON.stringify({
          provider: params.provider,
          displayName: settings.displayName,
          accountHint: settings.accountHint,
          scopes: settings.scopes,
          webhookReady: settings.webhookReady,
        }),
      },
    })
    return credential
  })

  const view = connectionView(saved, params.provider)
  if (!view) throw new Error('The OAuth connection metadata could not be loaded after saving.')
  return view
}

type ProviderRevocation = 'revoked' | 'retained_for_shared_tenant' | 'unsupported_per_app' | 'unconfirmed'

function sharedProviderSubject(provider: OAuthProviderId, settings: string): string | null {
  const connection = parseOAuthConnectionSettings(settings, provider)
  if (!connection?.subjectId) return null
  // A Slack bot/incoming-webhook grant belongs to the workspace installation,
  // not just the installing user; do not revoke it while another tenant shares it.
  return provider === 'slack' ? connection.subjectId.split(':', 1)[0] ?? null : connection.subjectId
}

async function hasOtherTenantConnection(params: {
  companyId: string
  provider: OAuthProviderId
  settings: string
}): Promise<boolean> {
  const subject = sharedProviderSubject(params.provider, params.settings)
  const rows = await db.integrationCredential.findMany({
    where: {
      companyId: { not: params.companyId },
      integrationType: oauthCredentialType(params.provider),
      status: 'connected',
    },
    select: { settings: true },
  })
  return rows.some((row) => {
    const otherSubject = sharedProviderSubject(params.provider, row.settings)
    // A malformed credential row cannot prove that revoking this account is
    // isolated. Retain provider authorization rather than risk disconnecting
    // another tenant that shares the app/account but has unreadable metadata.
    return !subject || !otherSubject || otherSubject === subject
  })
}

async function revokeOAuthGrant(
  provider: OAuthProviderId,
  bundle: OAuthTokenBundle | null,
): Promise<ProviderRevocation> {
  if (provider === 'microsoft') return 'unsupported_per_app'
  if (!bundle?.accessToken) return 'unconfirmed'
  const runtime = getOAuthProviderRuntime(provider)
  if (!runtime) return 'unconfirmed'

  try {
    if (provider === 'github') {
      const response = await fetch(`https://api.github.com/applications/${encodeURIComponent(runtime.clientId)}/grant`, {
        method: 'DELETE',
        headers: {
          authorization: `Basic ${Buffer.from(`${runtime.clientId}:${runtime.clientSecret}`).toString('base64')}`,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
          'x-github-api-version': '2022-11-28',
        },
        body: JSON.stringify({ access_token: bundle.accessToken }),
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
      })
      return response.status === 204 ? 'revoked' : 'unconfirmed'
    }

    if (provider === 'google') {
      const token = bundle.refreshToken ?? bundle.accessToken
      const response = await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ token }).toString(),
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
      })
      return response.status === 200 ? 'revoked' : 'unconfirmed'
    }

    const response = await fetch('https://slack.com/api/auth.revoke', {
      method: 'POST',
      headers: { authorization: `Bearer ${bundle.accessToken}`, accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
    })
    if (!response.ok) return 'unconfirmed'
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > 8_192) return 'unconfirmed'
    const payload = JSON.parse(text) as { ok?: unknown; revoked?: unknown }
    return payload.ok === true && payload.revoked === true ? 'revoked' : 'unconfirmed'
  } catch {
    return 'unconfirmed'
  }
}

function disconnectMessage(provider: OAuthProviderId, status: ProviderRevocation): string {
  if (status === 'retained_for_shared_tenant') {
    return 'ALO removed this company’s local credential but kept the provider authorization because another company is linked to the same account or workspace.'
  }
  if (status === 'unsupported_per_app') {
    return 'ALO removed its local credential. Microsoft’s available session-revocation operation is user-wide, so ALO did not call it; revoke the ALO Labs app in Entra if required.'
  }
  if (status === 'revoked' && provider === 'github') {
    return 'ALO removed the local credential and revoked the GitHub grant for this ALO app and account.'
  }
  if (status === 'revoked' && provider === 'google') {
    return 'ALO removed the local credential and revoked the Google OAuth token grant.'
  }
  if (status === 'revoked' && provider === 'slack') {
    return 'ALO removed the local credential and revoked the Slack access token. To remove the app and its provider-issued webhook completely, uninstall the ALO Labs app from Slack.'
  }
  return 'ALO removed the local credential, but provider-side revocation could not be confirmed. Revoke the ALO Labs app from the provider account settings if immediate revocation is required.'
}

export async function deleteOAuthConnection(params: {
  companyId: string
  userId: string
  provider: OAuthProviderId
}): Promise<{ deleted: false } | { deleted: true; providerAuthorization: ProviderRevocation; message: string }> {
  const credential = await loadOAuthCredential(params.companyId, params.provider)
  if (!credential) return { deleted: false }

  const [bundle, shared] = await Promise.all([
    readOAuthTokenBundle(credential.encryptedSecret),
    hasOtherTenantConnection({
      companyId: params.companyId,
      provider: params.provider,
      settings: credential.settings,
    }).catch(() => true),
  ])

  await db.$transaction(async (transaction) => {
    const result = await transaction.integrationCredential.deleteMany({
      where: { id: credential.id, companyId: params.companyId },
    })
    if (result.count !== 1) throw new Error('Connection changed before it could be disconnected.')
    await transaction.auditEvent.create({
      data: {
        actorUserId: params.userId,
        companyId: params.companyId,
        action: 'company.integration.oauth.disconnect',
        resource: 'integration-credential',
        resourceId: credential.id,
        details: JSON.stringify({ provider: params.provider, localCredentialRemoved: true }),
      },
    })
  })

  const providerAuthorization: ProviderRevocation = shared
    ? 'retained_for_shared_tenant'
    : await revokeOAuthGrant(params.provider, bundle)
  await db.auditEvent.create({
    data: {
      actorUserId: params.userId,
      companyId: params.companyId,
      action: 'company.integration.oauth.provider_revoke',
      resource: 'integration-credential',
      resourceId: credential.id,
      details: JSON.stringify({ provider: params.provider, result: providerAuthorization }),
    },
  }).catch(() => undefined)

  return {
    deleted: true,
    providerAuthorization,
    message: disconnectMessage(params.provider, providerAuthorization),
  }
}

export async function sendSlackWebhookTest(params: {
  companyId: string
  userId: string
}): Promise<{ channel: string | null; deliveredAt: string }> {
  const credential = await loadOAuthCredential(params.companyId, 'slack')
  if (!credential || credential.status !== 'connected') {
    throw new Error('Slack is not connected for this tenant.')
  }
  const bundle = await readOAuthTokenBundle(credential.encryptedSecret)
  const settings = parseOAuthConnectionSettings(credential.settings, 'slack')
  const webhook = normalizeSlackWebhookUrl(bundle?.webhookUrl)
  if (!webhook || !settings?.webhookReady) {
    throw new Error('The connected Slack workspace has no usable incoming webhook. Reconnect Slack and select a channel.')
  }

  let response: Response
  try {
    response = await fetch(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/plain' },
      body: JSON.stringify({ text: 'ALO Labs Slack connection test. This message confirms the selected incoming webhook is reachable.' }),
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
    })
  } catch {
    throw new Error('Slack could not be reached. The webhook was not exposed; check the workspace and reconnect if needed.')
  }

  let body = ''
  try {
    body = (await response.text()).slice(0, 64).trim()
  } catch {
    // A successful provider response without a readable body is not treated as verified.
  }
  if (!response.ok || body.toLowerCase() !== 'ok') {
    throw new Error('Slack rejected the test message. Check channel access or reconnect Slack.')
  }

  const deliveredAt = new Date().toISOString()
  await db.$transaction(async (transaction) => {
    await transaction.integrationCredential.updateMany({
      where: { id: credential.id, companyId: params.companyId },
      data: { status: 'connected', lastVerifiedAt: new Date(deliveredAt) },
    })
    await transaction.auditEvent.create({
      data: {
        actorUserId: params.userId,
        companyId: params.companyId,
        action: 'company.integration.oauth.test',
        resource: 'integration-credential',
        resourceId: credential.id,
        details: JSON.stringify({ provider: 'slack', delivered: true, channel: settings.webhookChannel }),
      },
    })
  })
  return { channel: settings.webhookChannel, deliveredAt }
}
