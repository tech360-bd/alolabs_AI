'use client'

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '@/lib/api-client'
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Link2,
  LoaderCircle,
  RefreshCw,
  Send,
  ShieldCheck,
  XCircle,
} from 'lucide-react'

interface OAuthConnection {
  id: string
  provider: string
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

interface ProviderSetupStep {
  title: string
  detail: string
  url: string
}

interface OAuthProvider {
  id: string
  name: string
  category: string
  description: string
  scopes: string[]
  capabilities: string[]
  configured: boolean
  requiresOneTimeOwnerSetup: boolean
  callbackUri: string | null
  authorizationHost: string
  dashboardUrl: string
  documentationUrl: string
  manualSetup: ProviderSetupStep[]
  webhookProvisioning: string
  connection: OAuthConnection | null
}

interface OAuthProvidersResponse {
  providers: OAuthProvider[]
  setup: {
    ready: boolean
    callbackUri: string | null
    callbackConfiguration: string
  }
}

const FAILURE_MESSAGES: Record<string, string> = {
  provider_denied: 'The provider authorization was declined or canceled.',
  provider_not_configured: 'The ALO Labs shared OAuth app configuration is missing. Contact the platform administrator.',
  session_changed: 'Your session or company-admin access changed. Sign in again and restart the connection.',
  invalid_state: 'The connection expired or could not be verified. Start a fresh connection.',
  token_exchange_failed: 'The provider did not accept the authorization code. Start a fresh connection.',
  identity_check_failed: 'The provider could not verify the connected account.',
  provider_unreachable: 'The provider could not be reached. Try again shortly.',
  provider_response_invalid: 'The provider returned an incomplete response. Confirm the app scopes and reconnect.',
  encryption_unavailable: 'Secure token storage is not configured for this deployment.',
  connection_failed: 'The provider connection did not complete. Try again or check the one-time app setup.',
}

function dateLabel(value: string | null): string {
  if (!value) return 'No expiry reported'
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString() : 'Not reported'
}

function providerTitle(id: string): string {
  switch (id) {
    case 'github': return 'GitHub'
    case 'slack': return 'Slack'
    case 'google': return 'Google'
    case 'microsoft': return 'Microsoft'
    default: return id
  }
}

export default function ConnectedServicesPanel() {
  const [providers, setProviders] = useState<OAuthProvider[]>([])
  const [setup, setSetup] = useState<OAuthProvidersResponse['setup'] | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const response = await apiFetch('/api/company/integrations/oauth/providers')
      const payload = await response.json().catch(() => null) as OAuthProvidersResponse & { error?: string } | null
      if (!response.ok || !payload) {
        setError(payload?.error ?? `Could not load connected services (HTTP ${response.status}).`)
        return
      }
      setProviders(Array.isArray(payload.providers) ? payload.providers : [])
      setSetup(payload.setup ?? null)
    } catch {
      setError('Could not load connected services. Check your connection and company selection.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    const url = new URL(window.location.href)
    const outcome = url.searchParams.get('integration_oauth')
    if (!outcome) return
    const providerId = url.searchParams.get('provider')
    const reason = url.searchParams.get('reason')
    const title = providerId ? providerTitle(providerId) : 'Provider'
    if (outcome === 'connected') {
      setNotice({ tone: 'ok', text: `${title} connected. ALO stored the credential encrypted for this company only.` })
    } else if (outcome === 'reauth_required') {
      setNotice({ tone: 'warn', text: FAILURE_MESSAGES[reason ?? 'session_changed'] ?? FAILURE_MESSAGES.session_changed })
    } else {
      setNotice({ tone: 'warn', text: FAILURE_MESSAGES[reason ?? 'connection_failed'] ?? FAILURE_MESSAGES.connection_failed })
    }
    url.searchParams.delete('integration_oauth')
    url.searchParams.delete('provider')
    url.searchParams.delete('reason')
    window.history.replaceState({}, '', url.toString())
    void load()
  }, [load])

