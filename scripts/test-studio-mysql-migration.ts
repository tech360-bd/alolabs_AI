import { randomUUID } from 'node:crypto';
import { db } from '../src/lib/db';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const testUrl = process.env.MYSQL_TEST_URL;
assert(process.env.GITHUB_ACTIONS === 'true', 'This migration acceptance script is CI-only.');
assert(process.env.MYSQL_DATABASE === 'alolabs_test', 'Refusing a non-disposable database name.');
assert(process.env.MYSQL_USER === 'agentos_ci', 'Refusing a non-CI database account.');
assert(testUrl, 'MYSQL_TEST_URL is required.');
const parsed = new URL(testUrl);
assert(parsed.protocol === 'mysql:' && ['127.0.0.1', 'localhost'].includes(parsed.hostname) && parsed.port === '3306' && parsed.pathname === '/alolabs_test', 'Refusing a non-local alolabs_test MySQL URL.');
assert(process.env.DATABASE_URL === testUrl, 'DATABASE_URL must match the disposable MySQL URL.');

const nonce = randomUUID().replaceAll('-', '');
const companyAId = `studio-mysql-a-${nonce}`;
const companyBId = `studio-mysql-b-${nonce}`;
const projectAId = `studio-mysql-project-a-${nonce}`;
const projectBId = `studio-mysql-project-b-${nonce}`;
const rollbackProjectId = `studio-mysql-rollback-${nonce}`;
const userId = `studio-mysql-user-${nonce}`;
let companyAExists = false;
let companyBExists = false;
let userExists = false;

