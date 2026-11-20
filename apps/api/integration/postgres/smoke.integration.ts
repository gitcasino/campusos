import { describe, expect, it } from 'vitest';
import { subjectOffering } from '@campusos/db';
import { eq, sql } from 'drizzle-orm';
import { runAtomicBatch } from '../../src/db/batch';
import { offeringLockStatement } from '../../src/db/offeringLock';
import { createSession, withSessions } from './db';
import { seedBase } from './fixtures';

async function backendPid(db: ReturnType<typeof createSession>['db']) {
  const result = await db.execute(sql`select pg_backend_pid() as pid`);
  return (result as unknown as { rows: Array<{ pid: number }> }).rows[0].pid;
}

describe('local PostgreSQL harness', () => {
  it('applies migrations and runs repository SQL through a real transaction', async () => {
    const session = createSession();
    try {
      const fixture = await seedBase(session.db);
      const results = await runAtomicBatch(session.db, [
        offeringLockStatement(session.db),
        session.db.select().from(subjectOffering).where(eq(subjectOffering.id, fixture.offeringId)),
      ] as never);
      expect(results).toHaveLength(2);
      expect(results[1]).toHaveLength(1);
    } finally {
      await session.close();
    }
  });

  it('uses separate database sessions', async () => {
    await withSessions(2, async ([first, second]) => {
      const fixture = await seedBase(first.db);
      const [firstPid, secondPid] = await Promise.all([backendPid(first.db), backendPid(second.db)]);
      expect(firstPid).not.toBe(secondPid);
      const rows = await second.db.select().from(subjectOffering).where(eq(subjectOffering.courseId, fixture.courseId));
      expect(rows).toHaveLength(2);
    });
  });
});
