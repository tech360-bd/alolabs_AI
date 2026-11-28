import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { requireServerSession } from '@/lib/server-session';
import { isSuperAdminRole } from '@/lib/super-admin/service-registry';
import SuperAdminServicesManager from '@/components/dashboard/super-admin-services';

/**
 * Super Admin → "Add Anything" service registry page.
 *
 * The super admin registers ANY external or self-hosted system here: name,
 * category, base URL, license class and the executable integration strategy.
 * Validation is fail-closed and centralised in
 * `src/lib/super-admin/service-registry.ts`; this page only gates the surface.
 *
 * Server-side role gate (defence in depth with the API-level
 * requireRole('super_admin', 'platform_super_admin') check): any internal
 * user without a super-admin role is redirected to /access-denied and never
 * receives the manager UI.
 */

export const metadata: Metadata = {
  title: 'Super Admin — Service Registry — ALO Labs AgentOS',
  description: 'Super-admin-only registry: add any external or self-hosted system.',
  robots: { index: false, follow: false },
}

// Never cache a private page.
export const dynamic = 'force-dynamic'

export default async function SuperAdminServicesPage() {
  const { user } = await requireServerSession('/dashboard/super-admin/services')
  if (!isSuperAdminRole(user.role)) redirect('/access-denied')
  return <SuperAdminServicesManager initialRole={user.role} />
}
