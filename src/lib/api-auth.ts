import type { NextRequest } from 'next/server'
import { cookies, headers } from 'next/headers'
import { db } from './db'
import { verifySessionToken } from './auth'
import { isInternalRole } from './access/surfaces'

/** Compatibility cookie containing the JWT mirrored for server-rendered pages. */
const SESSION_COOKIE = 'session-token'

export interface AuthenticatedUser {
  userId: string
  role: string
  email: string
  name: string
  companyId?: string
  companyRole?: string
}

/**
 * Why an `api-auth` guard refused. The HTTP status is always 401 (no usable
 * credential) or 403 (a credential that is real but not allowed here); there is
 * deliberately no "permissive" variant.
 */
export type ApiAuthErrorCode =
  | 'UNAUTHORIZED'            // missing, malformed, expired, revoked or wrong-audience credential
  | 'COMPANY_REQUIRED'        // authenticated, but no single company can be resolved for the caller
  | 'COMPANY_ROLE_REQUIRED'   // resolved in the company, but the membership role is not one of those named
  | 'COMPANY_ADMIN_REQUIRED'  // resolved in the company, but the caller is neither its owner nor an admin
  | 'ROLE_REQUIRED';          // authenticated, but the platform role is not one of those named

/**
 * The error every `require*` guard in this module throws.
 *
 * `message` is still exactly `'Unauthorized'` or `'Forbidden'`: around 260
 * routes map failures by comparing that string, so changing it would silently
 * turn a refusal into a 500. `status` and `code` are what wrappers should use
 * from now on (see `apiAuthErrorResponse`), which is what makes the decision
 * identical in every route instead of depending on how a `catch` block was
 * written.
 */
export class ApiAuthError extends Error {
  readonly status: 401 | 403
  readonly code: ApiAuthErrorCode

  constructor(status: 401 | 403, code: ApiAuthErrorCode, message: 'Unauthorized' | 'Forbidden') {
    super(message)
    this.name = 'ApiAuthError'
    this.status = status
    this.code = code
  }
}

/**
 * Map an authorisation failure to the response a route should send, or `null`
 * when the error is not one (so a real server error still becomes a 500).
 *
 *   const failure = apiAuthErrorResponse(error)
 *   if (failure) return NextResponse.json({ error: failure.error }, { status: failure.status })
 */
export function apiAuthErrorResponse(
  error: unknown,
): { error: string; status: 401 | 403; code: ApiAuthErrorCode } | null {
  return error instanceof ApiAuthError
    ? { error: error.message, status: error.status, code: error.code }
    : null
}

/**
 * Resolve the caller from the request, or `null`.
 *
 * Every rejection is a refusal, never a fallback to a weaker identity:
 *   - no `Authorization: Bearer` header and no `session-token` cookie → null;
 *   - a malformed, expired, revoked or wrong-audience token → null
 *     (`verifySessionToken` is the single source of truth for all of these);
 *   - an unknown, inactive or non-internal account → null;
 *   - `x-company-id` / `x-company-slug` is a *request*, never an authority: it
 *     is honoured only when the caller holds a membership for that company (or
 *     is the platform owner, `super_admin`), and an unknown company is null;
 *   - with no company named and more than one membership the caller is
 *     ambiguous, so no company is returned and `requireCompanyAuth` refuses.
 * The caller's role and company role are always read from the database.
 */
