import { sql } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAtomicBatch } from '../../src/db/batch';
import { createSession, postgresUrl, type LocalSession } from './db';

const LOCK_KEY = 913_742;

function errorCode(reason: unknown) {
  return typeof reason === 'object' && reason !== null && 'code' in reason
    ? String((reason as { code: unknown }).code)
    : undefined;
}

let session: LocalSession;

beforeAll(() => {
  session = createSession(postgresUrl(), 1);
});

afterAll(async () => {
  await session.close();
});

describe('request and database deadlines against disposable PostgreSQL', () => {
  it('enforces statement_timeout on a long-running atomic statement', async () => {
    await expect(
      runAtomicBatch(
        session.db,
        [session.db.execute(sql`select pg_sleep(1)`)],
        { statementMs: 50, lockMs: 1_000 }
      )
    ).rejects.toSatisfy((error: unknown) => errorCode(error) === '57014');
  });

  it('rolls back earlier statements when a timed-out atomic statement fails', async () => {
    await session.db.execute(
      sql`create temp table campusos_deadline_probe (id integer) on commit preserve rows`
    );
    try {
      await expect(
        runAtomicBatch(
          session.db,
          [
            session.db.execute(sql`insert into campusos_deadline_probe (id) values (1)`),
            session.db.execute(sql`select pg_sleep(1)`),
          ],
          { statementMs: 50, lockMs: 1_000 }
        )
      ).rejects.toSatisfy((error: unknown) => errorCode(error) === '57014');

      const result = await session.db.execute(
        sql`select count(*)::text as count from campusos_deadline_probe`
      );
      expect((result.rows as Array<{ count: string }>)[0]?.count).toBe('0');
    } finally {
      await session.db.execute(sql`drop table if exists campusos_deadline_probe`);
    }
  });

  it('enforces lock_timeout while another session holds the lock', async () => {
    const blocker = new Client({ connectionString: postgresUrl() });
    await blocker.connect();
    await blocker.query('begin');
    await blocker.query('select pg_advisory_xact_lock($1)', [LOCK_KEY]);
    try {
      await expect(
        runAtomicBatch(
          session.db,
          [session.db.execute(sql`select pg_advisory_xact_lock(${LOCK_KEY})`)],
          { statementMs: 2_000, lockMs: 100 }
        )
      ).rejects.toSatisfy((error: unknown) => errorCode(error) === '55P03');
    } finally {
      await blocker.query('rollback');
      await blocker.end();
    }
  });

  it('does not leak transaction-local deadlines to pooled sessions', async () => {
    await session.db.execute(sql`reset statement_timeout`);
    await session.db.execute(sql`reset lock_timeout`);

    await runAtomicBatch(session.db, [session.db.execute(sql`select 1`)], {
      statementMs: 50,
      lockMs: 50,
    });
    await session.db.execute(sql`select pg_sleep(0.2)`);

    const statementTimeout = await session.db.execute(sql`show statement_timeout`);
    const lockTimeout = await session.db.execute(sql`show lock_timeout`);
    expect((statementTimeout.rows as Array<{ statement_timeout: string }>)[0]?.statement_timeout).toBe('0');
    expect((lockTimeout.rows as Array<{ lock_timeout: string }>)[0]?.lock_timeout).toBe('0');
  });
});
