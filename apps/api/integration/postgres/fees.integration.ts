import { and, eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { auditEvent, feeRecord } from '@campusos/db';
import type { Database } from '../../src/db/client';
import { findFeeByBusinessKey, getFeeById } from '../../src/repositories/ops';
import { createFee, deleteFee, patchFee, type FeeInput } from '../../src/services/ops';
import { createSession, withSessions } from './db';
import { adminCtx, countAuditEvents, seedBase } from './fixtures';

function errorCode(reason: unknown) {
  return typeof reason === 'object' && reason !== null && 'code' in reason ? String((reason as { code: unknown }).code) : undefined;
}

function auditRowsForRequest(db: Database, requestId: string) {
  return db.select().from(auditEvent).where(eq(auditEvent.requestId, requestId));
}

describe('fee integrity at the PostgreSQL boundary', () => {
  it('prevents duplicate fee creation with two concurrent sessions', async () => {
    const seeder = createSession();
    try {
      const fixture = await seedBase(seeder.db);
      const input: FeeInput = {
        studentId: fixture.studentId,
        feeType: 'tuition',
        academicTerm: fixture.academicTerm,
        amountDue: 100,
        dueDate: '2999-12-31',
      };

      let winnerId = '';
      let losingRequestId = '';
      await withSessions(2, async ([first, second]) => {
        const outcomes = await Promise.allSettled([
          createFee(adminCtx(first.db, fixture, 'req-fee-a'), input),
          createFee(adminCtx(second.db, fixture, 'req-fee-b'), input),
        ]);

        expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
        expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
        const winner = outcomes.find((outcome) => outcome.status === 'fulfilled') as PromiseFulfilledResult<{ id: string }>;
        const rejected = outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult;
        winnerId = winner.value.id;
        expect(errorCode(rejected.reason)).toBe('DUPLICATE_FEE');
        expect(rejected.reason).toMatchObject({ details: { existingFeeId: winnerId } });
        losingRequestId = outcomes[0].status === 'fulfilled' ? 'req-fee-b' : 'req-fee-a';
      });

      const rows = await seeder.db.select().from(feeRecord).where(and(
        eq(feeRecord.studentId, fixture.studentId),
        eq(feeRecord.feeType, input.feeType),
        eq(feeRecord.academicTerm, fixture.academicTerm),
      ));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: winnerId,
        amountDue: '100.00',
        amountPaid: '0.00',
        dueDate: '2999-12-31',
        status: 'unpaid',
      });
      expect(await countAuditEvents(seeder.db, 'fee.created', winnerId)).toBe(1);
      expect(await auditRowsForRequest(seeder.db, losingRequestId)).toEqual([]);
    } finally {
      await seeder.close();
    }
  });

  it('serializes concurrent payments and keeps balance, status, and delete guards consistent', async () => {
    const seeder = createSession();
    try {
      const fixture = await seedBase(seeder.db);
      const created = await createFee(adminCtx(seeder.db, fixture), {
        studentId: fixture.studentId,
        feeType: 'tuition',
        academicTerm: fixture.academicTerm,
        amountDue: 100,
        dueDate: '2999-12-31',
      });

      let losingRequestId = '';
      await withSessions(2, async ([first, second]) => {
        const outcomes = await Promise.allSettled([
          patchFee(adminCtx(first.db, fixture, 'req-pay-a'), created.id, { addPayment: 60 }),
          patchFee(adminCtx(second.db, fixture, 'req-pay-b'), created.id, { addPayment: 60 }),
        ]);

        expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
        expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
        expect(errorCode((outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult).reason)).toBe('PAID_EXCEEDS_DUE');
        losingRequestId = outcomes[0].status === 'fulfilled' ? 'req-pay-b' : 'req-pay-a';
      });

      let row = await getFeeById(seeder.db, created.id);
      expect(row).toMatchObject({ amountDue: '100.00', amountPaid: '60.00', status: 'partially_paid' });
      expect(await countAuditEvents(seeder.db, 'fee.updated', created.id)).toBe(1);

      await expect(deleteFee(adminCtx(seeder.db, fixture), created.id)).rejects.toMatchObject({ code: 'FEE_HAS_PAYMENTS' });
      expect(await getFeeById(seeder.db, created.id)).not.toBeNull();

      await patchFee(adminCtx(seeder.db, fixture), created.id, { addPayment: 40 });
      row = await getFeeById(seeder.db, created.id);
      expect(row).toMatchObject({ amountPaid: '100.00', status: 'paid' });

      const overdue = await createFee(adminCtx(seeder.db, fixture), {
        studentId: fixture.secondStudentId,
        feeType: 'library',
        academicTerm: fixture.academicTerm,
        amountDue: 50,
        dueDate: '2000-01-01',
      });
      expect(overdue.status).toBe('overdue');
      expect(await findFeeByBusinessKey(seeder.db, {
        studentId: fixture.secondStudentId,
        feeType: 'library',
        academicTerm: fixture.academicTerm,
      })).toMatchObject({ amountDue: '50.00', amountPaid: '0.00', status: 'overdue' });
       expect(await countAuditEvents(seeder.db, 'fee.updated', created.id)).toBe(2);
       expect(await auditRowsForRequest(seeder.db, losingRequestId)).toEqual([]);
     } finally {
       await seeder.close();
     }
   });

   it('rolls back a fee write when its guarded audit fails', async () => {
     const session = createSession();
     try {
       const fixture = await seedBase(session.db);
       const input: FeeInput = {
         studentId: fixture.studentId,
         feeType: 'tuition',
         academicTerm: fixture.academicTerm,
         amountDue: 100,
         dueDate: '2999-12-31',
       };

       await session.db.execute(sql`
         create or replace function fail_fee_audit() returns trigger language plpgsql as $$
         begin
           if new.request_id = 'req-fee-audit-failure' then
             raise exception 'forced audit failure';
           end if;
           return new;
         end;
         $$
       `);
       await session.db.execute(sql`
         create trigger fail_fee_audit before insert on audit_event
         for each row execute function fail_fee_audit()
       `);

       await expect(
         createFee(adminCtx(session.db, fixture, 'req-fee-audit-failure'), input)
       ).rejects.toThrow(/forced audit failure/);

       expect(await findFeeByBusinessKey(session.db, {
         studentId: fixture.studentId,
         feeType: input.feeType,
         academicTerm: input.academicTerm,
       })).toBeNull();
       expect(await auditRowsForRequest(session.db, 'req-fee-audit-failure')).toEqual([]);

       await session.db.execute(sql`drop trigger if exists fail_fee_audit on audit_event`);
       await session.db.execute(sql`drop function if exists fail_fee_audit()`);

       const successful = await createFee(adminCtx(session.db, fixture, 'req-fee-audit-success'), input);
       expect(await countAuditEvents(session.db, 'fee.created', successful.id)).toBe(1);
     } finally {
       await session.db.execute(sql`drop trigger if exists fail_fee_audit on audit_event`);
       await session.db.execute(sql`drop function if exists fail_fee_audit()`);
       await session.close();
     }
   });
 });
