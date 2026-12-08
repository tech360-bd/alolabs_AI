// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createRealDb, seedCompany, type RealDb } from '../helpers/real-db'
import {
  deleteOAuthConnection,
  listOAuthConnections,
  loadOAuthCredential,
  readOAuthTokenBundle,
  upsertOAuthConnection,
} from '@/lib/integrations/oauth/connections'
import type { OAuthTokenBundle } from '@/lib/integrations/oauth/flow'

let real: RealDb
let companyA: { id: string }
let companyB: { id: string }

const sharedGithubIdentity = {
  subjectId: 'github-user-1842',
  displayName: 'Connected GitHub User',
  accountHint: '@connected-user',
}
const githubBundle: OAuthTokenBundle = {
  version: 1,
  accessToken: 'github-access-token-do-not-expose',
  refreshToken: 'github-refresh-token-do-not-expose',
  tokenType: 'Bearer',
  expiresAt: null,
  scope: ['read:user'],
}

beforeAll(async () => {
  vi.stubEnv('ENCRYPTION_KEY', 'company-oauth-integration-test-key-with-sufficient-entropy-0123456789')
  real = await createRealDb('company-oauth-connections')
  companyA = await seedCompany(real.db, 'OAuth tenant A')
  companyB = await seedCompany(real.db, 'OAuth tenant B')
})

afterAll(async () => {
  await real?.cleanup()
  vi.unstubAllEnvs()
})

describe('tenant-scoped OAuth credential storage', () => {
  it('encrypts provider tokens, upserts one company/provider row, and lists only metadata', async () => {
    const first = await upsertOAuthConnection({
      companyId: companyA.id,
      userId: 'tenant-a-admin',
      provider: 'github',
      identity: sharedGithubIdentity,
      bundle: githubBundle,
    })
    const credential = await loadOAuthCredential(companyA.id, 'github')
    expect(credential).not.toBeNull()
    expect(credential?.encryptedSecret).not.toContain(githubBundle.accessToken)
    expect(credential?.encryptedSecret).not.toContain(githubBundle.refreshToken)
    await expect(readOAuthTokenBundle(credential?.encryptedSecret ?? null)).resolves.toEqual(githubBundle)

    const reconnected = await upsertOAuthConnection({
      companyId: companyA.id,
      userId: 'tenant-a-admin',
      provider: 'github',
      identity: { ...sharedGithubIdentity, displayName: 'Updated GitHub Name' },
      bundle: { ...githubBundle, accessToken: 'new-github-access-token' },
    })
    expect(reconnected.id).toBe(first.id)
    expect(await listOAuthConnections(companyA.id)).toHaveLength(1)
    expect(await listOAuthConnections(companyB.id)).toEqual([])

    const metadata = await listOAuthConnections(companyA.id)
    expect(metadata[0]).toMatchObject({
      provider: 'github',
      displayName: 'Updated GitHub Name',
      accountHint: '@connected-user',
      scopes: ['read:user'],
      status: 'connected',
    })
    expect(metadata[0]).not.toHaveProperty('accessToken')
    expect(metadata[0]).not.toHaveProperty('encryptedSecret')
  })

  it('removes only the selected tenant credential and retains a shared provider grant', async () => {
    await upsertOAuthConnection({
      companyId: companyA.id,
      userId: 'tenant-a-admin',
      provider: 'github',
      identity: sharedGithubIdentity,
      bundle: githubBundle,
    })
    await upsertOAuthConnection({
      companyId: companyB.id,
      userId: 'tenant-b-admin',
      provider: 'github',
      identity: sharedGithubIdentity,
      bundle: { ...githubBundle, accessToken: 'tenant-b-github-token' },
    })

    const result = await deleteOAuthConnection({
      companyId: companyA.id,
      userId: 'tenant-a-admin',
      provider: 'github',
    })
    expect(result).toMatchObject({ deleted: true, providerAuthorization: 'retained_for_shared_tenant' })
    expect(await listOAuthConnections(companyA.id)).toEqual([])
    expect(await listOAuthConnections(companyB.id)).toHaveLength(1)
  })

  it('retains provider authorization when another tenant has unreadable sharing metadata', async () => {
    await upsertOAuthConnection({
      companyId: companyA.id,
      userId: 'tenant-a-admin',
      provider: 'github',
      identity: sharedGithubIdentity,
      bundle: githubBundle,
    })
    const otherTenant = await upsertOAuthConnection({
      companyId: companyB.id,
      userId: 'tenant-b-admin',
      provider: 'github',
      identity: sharedGithubIdentity,
      bundle: { ...githubBundle, accessToken: 'tenant-b-github-token' },
    })
    await real.db.integrationCredential.update({
      where: { id: otherTenant.id },
      data: { settings: '{malformed' },
    })

    vi.stubEnv('ALO_OAUTH_GITHUB_CLIENT_ID', 'configured-test-github-client')
    vi.stubEnv('ALO_OAUTH_GITHUB_CLIENT_SECRET', 'configured-test-github-secret')
    const providerFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }))
    try {
      const result = await deleteOAuthConnection({
        companyId: companyA.id,
        userId: 'tenant-a-admin',
        provider: 'github',
      })
      expect(result).toMatchObject({ deleted: true, providerAuthorization: 'retained_for_shared_tenant' })
      expect(providerFetch).not.toHaveBeenCalled()
      await expect(loadOAuthCredential(companyA.id, 'github')).resolves.toBeNull()
      await expect(loadOAuthCredential(companyB.id, 'github')).resolves.not.toBeNull()
    } finally {
      providerFetch.mockRestore()
    }
  })

  it('does not invoke user-wide Microsoft session revocation for one integration disconnect', async () => {
    await upsertOAuthConnection({
      companyId: companyA.id,
      userId: 'tenant-a-admin',
      provider: 'microsoft',
      identity: { subjectId: 'microsoft-subject-1', displayName: 'Microsoft User' },
      bundle: { ...githubBundle, accessToken: 'microsoft-access-token', scope: ['openid', 'profile', 'email', 'offline_access'] },
    })
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const result = await deleteOAuthConnection({
      companyId: companyA.id,
      userId: 'tenant-a-admin',
      provider: 'microsoft',
    })
    expect(result).toMatchObject({ deleted: true, providerAuthorization: 'unsupported_per_app' })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(await listOAuthConnections(companyA.id)).toEqual([])
    fetchSpy.mockRestore()
  })
})