  const connect = useCallback(async (provider: OAuthProvider) => {
    if (provider.connection && !window.confirm(
      `Reconnect ${provider.name}? This replaces the current ${provider.name} account linked to this company.`,
    )) return
    setBusy(provider.id)
    setError(null)
    try {
      const response = await apiFetch(`/api/company/integrations/oauth/${encodeURIComponent(provider.id)}`, {
        method: 'POST',
        // The start response sets a one-use HttpOnly nonce cookie for the
        // provider's top-level GET callback.
        credentials: 'include',
      })
      const payload = await response.json().catch(() => null) as { authorizationUrl?: string; error?: string } | null
      if (!response.ok || !payload?.authorizationUrl) {
        setError(payload?.error ?? `Could not start ${provider.name} authorization.`)
        return
      }
      const authorization = new URL(payload.authorizationUrl)
      if (authorization.protocol !== 'https:' || authorization.hostname !== provider.authorizationHost) {
        setError('The provider returned an unexpected authorization destination. No redirect was opened.')
        return
      }
      window.location.assign(authorization.href)
    } catch {
      setError(`Could not start ${provider.name} authorization.`)
    } finally {
      setBusy(null)
    }
  }, [])

  const disconnect = useCallback(async (provider: OAuthProvider) => {
    if (!provider.connection || !window.confirm(
      `Disconnect ${provider.name} from this company? ALO will remove its stored local credential.`,
    )) return
    setBusy(`${provider.id}:disconnect`)
    setError(null)
    try {
      const response = await apiFetch(`/api/company/integrations/oauth/${encodeURIComponent(provider.id)}`, {
        method: 'DELETE',
      })
      const payload = await response.json().catch(() => null) as { message?: string; error?: string } | null
      if (!response.ok) {
        setError(payload?.error ?? `Could not disconnect ${provider.name}.`)
        return
      }
      setNotice({ tone: 'warn', text: payload?.message ?? 'ALO removed its locally stored credential.' })
      await load()
    } catch {
      setError(`Could not disconnect ${provider.name}.`)
    } finally {
      setBusy(null)
    }
  }, [load])

  const testSlack = useCallback(async () => {
    setBusy('slack:test')
    setError(null)
    try {
      const response = await apiFetch('/api/company/integrations/oauth/slack/test', { method: 'POST' })
      const payload = await response.json().catch(() => null) as { success?: boolean; channel?: string | null; error?: string } | null
      if (!response.ok || !payload?.success) {
        setError(payload?.error ?? 'Slack rejected the test message.')
        return
      }
      setNotice({ tone: 'ok', text: `Test message delivered to Slack${payload.channel ? ` ${payload.channel}` : ''}.` })
      await load()
    } catch {
      setError('Slack test message could not be delivered.')
    } finally {
      setBusy(null)
    }
  }, [load])

