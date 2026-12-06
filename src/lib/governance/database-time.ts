/**
 * The database server's clock.
 *
 * Two values are compared to decide whether a session survived a platform-wide
 * revocation: the revocation floor stored in `Settings`, and the `createdAt`
 * column of the session row. They are written by different processes at
 * different times, so they must come from one clock — the database's. If either
 * side used an application host's clock, the answer would depend on how far
 * that host has drifted from the others: a fast host revokes sessions issued
 * after the stop, a slow one lets sessions issued before it survive.
 *
 * `UNIX_TIMESTAMP` (MySQL / MariaDB) and `julianday` (SQLite) both yield an
 * absolute epoch value, so the result does not depend on the connection's time
 * zone. A provider this platform does not run on is refused rather than
 * silently falling back to the application clock: a caller that cannot trust
 * the instant must not act on it.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import { db } from '@/lib/db';
import { isMySqlCompatible, parseDatasource } from '@/lib/production-database';

export type DatabaseTimeClient = PrismaClient | Prisma.TransactionClient;

export class DatabaseClockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseClockError';
  }
}

/** Current instant according to the database server, in milliseconds since the Unix epoch. */
export async function databaseNowMs(client: DatabaseTimeClient = db): Promise<number> {
  const datasource = parseDatasource(process.env.DATABASE_URL);
  // An unset URL resolves to the default SQLite file, exactly as `db.ts` does.
  const provider = datasource?.provider ?? 'sqlite';
  const sql = isMySqlCompatible(datasource)
    ? 'SELECT CAST(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000 AS SIGNED) AS nowMs'
    : provider === 'sqlite'
      ? "SELECT CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) AS nowMs"
      : null;
  if (!sql) {
    throw new DatabaseClockError(
      `The database clock cannot be read on a ${provider} datasource.`,
    );
  }

  let raw: unknown;
  try {
    // A constant statement with no parameters: nothing to interpolate.
    const rows = await client.$queryRawUnsafe<Array<{ nowMs: unknown }>>(sql);
    raw = rows?.[0]?.nowMs;
  } catch (error) {
    throw new DatabaseClockError(
      `The database clock could not be read: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
  }

  // MySQL returns a BIGINT as `bigint`; SQLite returns an INTEGER as `number`.
  const nowMs = typeof raw === 'bigint' || typeof raw === 'string' ? Number(raw) : raw;
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs) || nowMs <= 0) {
    throw new DatabaseClockError('The database clock returned an unusable value.');
  }
  return nowMs;
}
