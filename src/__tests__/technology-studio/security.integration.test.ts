// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createRealDb, seedCompany, type RealDb } from '../../../__tests__/helpers/real-db';

const authContext = vi.hoisted(() => ({ authorization: '', companyId: '' }));
vi.mock('next/headers', () => ({
  headers: async () => {
    const values = new Headers();
    if (authContext.authorization) values.set('authorization', authContext.authorization);
    if (authContext.companyId) values.set('x-company-id', authContext.companyId);
    return values;
  },
  cookies: async () => ({ get: () => undefined }),
}));

let real: RealDb;
let companyA = '';
let companyB = '';
let superAdminId = '';
let superAdminToken = '';
let projectA = '';
let projectB = '';
let projectBGenericId = '';
let artifactB = '';
let workspaceA = '';
let apiKeyBId = '';

function setSession(token: string, companyId: string) {
  authContext.authorization = `Bearer ${token}`;
  authContext.companyId = companyId;
}

function studioRequest(url: string, method = 'GET', body?: unknown) {
  return new NextRequest(url, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeAll(async () => {
  process.env.JWT_SECRET = 'studio-security-test-secret-2026-12-02';
  process.env.ENCRYPTION_KEY = 'studio-security-test-encryption-key-2026';
  real = await createRealDb('alo-studio-security');
  expect(real.url.startsWith('file:')).toBe(true);
  expect(real.file).toContain('/tmp/alo-studio-security-');
  expect(process.env.DATABASE_URL).toBe(real.url);
  expect(process.env.PRISMA_SQLITE_ADAPTER).toBe('1');

  const companyOne = await seedCompany(real.db, 'Studio Security Tenant A');
  const companyTwo = await seedCompany(real.db, 'Studio Security Tenant B');
  companyA = companyOne.id;
  companyB = companyTwo.id;

  const admin = await real.db.user.create({
    data: {
      email: 'studio-platform-admin@security.test',
      name: 'Studio Platform Admin',
      passwordHash: 'not-used-by-session-tests',
      role: 'platform_super_admin',
      isActive: true,
    },
  });
  superAdminId = admin.id;
  await real.db.companyUser.create({ data: { companyId: companyA, userId: admin.id, role: 'owner' } });
  await real.db.companyUser.create({ data: { companyId: companyB, userId: admin.id, role: 'owner' } });

  const { createSessionToken } = await import('@/lib/auth');
  superAdminToken = await createSessionToken(admin.id);
  const projectsApi = await import('@/app/api/super-admin/technology-studio/projects/route');

  setSession(superAdminToken, companyA);
  const responseA = await projectsApi.POST(
    studioRequest('http://localhost/api/super-admin/technology-studio/projects', 'POST', {
      name: 'Tenant A Studio Project', mode: 'original', slug: 'tenant-a-studio', objective: 'Isolation test',
    }),
  );
  expect(responseA.status).toBe(201);
  projectA = (await responseA.json()).project.id as string;

  setSession(superAdminToken, companyB);
  const responseB = await projectsApi.POST(
    studioRequest('http://localhost/api/super-admin/technology-studio/projects', 'POST', {
      name: 'Tenant B Studio Project', mode: 'original', slug: 'tenant-b-studio', objective: 'Private tenant B objective',
    }),
  );
  expect(responseB.status).toBe(201);
  projectB = (await responseB.json()).project.id as string;

  const studioProjectB = await real.db.technologyStudioProject.findUniqueOrThrow({ where: { id: projectB } });
  projectBGenericId = studioProjectB.projectId!;
  const artifact = await real.db.artifact.create({
    data: {
      name: 'tenant-b-private-generated-asset', type: 'code', content: 'TENANT_B_PRIVATE_ASSET_CONTENT',
      size: 30, checksum: 'fixture-checksum', companyId: companyB, projectId: projectBGenericId, createdBy: admin.id,
    },
  });
  artifactB = artifact.id;

  await real.db.technologyStudioWorkspace.create({
    data: {
      id: 'studio-tenant-b-workspace', companyId: companyB, projectId: projectB, path: '/tmp/tenant-b-secret-workspace',
      branchName: 'studio/private', executionLogJson: '[{"secret":"TENANT_B_PRIVATE_LOG"}]',
      createdByUserId: admin.id, status: 'ready',
    },
  });
  await real.db.technologyStudioRun.create({
    data: {
      id: 'studio-tenant-b-run', companyId: companyB, projectId: projectB, runType: 'test', status: 'passed',
      summary: 'TENANT_B_PRIVATE_RUN', evidenceJson: '{"output":"TENANT_B_PRIVATE_EVIDENCE"}',
    },
  });
  await real.db.technologyStudioEvent.create({
    data: {
      id: 'studio-tenant-b-event', companyId: companyB, projectId: projectB, type: 'private.fixture',
      summary: 'TENANT_B_PRIVATE_EVENT', dataJson: '{"secret":"TENANT_B_PRIVATE_EVENT_DATA"}',
    },
  });
  await real.db.technologyStudioReleaseCandidate.create({
    data: {
      id: 'studio-tenant-b-candidate', companyId: companyB, projectId: projectB, version: '0.0.1', commitSha: 'abcdef1234567',
      artifactId: artifactB, artifactChecksum: 'fixture-checksum', deploymentTarget: 'staging',
      deploymentPlanJson: '{}', planHash: 'b'.repeat(64), createdByUserId: admin.id,
    },
  });

  const tenantBUser = await real.db.user.create({
    data: { email: 'studio-tenant-b-workspace-owner@security.test', name: 'Tenant B Workspace Owner', passwordHash: 'unused', role: 'admin', isActive: true },
  });
  await real.db.companyUser.create({ data: { companyId: companyB, userId: tenantBUser.id, role: 'owner' } });
  const aiWsA = await real.db.aiWorkspace.create({
    data: { id: 'studio-security-ai-ws-a', name: 'Tenant A AI Workspace', slug: 'studio-security-ai-ws-a', ownerId: admin.id, companyId: companyA, kind: 'team', status: 'active' },
  });
  const aiWsB = await real.db.aiWorkspace.create({
    data: { id: 'studio-security-ai-ws-b', name: 'Tenant B AI Workspace', slug: 'studio-security-ai-ws-b', ownerId: tenantBUser.id, companyId: companyB, kind: 'team', status: 'active' },
  });
  workspaceA = aiWsA.id;
  const keyB = await real.db.aiApiKey.create({
    data: {
      id: 'studio-security-key-b', workspaceId: aiWsB.id, name: 'Tenant B Secret Key', keyHash: 'b'.repeat(64),
      keyPrefix: 'alo_pk_tenant_b', keySuffix: 'secret', scopes: '["ai:chat","usage:read"]', createdBy: tenantBUser.id,
    },
  });
  apiKeyBId = keyB.id;
  await real.db.aiUsageRecord.create({
    data: { workspaceId: aiWsA.id, model: 'local-test', provider: 'test', totalTokens: 17, promptTokens: 10, completionTokens: 7, costUsd: 0.01, latencyMs: 5 },
  });
  await real.db.aiUsageRecord.create({
    data: { workspaceId: aiWsB.id, model: 'tenant-b-private-model', provider: 'tenant-b-private-provider', totalTokens: 9000, promptTokens: 5000, completionTokens: 4000, costUsd: 123.45, latencyMs: 500 },
  });
});

afterAll(async () => {
  authContext.authorization = '';
  authContext.companyId = '';
  await real?.cleanup();
});

describe('Technology Innovation Studio tenant boundaries through backend routes', () => {
  it('enforces the supported authorization contract on direct backend requests', async () => {
    const projectsApi = await import('@/app/api/super-admin/technology-studio/projects/route');

    // No session at all.
    setSession('', '');
    expect((await projectsApi.GET(studioRequest('http://localhost/api/super-admin/technology-studio/projects'))).status).toBe(401);

    // Authenticated platform user without Super Admin permission.
    const operator = await real.db.user.create({
      data: { email: 'studio-acceptance-admin@security.test', name: 'Studio Acceptance Admin', passwordHash: 'unused', role: 'admin', isActive: true },
    });
    await real.db.companyUser.create({ data: { companyId: companyA, userId: operator.id, role: 'owner' } });
    const { createSessionToken } = await import('@/lib/auth');
    const operatorToken = await createSessionToken(operator.id);
    setSession(operatorToken, companyA);
    expect((await projectsApi.GET(studioRequest('http://localhost/api/super-admin/technology-studio/projects'))).status).toBe(403);

    // A Super Admin token without an active company selection is not sufficient.
    setSession(superAdminToken, '');
    expect((await projectsApi.GET(studioRequest('http://localhost/api/super-admin/technology-studio/projects'))).status).toBe(403);

    // The supported combination succeeds; tenant context is resolved from auth headers/session.
    setSession(superAdminToken, companyA);
    const valid = await projectsApi.GET(studioRequest('http://localhost/api/super-admin/technology-studio/projects'));
    expect(valid.status).toBe(200);
    expect(JSON.stringify(await valid.json())).toContain(projectA);
  });

  it('conceals another tenant project and refuses direct read, update, and child-resource requests', async () => {
    const collection = await import('@/app/api/super-admin/technology-studio/projects/route');
    const projectRoute = await import('@/app/api/super-admin/technology-studio/projects/[id]/route');
    const workspaces = await import('@/app/api/super-admin/technology-studio/projects/[id]/workspaces/route');
    const runs = await import('@/app/api/super-admin/technology-studio/projects/[id]/runs/route');
    const events = await import('@/app/api/super-admin/technology-studio/projects/[id]/events/route');
    const candidates = await import('@/app/api/super-admin/technology-studio/projects/[id]/candidates/route');
    const context = { params: Promise.resolve({ id: projectB }) };

    setSession(superAdminToken, companyA);
    const list = await collection.GET(studioRequest('http://localhost/api/super-admin/technology-studio/projects'));
    expect(list.status).toBe(200);
    expect(JSON.stringify(await list.json())).not.toContain(projectB);

    expect((await projectRoute.GET(studioRequest(`http://localhost/api/super-admin/technology-studio/projects/${projectB}`), context)).status).toBe(404);
    const patch = await projectRoute.PATCH(
      studioRequest(`http://localhost/api/super-admin/technology-studio/projects/${projectB}`, 'PATCH', { name: 'attacker overwrite' }),
      context,
    );
    expect(patch.status).toBe(404);
    expect((await real.db.technologyStudioProject.findUniqueOrThrow({ where: { id: projectB } })).name).toBe('Tenant B Studio Project');

    expect((await workspaces.GET(studioRequest(`http://localhost/api/super-admin/technology-studio/projects/${projectB}/workspaces`), context)).status).toBe(404);
    expect((await runs.GET(studioRequest(`http://localhost/api/super-admin/technology-studio/projects/${projectB}/runs`), context)).status).toBe(404);
    expect((await events.GET(studioRequest(`http://localhost/api/super-admin/technology-studio/projects/${projectB}/events`), context)).status).toBe(404);
    expect((await candidates.GET(studioRequest(`http://localhost/api/super-admin/technology-studio/projects/${projectB}/candidates`), context)).status).toBe(404);

    // Project item has no DELETE handler; no destructive API is exposed.
    expect(Reflect.has(projectRoute, 'DELETE')).toBe(false);
  });

  it('rejects cross-tenant generated assets and refuses linking another tenant artifact to an owned project', async () => {
    const artifactRoute = await import('@/app/api/v1/artifacts/[id]/route');
    const candidateRoute = await import('@/app/api/super-admin/technology-studio/projects/[id]/candidates/route');
    setSession(superAdminToken, companyA);

    const assetResponse = await artifactRoute.GET(
      new NextRequest(`http://localhost/api/v1/artifacts/${artifactB}`, { headers: { authorization: `Bearer ${superAdminToken}` } }),
    );
    expect(assetResponse.status).toBe(403);
    expect(await assetResponse.text()).not.toContain('TENANT_B_PRIVATE_ASSET_CONTENT');

    const crossTenantCandidate = await candidateRoute.POST(
      studioRequest(`http://localhost/api/super-admin/technology-studio/projects/${projectA}/candidates`, 'POST', {
        version: '0.0.1', commitSha: 'abcdef1234567', artifactId: artifactB, deploymentTarget: 'staging', deploymentPlan: {},
      }),
      { params: Promise.resolve({ id: projectA }) },
    );
    expect(crossTenantCandidate.status).toBe(404);
    expect(await real.db.technologyStudioReleaseCandidate.count({ where: { companyId: companyA, projectId: projectA } })).toBe(0);
  });

  it('keeps platform API credentials and usage scoped to the authenticated AI workspace', async () => {
    const keysApi = await import('@/app/api/v1/platform/keys/route');
    const keyItemApi = await import('@/app/api/v1/platform/keys/[keyId]/route');
    const usageApi = await import('@/app/api/v1/platform/usage/route');
    const headers = { authorization: `Bearer ${superAdminToken}`, 'x-workspace-id': workspaceA };

    const keyList = await keysApi.GET(new NextRequest('http://localhost/api/v1/platform/keys', { headers }));
    expect(keyList.status).toBe(200);
    const keyListText = await keyList.text();
    expect(keyListText).not.toContain(apiKeyBId);
    expect(keyListText).not.toContain('Tenant B Secret Key');
    expect(keyListText).not.toContain('keyHash');

    const revokeForeignKey = await keyItemApi.DELETE(
      new NextRequest(`http://localhost/api/v1/platform/keys/${apiKeyBId}`, { method: 'DELETE', headers }),
      { params: Promise.resolve({ keyId: apiKeyBId }) },
    );
    expect(revokeForeignKey.status).toBe(404);
    expect((await real.db.aiApiKey.findUniqueOrThrow({ where: { id: apiKeyBId } })).revokedAt).toBeNull();

    const usage = await usageApi.GET(new NextRequest('http://localhost/api/v1/platform/usage?days=30', { headers }));
    expect(usage.status).toBe(200);
    const usageText = await usage.text();
    expect(usageText).toContain('"tokens":17');
    expect(usageText).not.toContain('tenant-b-private-model');
    expect(usageText).not.toContain('123.45');
  });

  it('uses only the implemented platform roles; company membership roles do not elevate Studio access', async () => {
    const projectRoute = await import('@/app/api/super-admin/technology-studio/projects/[id]/route');
    const companyRoles = ['owner', 'admin', 'manager', 'operator', 'employee'] as const;
    for (const companyRole of companyRoles) {
      const user = await real.db.user.create({
        data: {
          email: `studio-${companyRole}@security.test`, name: `Studio ${companyRole}`,
          passwordHash: 'not-used-by-session-tests', role: 'admin', isActive: true,
        },
      });
      await real.db.companyUser.create({ data: { companyId: companyA, userId: user.id, role: companyRole } });
      if (companyRole === 'employee') {
        await real.db.aiWorkspaceMember.create({ data: { workspaceId: workspaceA, userId: user.id, role: 'member' } });
      }
      const { createSessionToken } = await import('@/lib/auth');
      const token = await createSessionToken(user.id);
      setSession(token, companyA);
      const response = await projectRoute.GET(
        studioRequest(`http://localhost/api/super-admin/technology-studio/projects/${projectA}`),
        { params: Promise.resolve({ id: projectA }) },
      );
      expect(response.status, `company role ${companyRole} must not grant Studio platform access`).toBe(403);
    }

    // `viewer` is a defined global role but is not an internal Studio role.
    const viewer = await real.db.user.create({
      data: { email: 'studio-viewer@security.test', name: 'Studio Viewer', passwordHash: 'unused', role: 'viewer', isActive: true },
    });
    await real.db.companyUser.create({ data: { companyId: companyA, userId: viewer.id, role: 'employee' } });
    const { createSessionToken } = await import('@/lib/auth');
    const viewerToken = await createSessionToken(viewer.id);
    setSession(viewerToken, companyA);
    const deniedViewer = await projectRoute.GET(
      studioRequest(`http://localhost/api/super-admin/technology-studio/projects/${projectA}`),
      { params: Promise.resolve({ id: projectA }) },
    );
    expect([401, 403]).toContain(deniedViewer.status);
  });

  it('re-evaluates membership and current role for stale or revoked sessions', async () => {
    const projectsApi = await import('@/app/api/super-admin/technology-studio/projects/route');
    const { createSessionToken } = await import('@/lib/auth');
    const user = await real.db.user.create({
      data: { email: 'studio-revocation@security.test', name: 'Studio Revocation', passwordHash: 'unused', role: 'platform_super_admin', isActive: true },
    });
    const membership = await real.db.companyUser.create({ data: { companyId: companyA, userId: user.id, role: 'owner' } });
    const token = await createSessionToken(user.id);
    setSession(token, companyA);
    expect((await projectsApi.GET(studioRequest('http://localhost/api/super-admin/technology-studio/projects'))).status).toBe(200);

    await real.db.companyUser.delete({ where: { id: membership.id } });
    expect((await projectsApi.GET(studioRequest('http://localhost/api/super-admin/technology-studio/projects'))).status).toBe(401);

    await real.db.companyUser.create({ data: { companyId: companyA, userId: user.id, role: 'owner' } });
    await real.db.user.update({ where: { id: user.id }, data: { role: 'admin' } });
    expect((await projectsApi.GET(studioRequest('http://localhost/api/super-admin/technology-studio/projects'))).status).toBe(403);

    const revokedUser = await real.db.user.create({
      data: { email: 'studio-session-revoked@security.test', name: 'Revoked Session', passwordHash: 'unused', role: 'platform_super_admin', isActive: true },
    });
    await real.db.companyUser.create({ data: { companyId: companyA, userId: revokedUser.id, role: 'owner' } });
    const revokedToken = await createSessionToken(revokedUser.id);
    setSession(revokedToken, companyA);
    expect((await projectsApi.GET(studioRequest('http://localhost/api/super-admin/technology-studio/projects'))).status).toBe(200);
    const session = await real.db.session.findFirstOrThrow({ where: { userId: revokedUser.id } });
    await real.db.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    expect((await projectsApi.GET(studioRequest('http://localhost/api/super-admin/technology-studio/projects'))).status).toBe(401);
  });
});