  if (loading) {
    return <div className="space-y-4 p-6"><div className="h-7 w-64 animate-pulse rounded bg-muted" /><div className="h-36 animate-pulse rounded bg-muted" /></div>
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Connected Services</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            Link a provider account with its official OAuth flow. Provider credentials are stored encrypted and scoped to the selected company;
            customer admins do not paste API keys, callback URLs, endpoints, or webhook URLs.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={busy !== null}
          className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50"
        >
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </header>

      {notice && (
        <div className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${notice.tone === 'ok' ? 'border-emerald-300 bg-emerald-50 text-emerald-950 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200' : 'border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200'}`} role="status">
          {notice.tone === 'ok' ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
          <span>{notice.text}</span>
        </div>
      )}
      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-950 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200" role="alert">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" /><span>{error}</span>
        </div>
      )}

      {setup && !setup.ready && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
          <div className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><div>
            <div className="font-semibold">Canonical callback URL unavailable</div>
            <p className="mt-1">{setup.callbackConfiguration} OAuth connections are disabled until the deployment has a stable public origin.</p>
          </div></div>
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        {providers.map((provider) => {
          const connected = provider.connection?.status === 'connected'
          const isBusy = busy === provider.id || busy === `${provider.id}:disconnect` || (provider.id === 'slack' && busy === 'slack:test')
          return (
            <article key={provider.id} className="space-y-4 rounded-xl border bg-card p-5 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="rounded-lg bg-primary/10 p-2 text-primary"><Link2 className="h-5 w-5" /></div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg font-semibold">{provider.name}</h2>
                      <span className="rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground">{provider.category}</span>
                      {connected ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                          <CheckCircle2 className="h-3 w-3" /> Connected
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          <XCircle className="h-3 w-3" /> Not connected
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">{provider.description}</p>
                  </div>
                </div>
              </div>

              {provider.connection && (
                <div className="rounded-lg border bg-muted/30 p-3 text-sm">
                  <div className="font-medium">{provider.connection.displayName}</div>
                  {provider.connection.accountHint && <div className="text-xs text-muted-foreground">{provider.connection.accountHint}</div>}
                  <div className="mt-1 text-xs text-muted-foreground">
                    Connected {dateLabel(provider.connection.connectedAt)} · token expiry {dateLabel(provider.connection.expiresAt)}
                  </div>
                  {provider.id === 'slack' && (
                    <div className="mt-1 text-xs text-muted-foreground">
                      Incoming webhook {provider.connection.webhookReady ? 'provisioned' : 'not returned'}
                      {provider.connection.webhookChannel ? ` · channel ${provider.connection.webhookChannel}` : ''}
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap gap-1">
                    {provider.connection.scopes.map((scope) => <span key={scope} className="rounded bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">{scope}</span>)}
                  </div>
                </div>
              )}

              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">What this connector does</h3>
                <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
                  {provider.capabilities.map((capability) => <li key={capability}>• {capability}</li>)}
                </ul>
                <p className="mt-2 text-xs text-muted-foreground">
                  Requested OAuth scopes: {provider.scopes.map((scope) => <code key={scope} className="ml-1 rounded bg-muted px-1">{scope}</code>)}.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!provider.configured || !setup?.ready || isBusy || busy !== null}
                  onClick={() => void connect(provider)}
                  className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {isBusy && busy === provider.id ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
                  {provider.connection ? 'Reconnect account' : 'Connect account'}
                </button>
                {provider.connection && (
                  <>
                    {provider.id === 'slack' && connected && provider.connection.webhookReady && (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void testSlack()}
                        className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50"
                      >
                        {busy === 'slack:test' ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                        Send test message
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void disconnect(provider)}
                      className="rounded-md border border-red-300 px-3 py-2 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950/40"
                    >
                      {busy === `${provider.id}:disconnect` ? 'Disconnecting…' : 'Disconnect'}
                    </button>
                  </>
                )}
              </div>
              {!provider.configured && (
                <p className="text-xs text-amber-700 dark:text-amber-300">
                  Not ready: the ALO Labs deployment needs the shared OAuth app credentials, encryption key, and exact callback registration below.
                </p>
              )}

              <details className="rounded-lg border bg-muted/20 p-3">
                <summary className="cursor-pointer text-sm font-medium">One-time ALO Labs provider setup</summary>
                <p className="mt-2 text-xs text-muted-foreground">
                  The platform owner performs these steps once per provider app. They are not repeated for each connected customer.
                  Provider consent and any required verification or tenant-admin approval still apply.
                </p>
                {provider.callbackUri && (
                  <div className="mt-3 rounded-md border bg-background p-2">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Register this exact callback once</div>
                    <code className="mt-1 block break-all text-xs">{provider.callbackUri}</code>
                  </div>
                )}
                {!provider.callbackUri && setup && <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">{setup.callbackConfiguration}</p>}
                <ol className="mt-3 space-y-3">
                  {provider.manualSetup.map((step, index) => (
                    <li key={`${provider.id}-${index}`} className="rounded-md border bg-background p-3">
                      <div className="text-xs font-semibold">{step.title}</div>
                      <p className="mt-1 text-xs text-muted-foreground">{step.detail}</p>
                      <a href={step.url} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs text-primary underline">
                        Provider console / docs <ExternalLink className="h-3 w-3" />
                      </a>
                    </li>
                  ))}
                </ol>
                <div className="mt-3 flex flex-wrap gap-3 text-xs">
                  <a href={provider.dashboardUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline">Provider dashboard <ExternalLink className="h-3 w-3" /></a>
                  <a href={provider.documentationUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline">Official OAuth docs <ExternalLink className="h-3 w-3" /></a>
                </div>
              </details>
            </article>
          )
        })}
      </div>

      <section className="rounded-lg border bg-muted/30 p-4 text-xs text-muted-foreground">
        <div className="flex items-center gap-2 font-semibold text-foreground"><ShieldCheck className="h-4 w-4" />Security and scope boundaries</div>
        <p className="mt-1">
          OAuth state is one-use and tenant-bound; GitHub, Google, and Microsoft request identity/profile access only. They do not grant repository,
          mail, calendar, or file access. Slack provisions its selected-channel incoming webhook through OAuth and stores it encrypted.
          ALO cannot bypass provider app registration, consent, app verification, or organization policy.
        </p>
      </section>
    </div>
  )
}
