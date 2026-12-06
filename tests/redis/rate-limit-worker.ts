import { connectRedis, disconnectRedis } from '../../src/lib/redis';
import { checkLimit } from '../../src/lib/security/rate-limiter';

const [key, rawLimit, rawAttempts] = process.argv.slice(2);
const limit = Number(rawLimit);
const attempts = Number(rawAttempts);

if (!key || !Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(attempts) || attempts < 1) {
  throw new Error('Expected key, positive limit, and positive attempt count.');
}
if (!process.env.REDIS_URL) throw new Error('REDIS_URL must point to the disposable CI Redis service.');

async function main(): Promise<void> {
  const connection = await connectRedis();
  if (!connection.success) throw new Error(`Redis worker could not connect: ${connection.error ?? 'unknown error'}`);

  try {
    const results = [];
    for (let i = 0; i < attempts; i++) results.push(await checkLimit(key, limit, 60_000));
    process.stdout.write(JSON.stringify({
      allowed: results.filter((item) => item.allowed).length,
      denied: results.filter((item) => !item.allowed).length,
      backend: 'redis',
      version: connection.version,
    }));
  } finally {
    await disconnectRedis();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Redis worker failed.');
  process.exitCode = 1;
});