async function main() {
  const versionRows = await db.$queryRaw<Array<{ version: string }>>`SELECT VERSION() AS version`;
  const serverVersion = versionRows[0]?.version ?? 'unknown';
  assert(/^(8\.|5\.7\.|10\.)/.test(serverVersion), `Unsupported disposable MySQL/MariaDB version: ${serverVersion}`);

  const studioTables = await db.$queryRaw<Array<{ tableName: string }>>`
    SELECT TABLE_NAME AS tableName FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'TechnologyStudio%'
  `;
  assert(studioTables.length === 11, `Expected all 11 Studio migration tables; found ${studioTables.length}`);

  const projectIndexes = await db.$queryRaw<Array<{ indexName: string; nonUnique: bigint | number }>>`
    SELECT INDEX_NAME AS indexName, MIN(NON_UNIQUE) AS nonUnique
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'TechnologyStudioProject'
    GROUP BY INDEX_NAME
  `;
  const indexNames = new Set(projectIndexes.map((row) => row.indexName));
  assert(indexNames.has('TechnologyStudioProject_companyId_slug_key'), 'Studio tenant/slug unique index is missing.');
  assert(indexNames.has('TechnologyStudioProject_companyId_status_idx'), 'Studio company/status index is missing.');
  assert(Number(projectIndexes.find((row) => row.indexName === 'TechnologyStudioProject_companyId_slug_key')?.nonUnique) === 0, 'Studio company/slug constraint is not unique.');

  const sessionForeignKeys = await db.$queryRaw<Array<{ constraintName: string }>>`
    SELECT CONSTRAINT_NAME AS constraintName FROM information_schema.REFERENTIAL_CONSTRAINTS
    WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'Session' AND CONSTRAINT_NAME = 'Session_userId_fkey'
  `;
  assert(sessionForeignKeys.length === 1, 'Baseline Session.userId foreign key is missing.');

  await db.company.create({ data: { id: companyAId, name: 'Studio MySQL Tenant A', slug: `studio-mysql-a-${nonce}` } });
  companyAExists = true;
  await db.company.create({ data: { id: companyBId, name: 'Studio MySQL Tenant B', slug: `studio-mysql-b-${nonce}` } });
  companyBExists = true;
  await db.user.create({ data: { id: userId, email: `studio-mysql-${nonce}@test.invalid`, name: 'Disposable Studio MySQL Actor', passwordHash: 'not-a-secret' } });
  userExists = true;

  await db.technologyStudioProject.createMany({
    data: [
      { id: projectAId, companyId: companyAId, slug: `project-${nonce}`, name: 'Tenant A Project', createdByUserId: userId, objective: 'Disposable MySQL tenant isolation' },
      { id: projectBId, companyId: companyBId, slug: `project-${nonce}`, name: 'Tenant B Project', createdByUserId: userId, objective: 'Separate tenant fixture' },
    ],
  });

  const tenantAProjects = await db.technologyStudioProject.findMany({ where: { companyId: companyAId } });
  assert(tenantAProjects.length === 1 && tenantAProjects[0].id === projectAId, 'Company-scoped Studio query exposed a different tenant.');
  const tenantBProjects = await db.technologyStudioProject.findMany({ where: { companyId: companyBId } });
  assert(tenantBProjects.length === 1 && tenantBProjects[0].id === projectBId, 'Tenant B fixture was not isolated.');

  let duplicateRejected = false;
  try {
    await db.technologyStudioProject.create({ data: { companyId: companyAId, slug: `project-${nonce}`, name: 'Duplicate slug', createdByUserId: userId, objective: 'Unique constraint probe' } });
  } catch (error) {
    duplicateRejected = Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'P2002');
  }
  assert(duplicateRejected, 'Duplicate company/slug was not rejected by the real MySQL unique constraint.');

  let transactionRolledBack = false;
  try {
    await db.$transaction(async (tx) => {
      await tx.technologyStudioProject.create({ data: { id: rollbackProjectId, companyId: companyAId, slug: `rollback-${nonce}`, name: 'Rollback probe', createdByUserId: userId, objective: 'Must not persist' } });
      throw new Error('intentional disposable transaction rollback');
    });
  } catch (error) {
    transactionRolledBack = error instanceof Error && error.message.includes('intentional disposable transaction rollback');
  }
  assert(transactionRolledBack, 'The controlled transaction did not roll back as expected.');
  assert(await db.technologyStudioProject.count({ where: { id: rollbackProjectId } }) === 0, 'Rolled-back Studio row persisted.');

  let foreignKeyRejected = false;
  try {
    await db.session.create({ data: { id: `studio-invalid-session-${nonce}`, userId: `missing-user-${nonce}`, tokenHash: `studio-invalid-token-${nonce}`, expiresAt: new Date(Date.now() + 60_000) } });
  } catch (error) {
    foreignKeyRejected = Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'P2003');
  }
  assert(foreignKeyRejected, 'Baseline Session.userId foreign key did not reject an orphan session.');

  console.log(JSON.stringify({
    status: 'PASS',
    database: parsed.hostname + parsed.pathname,
    serverVersion,
    studioTableCount: studioTables.length,
    verifiedIndexes: ['TechnologyStudioProject_companyId_slug_key', 'TechnologyStudioProject_companyId_status_idx'],
    baselineForeignKey: 'Session_userId_fkey',
    tenantRowsScoped: true,
    duplicateUniqueRejected: true,
    transactionRollback: true,
    orphanForeignKeyRejected: true,
  }));
}

main().finally(async () => {
  try {
    if (companyAExists) await db.technologyStudioProject.deleteMany({ where: { companyId: companyAId } });
    if (companyBExists) await db.technologyStudioProject.deleteMany({ where: { companyId: companyBId } });
    if (companyAExists) await db.company.delete({ where: { id: companyAId } });
    if (companyBExists) await db.company.delete({ where: { id: companyBId } });
    if (userExists) await db.user.delete({ where: { id: userId } });
  } finally {
    await db.$disconnect();
  }
}).catch((error: unknown) => {
  console.error('Disposable Studio MySQL acceptance failed:', error instanceof Error ? error.message : 'unknown error');
  process.exitCode = 1;
});
