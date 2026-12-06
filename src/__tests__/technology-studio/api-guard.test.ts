// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ requireRole: vi.fn() }));
vi.mock('@/lib/api-auth', () => ({ requireRole: mocks.requireRole }));
vi.mock('@/lib/super-admin/service-registry', () => ({
  isSuperAdminRole: (role: string) => role === 'super_admin' || role === 'platform_super_admin',
}));

import { requireStudioActor } from '@/lib/technology-studio/api-guard';

describe('Technology Innovation Studio API guard', () => {
  beforeEach(() => mocks.requireRole.mockReset());

  it('rejects an authenticated caller without tenant context', async () => {
    mocks.requireRole.mockResolvedValue({ userId: 'u1', role: 'super_admin' });
    const result = await requireStudioActor();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(403);
  });

  it('rejects a resolved caller whose role is not super-admin', async () => {
    mocks.requireRole.mockResolvedValue({ userId: 'u1', role: 'operator', companyId: 'tenant-1' });
    const result = await requireStudioActor();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(403);
  });

  it('creates actor from authenticated session identity and company only', async () => {
    mocks.requireRole.mockResolvedValue({
      userId: 'user-session',
      role: 'platform_super_admin',
      companyId: 'tenant-session',
      email: 'unused@example.test',
    });
    const result = await requireStudioActor();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.actor).toEqual({
        userId: 'user-session',
        role: 'platform_super_admin',
        companyId: 'tenant-session',
      });
    }
    expect(mocks.requireRole).toHaveBeenCalledWith('super_admin', 'platform_super_admin');
  });

});
