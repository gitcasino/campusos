import { and, eq, sql } from 'drizzle-orm';
import { Client } from 'pg';
import { describe, expect, it } from 'vitest';
import { auditEvent, circular, feeRecord, result } from '@campusos/db';
import { runAtomicBatch } from '../../src/db/batch';
import type { Database } from '../../src/db/client';
import {
  ADVISORY_RESOURCE_NAMESPACE,
  advisoryKey,
  resourceLockStatement,
  resourceLockStatements,
} from '../../src/db/offeringLock';
import { createResult } from '../../src/services/learning';
import { createCircular, createFee, deleteCircular } from '../../src/services/ops';
import { createSession, postgresUrl, withSessions } from './db';
import { adminCtx, countAuditEvents, seedBase } from './fixtures';

const DEADLINES = { statementMs: 5_000, lockMs: 5_000 } as const;
const AUDIT_FAILURE_REQUEST = 'req-advisory-audit-fail';
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function errorCode(reason: unknown) {
  return typeof reason === 'object' && reason !== null && 'code' in reason
    ? String((reason as { code: unknown }).code)
    : undefined;
}

function trackSettlement(promise: Promise<unknown>) {
  let settled = false;
  void promise.then(
    () => { settled = true; },
    () => { settled = true; }
  );
  return () => settled;
}

function auditRowsForRequest(db: Database, requestId: string) {
  return db.select().from(auditEvent).where(eq(auditEvent.requestId, requestId));
}

async function withHeldAdvisoryKey(key: number, run: (_release: () => Promise<void>) => Promise<void>) {
  const client = new Client({ connectionString: postgresUrl() });
  await client.connect();
  await client.query('begin');
  await client.query('select pg_advisory_xact_lock($1, $2)', [ADVISORY_RESOURCE_NAMESPACE, key]);
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    try {
      await client.query('commit');
    } finally {
      await client.end();
    }
  };
  try {
    await run(release);
  } finally {
    if (!released) {
      await client.query('rollback');
      await client.end();
    }
  }
}

async function installAuditFailureTrigger(db: Database) {
  await db.execute(sql`
    create or replace function fail_advisory_audit() returns trigger language plpgsql as $$
    begin
      if new.request_id = 'req-advisory-audit-fail' then
        raise exception 'forced audit failure';
      end if;
      return new;
    end;
    $$
  `);
  await db.execute(sql`
    create trigger fail_advisory_audit before insert on audit_event
    for each row execute function fail_advisory_audit()
  `);
}

async function removeAuditFailureTrigger(db: Database) {
  await db.execute(sql`drop trigger if exists fail_advisory_audit on audit_event`);
  await db.execute(sql`drop function if exists fail_advisory_audit()`);
}

