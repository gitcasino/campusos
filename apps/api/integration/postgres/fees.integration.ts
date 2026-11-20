import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { feeRecord } from '@campusos/db';
import { findFeeByBusinessKey, getFeeById } from '../../src/repositories/ops';
import { createFee, deleteFee, patchFee, type FeeInput } from '../../src/services/ops';
import { createSession, withSessions } from './db';
import { adminCtx, countAuditEvents, seedBase } from './fixtures';

function errorCode(reason: unknown) {
  return typeof reason === 'object' && reason !== null && 'code' in reason ? String((reason as { code: unknown }).code) : undefined;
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

      await withSessions(2, async ([first, second]) => {
        const outcomes = await Promise.allSettled([
          patchFee(adminCtx(first.db, fixture, 'req-pay-a'), created.id, { addPayment: 60 }),
          patchFee(adminCtx(second.db, fixture, 'req-pay-b'), created.id, { addPayment: 60 }),
        ]);

        expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
        expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
        expect(errorCode((outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult).reason)).toBe('PAID_EXCEEDS_DUE');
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
    } finally {
      await seeder.close();
    }
  });
});
