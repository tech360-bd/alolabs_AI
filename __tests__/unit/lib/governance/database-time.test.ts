// @vitest-environment node
/**
 * `databaseNowMs` — the database server's clock.
 *
 * The platform-wide session revocation compares two values written by different
 * processes: the revocation floor in `Settings` and the `createdAt` column of
 * each session row. Both now come from this function, so a host whose clock has
 * drifted can no longer decide who gets logged out. That makes the function
 * security-relevant, and three of its properties are load-bearing:
 *
 *   - the value is milliseconds since the Unix epoch on both supported engines
 *     (`UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000` on MySQL/MariaDB,
 *     `julianday('now')` scaled by 86400000 on SQLite), so neither side of the
 *     comparison can be off by a factor of 1000;
 *   - a provider this platform does not run on is refused rather than answered
 *     from the application clock;
 *   - a failed query or an unusable value throws `DatabaseClockError` and is
 *     never replaced by `Date.now()`: a caller that cannot trust the instant
 *     must not act on it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const shared = vi.hoisted(() => ({
  query: vi.fn(async () => [{ nowMs: 4242 }]),
}));

vi.mock('@/lib/db', () => ({ db: { $queryRawUnsafe: shared.query } }));

import { DatabaseClockError, databaseNowMs } from '@/lib/governance/database-time';

const ORIGINAL_URL = process.env.DATABASE_URL;

type FakeClient = { $queryRawUnsafe: ReturnType<typeof vi.fn> };

function clientReturning(rows: unknown[]): FakeClient {
  return { $queryRawUnsafe: vi.fn(async () => rows) };
}

function sqlOf(client: FakeClient): string {
  expect(client.$queryRawUnsafe).toHaveBeenCalledTimes(1);
  return String(client.$queryRawUnsafe.mock.calls[0][0]);
}

afterEach(() => {
  if (ORIGINAL_URL === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = ORIGINAL_URL;
  shared.query.mockClear();
});

describe('databaseNowMs', () => {
  it('reads the MySQL clock in milliseconds', async () => {
    process.env.DATABASE_URL = 'mysql://user:secret@db.internal:3306/alolabs';
    const client = clientReturning([{ nowMs: 1767225600123n }]);

    await expect(databaseNowMs(client as never)).resolves.toBe(1767225600123);

    const sql = sqlOf(client);
    expect(sql).toContain('UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))');
    // Seconds would put the floor in 1970 and the session rows in 2026.
    expect(sql).toContain('* 1000');
    expect(sql).toContain('AS nowMs');
    // A constant statement with nothing interpolated.
    expect(sql).not.toContain('secret');
  });

  it('uses the same statement for MariaDB', async () => {
    process.env.DATABASE_URL = 'mariadb://user:secret@db.internal:3306/alolabs';
    const client = clientReturning([{ nowMs: 1767225600123 }]);

    await expect(databaseNowMs(client as never)).resolves.toBe(1767225600123);
    expect(sqlOf(client)).toContain('UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))');
  });

  it('coerces a BIGINT returned as a string', async () => {
    process.env.DATABASE_URL = 'mysql://user:secret@db.internal:3306/alolabs';
    const client = clientReturning([{ nowMs: '1767225600123' }]);

    await expect(databaseNowMs(client as never)).resolves.toBe(1767225600123);
  });

  it('reads the SQLite clock in milliseconds', async () => {
    process.env.DATABASE_URL = 'file:./db/custom.db';
    const client = clientReturning([{ nowMs: 1767225600123 }]);

    await expect(databaseNowMs(client as never)).resolves.toBe(1767225600123);

    const sql = sqlOf(client);
    expect(sql).toContain("julianday('now')");
    // Days since the epoch, scaled to milliseconds.
    expect(sql).toContain('86400000');
    expect(sql).toContain('AS nowMs');
  });

  it('treats an unset DATABASE_URL as SQLite, exactly as the client factory does', async () => {
    delete process.env.DATABASE_URL;
    const client = clientReturning([{ nowMs: 1767225600123 }]);

    await expect(databaseNowMs(client as never)).resolves.toBe(1767225600123);
    expect(sqlOf(client)).toContain("julianday('now')");
  });

  it('uses the shared client when no client is passed', async () => {
    process.env.DATABASE_URL = 'mysql://user:secret@db.internal:3306/alolabs';

    await expect(databaseNowMs()).resolves.toBe(4242);
    expect(shared.query).toHaveBeenCalledTimes(1);
  });

  it('refuses a provider this platform does not run on, without querying', async () => {
    process.env.DATABASE_URL = 'postgresql://user:secret@db.internal:5432/alolabs';
    const client = clientReturning([{ nowMs: 1767225600123 }]);

    await expect(databaseNowMs(client as never)).rejects.toBeInstanceOf(DatabaseClockError);
    await expect(databaseNowMs(client as never)).rejects.toThrow(/postgresql/);
    expect(client.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  it('refuses an unrecognised datasource scheme, without querying', async () => {
    process.env.DATABASE_URL = 'redis://cache.internal:6379/0';
    const client = clientReturning([{ nowMs: 1767225600123 }]);

    await expect(databaseNowMs(client as never)).rejects.toBeInstanceOf(DatabaseClockError);
    expect(client.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  it('fails when the query fails instead of falling back to the application clock', async () => {
    process.env.DATABASE_URL = 'mysql://user:secret@db.internal:3306/alolabs';
    const client: FakeClient = {
      $queryRawUnsafe: vi.fn(async () => {
        throw new Error('connection reset by peer');
      }),
    };

    await expect(databaseNowMs(client as never)).rejects.toBeInstanceOf(DatabaseClockError);
    await expect(databaseNowMs(client as never)).rejects.toThrow(/connection reset by peer/);
  });

  it.each([
    ['no rows', []],
    ['a row without the column', [{}]],
    ['null', [{ nowMs: null }]],
    ['a non-numeric string', [{ nowMs: 'not-a-number' }]],
    ['zero', [{ nowMs: 0 }]],
    ['a negative value', [{ nowMs: -1 }]],
    ['NaN', [{ nowMs: Number.NaN }]],
    ['Infinity', [{ nowMs: Number.POSITIVE_INFINITY }]],
  ])('fails on an unusable value: %s', async (_label, rows) => {
    process.env.DATABASE_URL = 'mysql://user:secret@db.internal:3306/alolabs';
    const client = clientReturning(rows as unknown[]);

    await expect(databaseNowMs(client as never)).rejects.toBeInstanceOf(DatabaseClockError);
  });
});
