import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { requireServerSession } from '@/lib/server-session';
import { isSuperAdminRole } from '@/lib/super-admin/service-registry';
import TechnologyInnovationStudio from '@/components/technology-studio/technology-innovation-studio';

/**
 * Super Admin → Technology Innovation Studio.
 *
 * Server-side role gate plus the independent per-request API role checks in
 * `/api/super-admin/technology-studio/**`. A non-super-admin internal user is
 * redirected before the studio UI is sent. The studio is additive: no new
 * platform, workforce, AgentOS or approval store.
 */

export const metadata: Metadata = {
  title: 'Super Admin — Technology Innovation Studio — ALO Labs AgentOS',
  description:
    'Reference-Based Engineering and Original Innovation with one shared, evidence-backed engineering lifecycle.',
  robots: { index: false, follow: false },
};

export const dynamic = 'force-dynamic';

export default async function TechnologyInnovationStudioPage() {
  const { user } = await requireServerSession('/dashboard/super-admin/technology-studio');
  if (!isSuperAdminRole(user.role)) redirect('/access-denied');
  return <TechnologyInnovationStudio />;
}