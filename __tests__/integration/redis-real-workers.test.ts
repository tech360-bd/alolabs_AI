// @vitest-environment node
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectRedis, disconnectRedis, isRedisConnected } from '@/lib/redis';

const workerScript = 'tests/redis/rate-limit-worker.ts';
const redisUrl = process.env.REDIS_URL;
const redisTests = redisUrl ? describe : describe.skip;

if (!redisUrl) console.warn('[redis-real-workers] SKIPPED: REDIS_URL is not set; real Redis behavior is not verified.');

async function runWorker(key: string, limit: number, attempts: number): Promise<{ allowed: number; denied: number; backend: string; version: string }> {
  // Use the same Node runtime as the CI test runner. Bun does not implement
  // Node's `node:sqlite` module, which the worker's Prisma health-record path
  // uses when the optional better-sqlite3 native addon is unavailable.
  const child = spawn(process.execPath, ['--import', 'tsx', workerScript, key, String(limit), String(attempts)], {
    cwd: process.cwd(),
    env: { ...process.env, REDIS_URL: redisUrl },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
  const [code] = await once(child, 'close') as [number | null];
  if (code !== 0) throw new Error(`Redis worker exited ${code}: ${stderr.slice(-2000)}`);
  return JSON.parse(stdout) as { allowed: number; denied: number; backend: string; version: string };
}

redisTests('real Redis integration across independent application processes', () => {
  let serverVersion = '';

  beforeAll(async () => {
    const result = await connectRedis();
    if (!result.success) throw new Error(`Disposable Redis service is not reachable: ${result.error ?? 'unknown error'}`);
    serverVersion = result.version ?? 'unknown';
    expect(isRedisConnected()).toBe(true);
  });

  afterAll(async () => {
    await disconnectRedis();
  });

  it('enforces one shared atomic limit under concurrent independent workers', async () => {
    const key = `ci-distributed:${randomUUID()}`;
    const [workerA, workerB] = await Promise.all([
      runWorker(key, 3, 5),
      runWorker(key, 3, 5),
    ]);
    expect(workerA.backend).toBe('redis');
    expect(workerB.backend).toBe('redis');
    expect(workerA.version).toBe(serverVersion);
    expect(workerB.version).toBe(serverVersion);
    expect(workerA.allowed + workerB.allowed).toBe(3);
    expect(workerA.denied + workerB.denied).toBe(7);
  });

  it('isolates distinct tenant-scoped keys across workers', async () => {
    const keyBase = `ci-tenant-isolation:${randomUUID()}`;
    const [tenantA, tenantB] = await Promise.all([
      runWorker(`${keyBase}:tenant-a`, 1, 3),
      runWorker(`${keyBase}:tenant-b`, 1, 3),
    ]);
    expect(tenantA.allowed).toBe(1);
    expect(tenantA.denied).toBe(2);
    expect(tenantB.allowed).toBe(1);
    expect(tenantB.denied).toBe(2);
  });

  it('reports connection loss and recovers after switching back to the disposable Redis service', async () => {
    const goodUrl = redisUrl!;
    await disconnectRedis();
    process.env.REDIS_URL = 'redis://127.0.0.1:1';
    const failed = await connectRedis();
    expect(failed.success).toBe(false);
    expect(isRedisConnected()).toBe(false);

    process.env.REDIS_URL = goodUrl;
    const recovered = await connectRedis();
    expect(recovered.success).toBe(true);
    expect(recovered.version).toBe(serverVersion);
    expect(isRedisConnected()).toBe(true);

    const key = `ci-after-reconnect:${randomUUID()}`;
    const response = await runWorker(key, 1, 2);
    expect(response.allowed).toBe(1);
    expect(response.denied).toBe(1);
  }, 20_000);
});