describe('advisory lock key granularity at the PostgreSQL boundary', () => {
  it('blocks the same resource key while a different key proceeds', async () => {
    const key = advisoryKey('integration', 'blocking');
    const otherKey = advisoryKey('integration', 'independent');
    expect(otherKey).not.toBe(key);

    await withHeldAdvisoryKey(key, async (release) => {
      await withSessions(2, async ([first, second]) => {
        const blocked = runAtomicBatch(
          first.db,
          [resourceLockStatement(first.db, key)],
          DEADLINES
        );
        const isSettled = trackSettlement(blocked);

        await expect(runAtomicBatch(
          second.db,
          [resourceLockStatement(second.db, otherKey)],
          DEADLINES
        )).resolves.toHaveLength(1);

        await delay(100);
        expect(isSettled()).toBe(false);
        await release();
        await expect(blocked).resolves.toHaveLength(1);
      });
    });
  });

  it('sorts multi-key acquisition so reversed callers cannot deadlock', async () => {
    const keys = [advisoryKey('integration', 'multi-a'), advisoryKey('integration', 'multi-b')];
    expect(keys[0]).not.toBe(keys[1]);

    await withSessions(2, async ([first, second]) => {
      const results = await Promise.all([
        runAtomicBatch(first.db, resourceLockStatements(first.db, keys), DEADLINES),
        runAtomicBatch(second.db, resourceLockStatements(second.db, [...keys].reverse()), DEADLINES),
      ]);
      expect(results.map((batch) => batch.length)).toEqual([2, 2]);
    });
  });

  it('serializes fee creation on the fee key and preserves the DB-04 unique row', async () => {
    const seeder = createSession();
    let outcomes: PromiseSettledResult<Awaited<ReturnType<typeof createFee>>>[] = [];
    try {
      const fixture = await seedBase(seeder.db);
      const input = {
        studentId: fixture.studentId,
        feeType: 'tuition' as const,
        academicTerm: fixture.academicTerm,
        amountDue: 100,
        dueDate: '2999-12-31',
      };
      const feeKey = advisoryKey('fee', input.studentId, input.feeType, input.academicTerm);

      await withHeldAdvisoryKey(feeKey, async (release) => {
        await withSessions(2, async ([first, second]) => {
          const attempts = [
            createFee(adminCtx(first.db, fixture, 'req-fee-key-a'), input),
            createFee(adminCtx(second.db, fixture, 'req-fee-key-b'), input),
          ];
          const settled = attempts.map(trackSettlement);
          await delay(100);
          expect(settled.some((check) => check())).toBe(false);
          await release();
          outcomes = await Promise.allSettled(attempts);
        });
      });

      expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
      const winner = outcomes.find((outcome) => outcome.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof createFee>>>;
      const rejectedIndex = outcomes.findIndex((outcome) => outcome.status === 'rejected');
      const rejected = outcomes[rejectedIndex] as PromiseRejectedResult;
      expect(errorCode(rejected.reason)).toBe('DUPLICATE_FEE');
      expect(rejected.reason).toMatchObject({ details: { existingFeeId: winner.value.id } });

      const rows = await seeder.db.select().from(feeRecord).where(and(
        eq(feeRecord.studentId, input.studentId),
        eq(feeRecord.feeType, input.feeType),
        eq(feeRecord.academicTerm, input.academicTerm),
      ));
      expect(rows).toHaveLength(1);
      expect(await countAuditEvents(seeder.db, 'fee.created', winner.value.id)).toBe(1);
      const losingRequest = rejectedIndex === 0 ? 'req-fee-key-a' : 'req-fee-key-b';
      expect(await auditRowsForRequest(seeder.db, losingRequest)).toEqual([]);
    } finally {
      await seeder.close();
    }
  });

  it('serializes result creation on the result key and keeps the transactional audit row', async () => {
    const seeder = createSession();
    try {
      const fixture = await seedBase(seeder.db);
      const input = {
        studentId: fixture.studentId,
        subjectId: fixture.subjectId,
        academicTerm: fixture.academicTerm,
        assessmentType: 'exam' as const,
        marksObtained: 80,
        maxMarks: 100,
      };
      const resultKey = advisoryKey('result', input.studentId, input.subjectId, input.assessmentType);

      await withHeldAdvisoryKey(resultKey, async (release) => {
        await withSessions(2, async ([first, second]) => {
          const attempts = [
            createResult(adminCtx(first.db, fixture, 'req-result-key-a'), input),
            createResult(adminCtx(second.db, fixture, 'req-result-key-b'), input),
          ];
          const settled = attempts.map(trackSettlement);
          await delay(100);
          expect(settled.some((check) => check())).toBe(false);
          await release();
          const outcomes = await Promise.allSettled(attempts);
          expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
          expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
        });
      });

      const rows = await seeder.db.select().from(result).where(and(
        eq(result.studentId, input.studentId),
        eq(result.subjectId, input.subjectId),
        eq(result.assessmentType, input.assessmentType),
      ));
      expect(rows).toHaveLength(1);
      expect(await countAuditEvents(seeder.db, 'result.created', rows[0].id)).toBe(1);
    } finally {
      await seeder.close();
    }
  });

  it('rolls back a result write when its guarded audit fails', async () => {
    const session = createSession();
    try {
      const fixture = await seedBase(session.db);
      const input = {
        studentId: fixture.studentId,
        subjectId: fixture.subjectId,
        academicTerm: fixture.academicTerm,
        assessmentType: 'quiz' as const,
        marksObtained: 70,
        maxMarks: 100,
      };
      await installAuditFailureTrigger(session.db);
      await expect(
        createResult(adminCtx(session.db, fixture, AUDIT_FAILURE_REQUEST), input)
      ).rejects.toThrow(/forced audit failure/);
      expect(await auditRowsForRequest(session.db, AUDIT_FAILURE_REQUEST)).toEqual([]);
      expect(await session.db.select().from(result).where(and(
        eq(result.studentId, input.studentId),
        eq(result.subjectId, input.subjectId),
        eq(result.assessmentType, input.assessmentType),
      ))).toEqual([]);
      await removeAuditFailureTrigger(session.db);

      const created = await createResult(adminCtx(session.db, fixture, 'req-result-audit-ok'), input);
      expect(await countAuditEvents(session.db, 'result.created', created.id)).toBe(1);
    } finally {
      await removeAuditFailureTrigger(session.db);
      await session.close();
    }
  });

  it('serializes circular deletion on the circular key and keeps audit failure atomic', async () => {
    const session = createSession();
    try {
      const fixture = await seedBase(session.db);
      const created = await createCircular(adminCtx(session.db, fixture), {
        title: 'Advisory lock notice',
        body: 'Narrow circular lock target',
        state: 'draft',
      });
      const circularKey = advisoryKey('circular', created.id);

      await withHeldAdvisoryKey(circularKey, async (release) => {
        await withSessions(1, async ([blockedSession]) => {
          const deletion = deleteCircular(adminCtx(blockedSession.db, fixture, 'req-circular-key'), created.id);
          const isSettled = trackSettlement(deletion);
          await delay(100);
          expect(isSettled()).toBe(false);
          await release();
          await expect(deletion).resolves.toBeUndefined();
        });
      });

      expect(await session.db.select().from(circular).where(eq(circular.id, created.id))).toEqual([]);
      expect(await countAuditEvents(session.db, 'circular.deleted', created.id)).toBe(1);

      const auditTarget = await createCircular(adminCtx(session.db, fixture), {
        title: 'Audit failure notice',
        body: 'SEC-01 rollback target',
        state: 'draft',
      });
      await installAuditFailureTrigger(session.db);
      await expect(
        deleteCircular(adminCtx(session.db, fixture, AUDIT_FAILURE_REQUEST), auditTarget.id)
      ).rejects.toThrow(/forced audit failure/);
      expect(await auditRowsForRequest(session.db, AUDIT_FAILURE_REQUEST)).toEqual([]);
      expect(await session.db.select().from(circular).where(eq(circular.id, auditTarget.id))).toHaveLength(1);
      await removeAuditFailureTrigger(session.db);

      await deleteCircular(adminCtx(session.db, fixture, 'req-circular-audit-ok'), auditTarget.id);
      expect(await countAuditEvents(session.db, 'circular.deleted', auditTarget.id)).toBe(1);
    } finally {
      await removeAuditFailureTrigger(session.db);
      await session.close();
    }
  });
});
