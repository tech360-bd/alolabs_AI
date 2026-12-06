import { beforeEach, describe, expect, it, vi } from 'vitest';

const { db } = vi.hoisted(() => ({
  db: {
    companyUser: { findFirst: vi.fn() },
    aiWorkspace: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    aiProject: { findFirst: vi.fn(), create: vi.fn() },
    aiApiKey: { create: vi.fn() },
  },
}));

vi.mock('@/lib/db', () => ({ db }));

import { provisionDefaultWorkspace } from '@/lib/platform/workspaces';

describe('provisionDefaultWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not mint a replacement key when the workspace already exists', async () => {
    db.aiWorkspace.findFirst.mockResolvedValue({
      id: 'workspace-existing',
      companyId: 'company-a',
      projects: [{ id: 'project-existing' }],
    });

    const result = await provisionDefaultWorkspace('user-a', 'A User', { companyId: 'company-a' });

    expect(result).toMatchObject({
      workspaceId: 'workspace-existing',
      projectId: 'project-existing',
      created: false,
      apiKey: null,
    });
    expect(db.aiApiKey.create).not.toHaveBeenCalled();
  });

  it('honors withApiKey false for a newly created workspace', async () => {
    db.aiWorkspace.findFirst.mockResolvedValue(null);
    db.aiWorkspace.findUnique.mockResolvedValue(null);
    db.aiWorkspace.create.mockResolvedValue({ id: 'workspace-new' });
    db.aiProject.findFirst.mockResolvedValue(null);
    db.aiProject.create.mockResolvedValue({
      id: 'project-new',
      name: 'Default project',
      slug: 'default-project',
    });

    const result = await provisionDefaultWorkspace('user-a', 'A User', {
      companyId: 'company-a',
      withApiKey: false,
    });

    expect(result).toMatchObject({
      workspaceId: 'workspace-new',
      projectId: 'project-new',
      created: true,
      apiKey: null,
    });
    expect(db.aiApiKey.create).not.toHaveBeenCalled();
  });

  it('still mints the initial key by default for a newly created workspace', async () => {
    db.aiWorkspace.findFirst.mockResolvedValue(null);
    db.aiWorkspace.findUnique.mockResolvedValue(null);
    db.aiWorkspace.create.mockResolvedValue({ id: 'workspace-new' });
    db.aiProject.findFirst.mockResolvedValue(null);
    db.aiProject.create.mockResolvedValue({
      id: 'project-new',
      name: 'Default project',
      slug: 'default-project',
    });
    db.aiApiKey.create.mockResolvedValue({ id: 'key-new' });

    const result = await provisionDefaultWorkspace('user-a', 'A User', { companyId: 'company-a' });

    expect(result.created).toBe(true);
    expect(result.apiKey?.id).toBe('key-new');
    expect(result.apiKey?.plaintext).toMatch(/^alo_/);
    expect(db.aiApiKey.create).toHaveBeenCalledTimes(1);
  });
});
