import { NextResponse, type NextRequest } from 'next/server'
import { canManageCompany, getAuthUser, type AuthenticatedUser } from '@/lib/api-auth'

export type OAuthCompanyActor = AuthenticatedUser & { companyId: string }

export function oauthJson(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  })
}

export async function oauthActor(
  request: NextRequest,
  options: { requireAdmin?: boolean } = {},
): Promise<{ actor: OAuthCompanyActor; error?: never } | { actor?: never; error: NextResponse }> {
  const user = await getAuthUser(request)
  if (!user) return { error: oauthJson({ error: 'Authentication required' }, 401) }
  if (!user.companyId) return { error: oauthJson({ error: 'Select a company before managing integrations' }, 403) }
  if (options.requireAdmin && !canManageCompany(user)) {
    return { error: oauthJson({ error: 'Company owner or admin permission is required' }, 403) }
  }
  return { actor: user as OAuthCompanyActor }
}