export async function getAuthUser(request?: NextRequest): Promise<AuthenticatedUser | null> {
  try {
    const headersList = request ? request.headers : await headers()
    const authHeader = headersList.get('authorization')
    let token = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : ''

    // SSR compatibility fallback. Browser API clients use the Bearer token from
    // localStorage; the mirrored httpOnly cookie only supports server-rendered
    // page gates and older same-origin callers during the migration.
    if (!token) {
      if (request) {
        token = request.cookies?.get(SESSION_COOKIE)?.value ?? ''
      } else {
        const cookieStore = await cookies()
        token = cookieStore.get(SESSION_COOKIE)?.value ?? ''
      }
    }
    if (!token) return null

    // Single source of truth for session validity (existence, expiry, idle timeout).
    const session = await verifySessionToken(token)
    if (!session) return null
    const sessionUserId = session.userId

    const user = await db.user.findUnique({
      where: { id: sessionUserId },
      select: { id: true, email: true, name: true, role: true, isActive: true },
    })
    if (!user || !user.isActive) return null
    // `getAuthUser` and everything built on it (`requireAuth`, `requireRole`,
    // `requireCompany*`, `secureRoute`) serve the INTERNAL surface only.
    // `verifySessionToken` above already refuses client sessions; this second
    // check keeps the guarantee even if that default is ever changed.
    if (!isInternalRole(user.role)) return null

    const memberships = await db.companyUser.findMany({
      where: { userId: user.id },
      select: { companyId: true, role: true },
    })
    const requestedCompanyId = headersList.get('x-company-id') ?? undefined
    const requestedCompanySlug = headersList.get('x-company-slug') ?? undefined
    let companyId: string | undefined

    if (requestedCompanyId) {
      const isMember = memberships.some((membership) => membership.companyId === requestedCompanyId)
      if (!isMember && user.role !== 'super_admin') return null
      const selectedCompany = await db.company.findUnique({ where: { id: requestedCompanyId }, select: { id: true } })
      if (!selectedCompany) return null
      companyId = requestedCompanyId
    } else if (requestedCompanySlug) {
      const selectedCompany = await db.company.findUnique({
        where: { slug: requestedCompanySlug },
        select: { id: true },
      })
      const isMember = selectedCompany && memberships.some((membership) => membership.companyId === selectedCompany.id)
      if (!selectedCompany || (!isMember && user.role !== 'super_admin')) return null
      companyId = selectedCompany.id
    } else if (memberships.length === 1) {
      companyId = memberships[0].companyId
    }

    const selectedMembership = companyId
      ? memberships.find((membership) => membership.companyId === companyId)
      : undefined

    return {
      userId: user.id,
      role: user.role,
      email: user.email,
      name: user.name,
      ...(companyId ? { companyId } : {}),
      ...(selectedMembership ? { companyRole: selectedMembership.role } : {}),
    }
  } catch {
    return null
  }
}

export async function requireAuth(request?: NextRequest): Promise<AuthenticatedUser> {
  const user = await getAuthUser(request)
  if (!user) throw new ApiAuthError(401, 'UNAUTHORIZED', 'Unauthorized')
  return user
}

export async function requireCompanyAuth(): Promise<AuthenticatedUser & { companyId: string }> {
  const user = await requireAuth()
  const companyId = user.companyId
  if (!companyId) throw new ApiAuthError(403, 'COMPANY_REQUIRED', 'Forbidden')
  return { ...user, companyId }
}

export async function requireCompanyRole(...roles: string[]): Promise<AuthenticatedUser & { companyId: string; companyRole: string }> {
  const user = await requireCompanyAuth()
  const companyRole = user.companyRole
  if (!companyRole || !roles.includes(companyRole)) throw new ApiAuthError(403, 'COMPANY_ROLE_REQUIRED', 'Forbidden')
  return { ...user, companyRole }
}

export function canManageCompany(user: Pick<AuthenticatedUser, 'role' | 'companyRole'>): boolean {
  return user.role === 'super_admin' || user.companyRole === 'owner' || user.companyRole === 'admin'
}

export async function requireCompanyAdmin(): Promise<AuthenticatedUser & { companyId: string }> {
  const user = await requireCompanyAuth()
  if (!canManageCompany(user)) throw new ApiAuthError(403, 'COMPANY_ADMIN_REQUIRED', 'Forbidden')
  return user
}

export async function requireRole(...roles: string[]): Promise<AuthenticatedUser> {
  const user = await requireAuth()
  if (!roles.includes(user.role)) throw new ApiAuthError(403, 'ROLE_REQUIRED', 'Forbidden')
  return user
}
