// Batch 4C — service-layer tests for services/ops.ts.
// All repository modules, lib/scope, and lib/audit are mocked; lib/errors and
// lib/pagination stay real, service logic stays real.
// Clock control: patchFee overdue math, circular publish timestamps, and the
// facultyDashboard weekday use fake Date timers, restored after every test.
// Quirks asserted as current behavior:
// - createFee audit metadata carries the raw numeric amountDue (not toFixed);
// - patchFee addPayment is applied first, then discarded if amountPaid present;
// - fee status is derived (overdue from dueDate end-of-day vs Date.now);
// - deleteFee guard needs BOTH a non-unpaid status AND amountPaid > 0
//   (unpaid rows with payments, and paid rows with zero, are deletable);
// - createCircular keeps an explicit publishedAt even in draft state;
// - updateCircular has no null check: a race miss still audits with
//   metadata.state undefined and returns the non-null-asserted null;
// - globalSearch default role is student (nullish coalescing).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db/client';
import { writeAudit } from '../lib/audit';
import type { ListQuery } from '../lib/pagination';
import * as academicRepo from '../repositories/academic';
import * as learningRepo from '../repositories/learning';
import * as opsRepo from '../repositories/ops';
import * as peopleRepo from '../repositories/people';
import * as scheduleRepo from '../repositories/schedule';
import * as scopeLib from '../lib/scope';
import type { AuthCtx } from '../lib/auth-context';
import {
  adminDashboard,
  createCircular,
  createFee,
  deleteCircular,
  deleteFee,
  facultyDashboard,
  getOwnFees,
  globalSearch,
  listAudit,
  listCirculars,
  listFees,
  patchFee,
  reportData,
  studentDashboard,
  updateCircular,
  type CircularInput,
  type FeeInput,
} from './ops';

vi.mock('../repositories/ops');
vi.mock('../repositories/learning');
vi.mock('../repositories/schedule');
vi.mock('../repositories/people');
vi.mock('../repositories/academic');
vi.mock('../lib/scope');
vi.mock('../lib/audit');

const db = {} as Database;
const ctx: AuthCtx = { db, actorUserId: 'user-1', requestId: 'req-1' };
const query: ListQuery = { page: 2, pageSize: 10 };
const FROZEN_NOW = '2026-06-15T12:00:00.000Z';

/** Assert mocks were invoked in the given order (strictly increasing). */
function expectSequence(...mocks: Array<{ mock: { invocationCallOrder: number[] } }>) {
  const orders = mocks.map((m) => m.mock.invocationCallOrder[0]);
  for (let i = 1; i < orders.length; i++) {
    expect(orders[i]).toBeGreaterThan(orders[i - 1]);
  }
}

function freezeClock() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(FROZEN_NOW));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(opsRepo.findFeeByBusinessKey).mockResolvedValue(null as never);
  vi.mocked(opsRepo.deleteFeeAtomically).mockResolvedValue(true as never);
});

afterEach(() => {
  vi.useRealTimers();
});

// 1. Fee ledger ----------------------------------------------------------------

describe('createFee', () => {
  const input: FeeInput = {
    studentId: 'stu-1',
    feeType: 'tuition',
    academicTerm: '2026-S1',
    amountDue: 1000.567,
    dueDate: '2026-12-31',
    paymentReference: 'REF-9',
  };

  it('rejects a negative amount due before any repository call', async () => {
    await expect(createFee(ctx, { ...input, amountDue: -1 })).rejects.toMatchObject({
      code: 'INVALID_FEE_AMOUNT',
      status: 422,
      message: 'Amount due cannot be negative',
    });
    expect(opsRepo.createFeeAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('normalizes amountDue via toFixed(2), seeds amountPaid/status, and audits with the raw number', async () => {
    const created = { id: 'fee-1', ...input };
    vi.mocked(opsRepo.createFeeAtomically).mockResolvedValue(created as never);

    const out = await createFee(ctx, input);

    expect(out).toEqual(created);
    expect(opsRepo.findFeeByBusinessKey).toHaveBeenCalledWith(db, {
      studentId: 'stu-1',
      feeType: 'tuition',
      academicTerm: '2026-S1',
    });
    expect(opsRepo.createFeeAtomically).toHaveBeenCalledWith(db, {
      id: expect.any(String),
      studentId: 'stu-1',
      feeType: 'tuition',
      academicTerm: '2026-S1',
      amountDue: '1000.57',
      amountPaid: '0',
      dueDate: '2026-12-31',
      paymentReference: 'REF-9',
      status: 'unpaid',
    });
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'fee.created',
      resourceType: 'fee_record',
      resourceId: 'fee-1',
      requestId: 'req-1',
      metadata: { studentId: 'stu-1', amountDue: 1000.567 },
    });
    expectSequence(vi.mocked(opsRepo.createFeeAtomically), vi.mocked(writeAudit));
  });

  it('propagates insert failures without auditing', async () => {
    const err = new Error('db down');
    vi.mocked(opsRepo.createFeeAtomically).mockRejectedValue(err);

    await expect(createFee(ctx, input)).rejects.toBe(err);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects a duplicate student/fee type/term before writing', async () => {
    vi.mocked(opsRepo.findFeeByBusinessKey).mockResolvedValue({ id: 'fee-existing' } as never);

    await expect(createFee(ctx, input)).rejects.toMatchObject({
      code: 'DUPLICATE_FEE',
      status: 422,
      details: { existingFeeId: 'fee-existing' },
    });
    expect(opsRepo.createFeeAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('maps a conditional insert miss to a duplicate and skips the audit', async () => {
    vi.mocked(opsRepo.createFeeAtomically).mockResolvedValue(null as never);
    vi.mocked(opsRepo.findFeeByBusinessKey)
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce({ id: 'fee-existing' } as never);

    await expect(createFee(ctx, input)).rejects.toMatchObject({
      code: 'DUPLICATE_FEE',
      details: { existingFeeId: 'fee-existing' },
    });
    expect(opsRepo.findFeeByBusinessKey).toHaveBeenCalledTimes(2);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('patchFee', () => {
  const fee = (over: Partial<Record<string, unknown>> = {}) => ({
    id: 'fee-1',
    studentId: 'stu-1',
    feeType: 'tuition',
    academicTerm: '2026-S1',
    amountDue: '100.00',
    amountPaid: '0.00',
    dueDate: '2026-12-31',
    paymentReference: 'REF-1',
    status: 'unpaid',
    ...over,
  });

  beforeEach(() => {
    freezeClock();
  });

  it('throws NOT_FOUND for a missing fee without mutating or auditing', async () => {
    vi.mocked(opsRepo.getFeeById).mockResolvedValue(null as never);

    await expect(patchFee(ctx, 'missing', { addPayment: 10 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Fee record not found',
    });
    expect(opsRepo.updateFeeAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects a non-positive addPayment before any mutation', async () => {
    vi.mocked(opsRepo.getFeeById).mockResolvedValue(fee() as never);

    await expect(patchFee(ctx, 'fee-1', { addPayment: -50 })).rejects.toMatchObject({
      code: 'INVALID_FEE_AMOUNT',
      status: 422,
      message: 'Payment amount must be positive',
    });
    expect(opsRepo.updateFeeAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('lets an explicit amountPaid override addPayment, applies reference, and audits before/after mutation in order', async () => {
    vi.mocked(opsRepo.getFeeById).mockResolvedValue(fee({ amountPaid: '10.00' }) as never);
    const updated = fee({ amountPaid: '50.00' });
    vi.mocked(opsRepo.updateFeeAtomically).mockResolvedValue(updated as never);

    const out = await patchFee(ctx, 'fee-1', { addPayment: 100, amountPaid: 50, paymentReference: 'NEW-REF' });

    expect(out).toEqual(updated);
    // amountPaid wins: addPayment's +100 is discarded, not added.
    expect(opsRepo.updateFeeAtomically).toHaveBeenCalledWith(
      db,
      'fee-1',
      expect.objectContaining({
        amountPaid: '50.00',
        paymentReference: 'NEW-REF',
        dueDate: '2026-12-31',
        status: 'partially_paid',
      }),
    );
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'fee.updated',
      resourceType: 'fee_record',
      resourceId: 'fee-1',
      requestId: 'req-1',
      metadata: { paid: 50, status: 'partially_paid' },
    });
    expectSequence(
      vi.mocked(opsRepo.getFeeById),
      vi.mocked(opsRepo.updateFeeAtomically),
      vi.mocked(writeAudit),
    );
  });

  it('rejects a negative explicit amountPaid', async () => {
    vi.mocked(opsRepo.getFeeById).mockResolvedValue(fee() as never);

    await expect(patchFee(ctx, 'fee-1', { amountPaid: -1 })).rejects.toMatchObject({
      code: 'INVALID_FEE_AMOUNT',
      status: 422,
      message: 'Amount paid cannot be negative',
    });
    expect(opsRepo.updateFeeAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects a payment exceeding the amount due', async () => {
    vi.mocked(opsRepo.getFeeById).mockResolvedValue(fee() as never);

    await expect(patchFee(ctx, 'fee-1', { amountPaid: 150 })).rejects.toMatchObject({
      code: 'PAID_EXCEEDS_DUE',
      status: 422,
      message: 'Amount paid cannot exceed the amount due',
    });
    expect(opsRepo.updateFeeAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rounds the accumulated float to two decimals for storage while auditing the raw sum', async () => {
    vi.mocked(opsRepo.getFeeById).mockResolvedValue(fee({ amountPaid: '0.10' }) as never);
    vi.mocked(opsRepo.updateFeeAtomically).mockResolvedValue(fee({ amountPaid: '0.30' }) as never);

    await patchFee(ctx, 'fee-1', { addPayment: 0.2 });

    expect(opsRepo.updateFeeAtomically).toHaveBeenCalledWith(
      db,
      'fee-1',
      expect.objectContaining({ amountPaid: '0.30' }),
    );
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        metadata: { paid: 0.1 + 0.2, status: 'partially_paid' },
      }),
    );
  });

  it('derives paid when the outstanding balance reaches zero', async () => {
    vi.mocked(opsRepo.getFeeById).mockResolvedValue(fee({ amountPaid: '100.00', status: 'paid' }) as never);
    vi.mocked(opsRepo.updateFeeAtomically).mockResolvedValue(fee({ amountPaid: '100.00', status: 'paid' }) as never);

    await patchFee(ctx, 'fee-1', {});

    expect(opsRepo.updateFeeAtomically).toHaveBeenCalledWith(
      db,
      'fee-1',
      expect.objectContaining({
        amountPaid: '100.00',
        paymentReference: 'REF-1',
        dueDate: '2026-12-31',
        status: 'paid',
      }),
    );
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { paid: 100, status: 'paid' } }),
    );
  });

  it('derives unpaid for a future due date with nothing paid', async () => {
    vi.mocked(opsRepo.getFeeById).mockResolvedValue(fee() as never);
    vi.mocked(opsRepo.updateFeeAtomically).mockResolvedValue(fee({ status: 'unpaid' }) as never);

    await patchFee(ctx, 'fee-1', {});

    expect(opsRepo.updateFeeAtomically).toHaveBeenCalledWith(
      db,
      'fee-1',
      expect.objectContaining({
        amountPaid: '0.00',
        paymentReference: 'REF-1',
        dueDate: '2026-12-31',
        status: 'unpaid',
      }),
    );
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { paid: 0, status: 'unpaid' } }),
    );
  });

  it('derives partially_paid for a future due date with a partial payment', async () => {
    vi.mocked(opsRepo.getFeeById).mockResolvedValue(fee({ amountPaid: '40.00' }) as never);
    vi.mocked(opsRepo.updateFeeAtomically).mockResolvedValue(fee({ amountPaid: '40.00', status: 'partially_paid' }) as never);

    await patchFee(ctx, 'fee-1', {});

    expect(opsRepo.updateFeeAtomically).toHaveBeenCalledWith(
      db,
      'fee-1',
      expect.objectContaining({ status: 'partially_paid' }),
    );
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { paid: 40, status: 'partially_paid' } }),
    );
  });

  it('derives overdue for a past due date with a partial payment', async () => {
    vi.mocked(opsRepo.getFeeById).mockResolvedValue(
      fee({ amountPaid: '40.00', dueDate: '2026-01-15', status: 'overdue' }) as never,
    );
    vi.mocked(opsRepo.updateFeeAtomically).mockResolvedValue(
      fee({ amountPaid: '40.00', dueDate: '2026-01-15', status: 'overdue' }) as never,
    );

    await patchFee(ctx, 'fee-1', {});

    expect(opsRepo.updateFeeAtomically).toHaveBeenCalledWith(
      db,
      'fee-1',
      expect.objectContaining({ dueDate: '2026-01-15', status: 'overdue' }),
    );
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { paid: 40, status: 'overdue' } }),
    );
  });

  it.each([
    {
      case: 'exactly at end of due date (not yet overdue)',
      now: '2026-06-15T23:59:59.999Z',
      expected: 'partially_paid',
    },
    {
      case: 'one ms after end of due date (overdue)',
      now: '2026-06-16T00:00:00.000Z',
      expected: 'overdue',
    },
  ] as const)('due-date boundary: $case → $expected', async ({ now, expected }) => {
    vi.setSystemTime(new Date(now));
    vi.mocked(opsRepo.getFeeById).mockResolvedValue(
      fee({ amountPaid: '40.00', dueDate: '2026-06-15' }) as never,
    );
    vi.mocked(opsRepo.updateFeeAtomically).mockResolvedValue(
      fee({ amountPaid: '40.00', dueDate: '2026-06-15', status: expected }) as never,
    );

    await patchFee(ctx, 'fee-1', {});

    expect(opsRepo.updateFeeAtomically).toHaveBeenCalledWith(
      db,
      'fee-1',
      expect.objectContaining({ status: expected }),
    );
  });

  it('transitions an overdue fee back to partially_paid when dueDate moves into the future', async () => {
    vi.mocked(opsRepo.getFeeById).mockResolvedValue(
      fee({ amountPaid: '40.00', dueDate: '2026-01-15', status: 'overdue' }) as never,
    );
    vi.mocked(opsRepo.updateFeeAtomically).mockResolvedValue(
      fee({ amountPaid: '40.00', dueDate: '2026-12-31', status: 'partially_paid' }) as never,
    );

    await patchFee(ctx, 'fee-1', { dueDate: '2026-12-31' });

    expect(opsRepo.updateFeeAtomically).toHaveBeenCalledWith(
      db,
      'fee-1',
      expect.objectContaining({
        amountPaid: '40.00',
        paymentReference: 'REF-1',
        dueDate: '2026-12-31',
        status: 'partially_paid',
      }),
    );
  });

  it('transitions an unpaid fee to overdue when dueDate moves into the past', async () => {
    vi.mocked(opsRepo.getFeeById).mockResolvedValue(fee() as never);
    vi.mocked(opsRepo.updateFeeAtomically).mockResolvedValue(
      fee({ dueDate: '2026-01-15', status: 'overdue' }) as never,
    );

    await patchFee(ctx, 'fee-1', { dueDate: '2026-01-15' });

    expect(opsRepo.updateFeeAtomically).toHaveBeenCalledWith(
      db,
      'fee-1',
      expect.objectContaining({
        amountPaid: '0.00',
        paymentReference: 'REF-1',
        dueDate: '2026-01-15',
        status: 'overdue',
      }),
    );
  });

  it('recomputes a stale stored status from the balance and due date', async () => {
    vi.mocked(opsRepo.getFeeById).mockResolvedValue(
      fee({ amountPaid: '40.00', dueDate: '2026-01-15', status: 'unpaid' }) as never,
    );
    vi.mocked(opsRepo.updateFeeAtomically).mockResolvedValue(
      fee({ amountPaid: '40.00', dueDate: '2026-01-15', status: 'overdue' }) as never,
    );

    await patchFee(ctx, 'fee-1', { paymentReference: 'REF-2' });

    expect(opsRepo.updateFeeAtomically).toHaveBeenCalledWith(
      db,
      'fee-1',
      expect.objectContaining({
        amountPaid: '40.00',
        paymentReference: 'REF-2',
        dueDate: '2026-01-15',
        status: 'overdue',
      }),
    );
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { paid: 40, status: 'overdue' } }),
    );
  });

  it('rejects an inconsistent stored balance before mutating', async () => {
    vi.mocked(opsRepo.getFeeById).mockResolvedValue(
      fee({ amountPaid: '150.00', status: 'paid' }) as never,
    );

    await expect(patchFee(ctx, 'fee-1', { paymentReference: 'REF-2' })).rejects.toMatchObject({
      code: 'PAID_EXCEEDS_DUE',
      status: 422,
      message: 'Amount paid cannot exceed the amount due',
    });
    expect(opsRepo.updateFeeAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('maps a conditional update miss after a concurrent payment to PAID_EXCEEDS_DUE and skips the audit', async () => {
    vi.mocked(opsRepo.getFeeById)
      .mockResolvedValueOnce(fee() as never)
      .mockResolvedValueOnce(fee({ amountPaid: '100.00', status: 'paid' }) as never);
    vi.mocked(opsRepo.updateFeeAtomically).mockResolvedValue(null as never);

    await expect(patchFee(ctx, 'fee-1', { addPayment: 10 })).rejects.toMatchObject({
      code: 'PAID_EXCEEDS_DUE',
      status: 422,
      message: 'Amount paid cannot exceed the amount due',
    });
    expect(opsRepo.updateFeeAtomically).toHaveBeenCalledTimes(1);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('throws NOT_FOUND when the update matches no row and skips the audit', async () => {
    vi.mocked(opsRepo.getFeeById)
      .mockResolvedValueOnce(fee() as never)
      .mockResolvedValueOnce(null as never);
    vi.mocked(opsRepo.updateFeeAtomically).mockResolvedValue(null as never);

    await expect(patchFee(ctx, 'fee-1', { addPayment: 10 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Fee record not found',
    });
    expect(opsRepo.updateFeeAtomically).toHaveBeenCalledTimes(1);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('deleteFee', () => {
  const fee = (over: Partial<Record<string, unknown>> = {}) => ({
    id: 'fee-1',
    amountDue: '100.00',
    amountPaid: '0.00',
    dueDate: '2026-12-31',
    paymentReference: 'REF-1',
    status: 'unpaid',
    ...over,
  });

  it('deletes atomically then audits fee.deleted', async () => {
    await deleteFee(ctx, 'fee-1');

    expect(opsRepo.deleteFeeAtomically).toHaveBeenCalledWith(db, 'fee-1');
    expect(opsRepo.getFeeById).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'fee.deleted',
      resourceType: 'fee_record',
      resourceId: 'fee-1',
      requestId: 'req-1',
    });
    expectSequence(vi.mocked(opsRepo.deleteFeeAtomically), vi.mocked(writeAudit));
  });

  it('quirk: an unpaid fee with recorded payments is still deletable (guard checks status first)', async () => {
    await deleteFee(ctx, 'fee-1');

    expect(opsRepo.deleteFeeAtomically).toHaveBeenCalledWith(db, 'fee-1');
    expect(writeAudit).toHaveBeenCalledTimes(1);
  });

  it.each(['partially_paid', 'overdue', 'paid'] as const)(
    'refuses to delete a %s fee that has payments after a conditional delete miss',
    async (status) => {
      vi.mocked(opsRepo.deleteFeeAtomically).mockResolvedValue(false as never);
      vi.mocked(opsRepo.getFeeById).mockResolvedValue(
        fee({ status, amountPaid: '40.00' }) as never,
      );

      await expect(deleteFee(ctx, 'fee-1')).rejects.toMatchObject({
        code: 'FEE_HAS_PAYMENTS',
        status: 422,
        message: 'Fee records with recorded payments cannot be deleted',
      });
      expect(opsRepo.getFeeById).toHaveBeenCalledWith(db, 'fee-1');
      expect(writeAudit).not.toHaveBeenCalled();
    },
  );

  it('quirk: a paid fee with zero recorded amount is deletable (guard also needs amountPaid > 0)', async () => {
    await deleteFee(ctx, 'fee-1');

    expect(opsRepo.deleteFeeAtomically).toHaveBeenCalledWith(db, 'fee-1');
    expect(writeAudit).toHaveBeenCalledTimes(1);
  });

  it('throws NOT_FOUND for a missing fee after a conditional delete miss and skips the audit', async () => {
    vi.mocked(opsRepo.deleteFeeAtomically).mockResolvedValue(false as never);
    vi.mocked(opsRepo.getFeeById).mockResolvedValue(null as never);

    await expect(deleteFee(ctx, 'missing')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Fee record not found',
    });
    expect(opsRepo.getFeeById).toHaveBeenCalledWith(db, 'missing');
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('listFees / getOwnFees / listAudit', () => {
  it('listFees delegates filter through and returns the page envelope', async () => {
    const rows = [{ id: 'fee-1', studentName: 'Ada' }];
    vi.mocked(opsRepo.listFees).mockResolvedValue({ rows: rows as never, total: 4 });
    const filter = { status: 'overdue' as const, studentId: 'stu-1' };

    const out = await listFees(ctx, query, filter);

    expect(out).toEqual({ data: rows, total: 4, page: 2, pageSize: 10 });
    expect(opsRepo.listFees).toHaveBeenCalledWith(db, query, filter);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('getOwnFees narrows the filter to the given studentId', async () => {
    vi.mocked(opsRepo.listFees).mockResolvedValue({ rows: [], total: 0 });

    const out = await getOwnFees(ctx, 'stu-1', query);

    expect(out).toEqual({ data: [], total: 0, page: 2, pageSize: 10 });
    expect(opsRepo.listFees).toHaveBeenCalledWith(db, query, { studentId: 'stu-1' });
  });

  it('listAudit delegates the filter through and returns the page envelope', async () => {
    const rows = [{ id: 'a-1', action: 'fee.created' }];
    vi.mocked(opsRepo.listAuditEvents).mockResolvedValue({ rows: rows as never, total: 2 });
    const filter = { action: 'fee.created' };

    const out = await listAudit(ctx, query, filter);

    expect(out).toEqual({ data: rows, total: 2, page: 2, pageSize: 10 });
    expect(opsRepo.listAuditEvents).toHaveBeenCalledWith(db, query, filter);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

// 2. Circulars -----------------------------------------------------------------

describe('circulars', () => {
  const created = { id: 'cir-1', title: 'Title', body: 'Body', state: 'draft' };

  it('createCircular defaults to draft with no publishedAt/expiresAt and audits circular.created', async () => {
    const input: CircularInput = { title: 'Title', body: 'Body' };
    vi.mocked(opsRepo.insertCircular).mockResolvedValue(created as never);

    const out = await createCircular(ctx, input);

    expect(out).toEqual(created);
    expect(opsRepo.insertCircular).toHaveBeenCalledWith(db, {
      title: 'Title',
      body: 'Body',
      authorId: 'user-1',
      state: 'draft',
      publishedAt: undefined,
      expiresAt: undefined,
    });
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'circular.created',
      resourceType: 'circular',
      resourceId: 'cir-1',
      requestId: 'req-1',
    });
    expectSequence(vi.mocked(opsRepo.insertCircular), vi.mocked(writeAudit));
  });

  it('createCircular published without an explicit date stamps publishedAt with now', async () => {
    freezeClock();
    vi.mocked(opsRepo.insertCircular).mockResolvedValue({ ...created, state: 'published' } as never);

    await createCircular(ctx, { title: 'Title', body: 'Body', state: 'published' });

    expect(opsRepo.insertCircular).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ state: 'published', publishedAt: new Date(FROZEN_NOW) }),
    );
  });

  it('quirk: an explicit publishedAt/expiresAt is kept even when state stays draft', async () => {
    vi.mocked(opsRepo.insertCircular).mockResolvedValue(created as never);

    await createCircular(ctx, {
      title: 'Title',
      body: 'Body',
      state: 'draft',
      publishedAt: '2026-07-01T00:00:00.000Z',
      expiresAt: '2026-08-01T00:00:00.000Z',
    });

    expect(opsRepo.insertCircular).toHaveBeenCalledWith(db, {
      title: 'Title',
      body: 'Body',
      authorId: 'user-1',
      state: 'draft',
      publishedAt: new Date('2026-07-01T00:00:00.000Z'),
      expiresAt: new Date('2026-08-01T00:00:00.000Z'),
    });
  });

  it('createCircular propagates insert failures without auditing', async () => {
    const err = new Error('db down');
    vi.mocked(opsRepo.insertCircular).mockRejectedValue(err);

    await expect(createCircular(ctx, { title: 'T', body: 'B' })).rejects.toBe(err);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('updateCircular throws NOT_FOUND for a missing circular without mutating or auditing', async () => {
    vi.mocked(opsRepo.getCircularById).mockResolvedValue(null as never);

    await expect(updateCircular(ctx, 'missing', { title: 'X' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Circular not found',
    });
    expect(opsRepo.updateCircular).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('updateCircular publishing transition stamps publishedAt with now, passes undefined for absent patch keys, and audits with state', async () => {
    freezeClock();
    vi.mocked(opsRepo.getCircularById).mockResolvedValue({
      id: 'cir-1',
      title: 'Title',
      body: 'Body',
      state: 'draft',
      publishedAt: null,
    } as never);
    const updated = { id: 'cir-1', state: 'published', publishedAt: new Date(FROZEN_NOW) };
    vi.mocked(opsRepo.updateCircular).mockResolvedValue(updated as never);

    const out = await updateCircular(ctx, 'cir-1', { state: 'published' });

    expect(out).toEqual(updated);
    expect(opsRepo.updateCircular).toHaveBeenCalledWith(db, 'cir-1', {
      title: undefined,
      body: undefined,
      state: 'published',
      publishedAt: new Date(FROZEN_NOW),
      expiresAt: undefined,
    });
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'circular.updated',
      resourceType: 'circular',
      resourceId: 'cir-1',
      requestId: 'req-1',
      metadata: { state: 'published' },
    });
    expectSequence(
      vi.mocked(opsRepo.getCircularById),
      vi.mocked(opsRepo.updateCircular),
      vi.mocked(writeAudit),
    );
  });

  it('updateCircular converts an explicit patch.expiresAt and passes a title patch through', async () => {
    vi.mocked(opsRepo.getCircularById).mockResolvedValue({
      id: 'cir-1',
      title: 'Old',
      body: 'Body',
      state: 'draft',
      expiresAt: null,
    } as never);
    vi.mocked(opsRepo.updateCircular).mockResolvedValue({ id: 'cir-1', title: 'New', state: 'draft' } as never);

    await updateCircular(ctx, 'cir-1', {
      title: 'New',
      expiresAt: '2026-08-01T00:00:00.000Z',
    });

    expect(opsRepo.updateCircular).toHaveBeenCalledWith(db, 'cir-1', {
      title: 'New',
      body: undefined,
      state: undefined,
      publishedAt: undefined,
      expiresAt: new Date('2026-08-01T00:00:00.000Z'),
    });
  });

  it('updateCircular converts an explicit patch.publishedAt instead of stamping now', async () => {
    vi.mocked(opsRepo.getCircularById).mockResolvedValue({
      id: 'cir-1',
      state: 'draft',
      publishedAt: null,
    } as never);
    vi.mocked(opsRepo.updateCircular).mockResolvedValue({ id: 'cir-1', state: 'published' } as never);

    await updateCircular(ctx, 'cir-1', {
      state: 'published',
      publishedAt: '2026-07-01T00:00:00.000Z',
    });

    expect(opsRepo.updateCircular).toHaveBeenCalledWith(
      db,
      'cir-1',
      expect.objectContaining({ publishedAt: new Date('2026-07-01T00:00:00.000Z') }),
    );
  });

  it('updateCircular does not reset an existing publishedAt when the state changes', async () => {
    vi.mocked(opsRepo.getCircularById).mockResolvedValue({
      id: 'cir-1',
      state: 'published',
      publishedAt: new Date('2026-05-01T00:00:00.000Z'),
    } as never);
    vi.mocked(opsRepo.updateCircular).mockResolvedValue({ id: 'cir-1', state: 'archived' } as never);

    await updateCircular(ctx, 'cir-1', { state: 'archived' });

    expect(opsRepo.updateCircular).toHaveBeenCalledWith(db, 'cir-1', {
      title: undefined,
      body: undefined,
      state: 'archived',
      publishedAt: undefined,
      expiresAt: undefined,
    });
  });

  it('updateCircular revalidates a conditional miss before auditing', async () => {
    vi.mocked(opsRepo.getCircularById)
      .mockResolvedValueOnce({ id: 'cir-1', state: 'draft' } as never)
      .mockResolvedValueOnce(null as never);
    vi.mocked(opsRepo.updateCircular).mockResolvedValue(null as never);

    await expect(updateCircular(ctx, 'cir-1', { state: 'published' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Circular not found',
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('deleteCircular throws NOT_FOUND for a missing circular', async () => {
    vi.mocked(opsRepo.getCircularById).mockResolvedValue(null as never);

    await expect(deleteCircular(ctx, 'missing')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Circular not found',
    });
    expect(opsRepo.deleteCircular).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('deleteCircular deletes drafts and audits circular.deleted in order', async () => {
    vi.mocked(opsRepo.getCircularById).mockResolvedValue({ id: 'cir-1', state: 'draft' } as never);
    vi.mocked(opsRepo.deleteCircular).mockResolvedValue({ id: 'cir-1', state: 'draft' } as never);

    await deleteCircular(ctx, 'cir-1');

    expect(opsRepo.deleteCircular).toHaveBeenCalledWith(db, 'cir-1');
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'circular.deleted',
      resourceType: 'circular',
      resourceId: 'cir-1',
      requestId: 'req-1',
    });
    expectSequence(
      vi.mocked(opsRepo.getCircularById),
      vi.mocked(opsRepo.deleteCircular),
      vi.mocked(writeAudit),
    );
  });

  it('deleteCircular archives published circulars and audits circular.archived', async () => {
    vi.mocked(opsRepo.getCircularById).mockResolvedValue({ id: 'cir-1', state: 'published' } as never);
    vi.mocked(opsRepo.archiveCircular).mockResolvedValue({ id: 'cir-1', state: 'archived' } as never);

    await deleteCircular(ctx, 'cir-1');

    expect(opsRepo.archiveCircular).toHaveBeenCalledWith(db, 'cir-1');
    expect(opsRepo.deleteCircular).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ action: 'circular.archived' }),
    );
  });

  it('listCirculars delegates filter through and returns the page envelope', async () => {
    const rows = [{ id: 'cir-1', title: 'T', state: 'published' }];
    vi.mocked(opsRepo.listCirculars).mockResolvedValue({ rows: rows as never, total: 1 });
    const filter = { state: 'published' as const };

    const out = await listCirculars(ctx, query, filter);

    expect(out).toEqual({ data: rows, total: 1, page: 2, pageSize: 10 });
    expect(opsRepo.listCirculars).toHaveBeenCalledWith(db, query, filter);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

// 3. Dashboards and reporting ---------------------------------------------------

describe('adminDashboard', () => {
  it('runs all three repository calls with fixed page sizes and returns their payloads', async () => {
    const metrics = { activeStudents: 10, overdueFees: 2 };
    const circulars = { rows: [{ id: 'cir-1' }], total: 1 };
    const audits = { rows: [{ id: 'a-1' }], total: 8 };
    vi.mocked(opsRepo.dashboardMetrics).mockResolvedValue(metrics as never);
    vi.mocked(opsRepo.listCirculars).mockResolvedValue(circulars as never);
    vi.mocked(opsRepo.listAuditEvents).mockResolvedValue(audits as never);

    const out = await adminDashboard(ctx);

    expect(out).toEqual({
      metrics,
      recentCirculars: circulars.rows,
      recentAudit: audits.rows,
    });
    expect(opsRepo.dashboardMetrics).toHaveBeenCalledWith(db);
    expect(opsRepo.listCirculars).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 5, q: undefined },
      { state: 'published' },
    );
    expect(opsRepo.listAuditEvents).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 8, q: undefined },
      {},
    );
    expectSequence(
      vi.mocked(opsRepo.dashboardMetrics),
      vi.mocked(opsRepo.listCirculars),
      vi.mocked(opsRepo.listAuditEvents),
    );
  });
});

describe('facultyDashboard', () => {
  const subjects = [{ subjectId: 's-1', subjectCode: 'CS101', subjectName: 'Intro' }];

  it('derives today weekday, fetches classes, flattens rows, and passes counts through', async () => {
    freezeClock();
    vi.mocked(academicRepo.subjectIdsForFaculty).mockResolvedValue(['s-1', 's-2']);
    vi.mocked(academicRepo.subjectsForFaculty).mockResolvedValue(subjects as never);
    vi.mocked(scheduleRepo.listTimetableEntries).mockResolvedValue({
      rows: [
        {
          entry: {
            id: 't-1',
            startTime: '09:00',
            endTime: '10:00',
            room: 'R-101',
            weekday: 'monday',
            semester: 3,
          },
          courseCode: 'CS',
          courseName: 'Computer Science',
          subjectCode: 'CS101',
          subjectName: 'Intro',
          facultyName: 'Dr. Ada',
        },
      ],
      total: 1,
    } as never);
    vi.mocked(opsRepo.pendingGradingCount).mockResolvedValue(7);
    vi.mocked(opsRepo.draftResultCount).mockResolvedValue(2);
    vi.mocked(opsRepo.upcomingAssignmentsForSubjects).mockResolvedValue([
      { id: 'a-1', subjectCode: 'CS101' },
    ] as never);
    vi.mocked(opsRepo.listCirculars).mockResolvedValue({ rows: [{ id: 'cir-1' }], total: 1 } as never);

    const out = await facultyDashboard(ctx, 'f-1');

    const expectedWeekday = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][
      new Date().getDay()
    ];
    expect(out).toEqual({
      subjectIds: ['s-1', 's-2'],
      subjects,
      todayClasses: [
        {
          id: 't-1',
          startTime: '09:00',
          endTime: '10:00',
          room: 'R-101',
          weekday: 'monday',
          semester: 3,
          courseCode: 'CS',
          subjectCode: 'CS101',
          subjectName: 'Intro',
        },
      ],
      pendingGrading: 7,
      draftResults: 2,
      upcomingAssignments: [{ id: 'a-1', subjectCode: 'CS101' }],
      recentCirculars: [{ id: 'cir-1' }],
    });
    expect(academicRepo.subjectIdsForFaculty).toHaveBeenCalledWith(db, 'f-1');
    expect(academicRepo.subjectsForFaculty).toHaveBeenCalledWith(db, 'f-1');
    expect(scheduleRepo.listTimetableEntries).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 10, q: undefined },
      { facultyId: 'f-1', weekday: expectedWeekday },
    );
    expect(opsRepo.pendingGradingCount).toHaveBeenCalledWith(db, ['s-1', 's-2']);
    expect(opsRepo.draftResultCount).toHaveBeenCalledWith(db, ['s-1', 's-2']);
    expect(opsRepo.upcomingAssignmentsForSubjects).toHaveBeenCalledWith(db, ['s-1', 's-2'], 5);
    expect(opsRepo.listCirculars).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 5, q: undefined },
      { state: 'published' },
    );
    expectSequence(
      vi.mocked(academicRepo.subjectIdsForFaculty),
      vi.mocked(academicRepo.subjectsForFaculty),
      vi.mocked(scheduleRepo.listTimetableEntries),
      vi.mocked(opsRepo.pendingGradingCount),
      vi.mocked(opsRepo.draftResultCount),
      vi.mocked(opsRepo.upcomingAssignmentsForSubjects),
      vi.mocked(opsRepo.listCirculars),
    );
  });

  it('skips the timetable query for a faculty with no subjects but still runs the counts', async () => {
    vi.mocked(academicRepo.subjectIdsForFaculty).mockResolvedValue([]);
    vi.mocked(academicRepo.subjectsForFaculty).mockResolvedValue([] as never);
    vi.mocked(opsRepo.pendingGradingCount).mockResolvedValue(0);
    vi.mocked(opsRepo.draftResultCount).mockResolvedValue(0);
    vi.mocked(opsRepo.upcomingAssignmentsForSubjects).mockResolvedValue([] as never);
    vi.mocked(opsRepo.listCirculars).mockResolvedValue({ rows: [], total: 0 } as never);

    const out = await facultyDashboard(ctx, 'f-1');

    expect(out).toEqual({
      subjectIds: [],
      subjects: [],
      todayClasses: [],
      pendingGrading: 0,
      draftResults: 0,
      upcomingAssignments: [],
      recentCirculars: [],
    });
    expect(scheduleRepo.listTimetableEntries).not.toHaveBeenCalled();
    expect(opsRepo.pendingGradingCount).toHaveBeenCalledWith(db, []);
    expect(opsRepo.draftResultCount).toHaveBeenCalledWith(db, []);
    expect(opsRepo.upcomingAssignmentsForSubjects).toHaveBeenCalledWith(db, [], 5);
    expect(opsRepo.listCirculars).toHaveBeenCalledTimes(1);
  });
});

describe('studentDashboard', () => {
  it('reduces string-valued fee amounts into numeric totals and passes published results through', async () => {
    const fees = [
      { id: 'f-1', amountDue: '100.50', amountPaid: '0' },
      { id: 'f-2', amountDue: '20.25', amountPaid: '10' },
    ];
    const results = [{ id: 'r-1', subjectCode: 'CS101' }];
    vi.mocked(opsRepo.listFees).mockResolvedValue({ rows: fees as never, total: 2 });
    vi.mocked(learningRepo.listResults).mockResolvedValue({ rows: results as never, total: 1 });

    const out = await studentDashboard(ctx, 'stu-1');

    expect(out).toEqual({
      fees,
      totalDue: 120.75,
      totalPaid: 10,
      recentResults: results,
    });
    expect(opsRepo.listFees).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 10, q: undefined },
      { studentId: 'stu-1' },
    );
    expect(learningRepo.listResults).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 10, q: undefined },
      { studentId: 'stu-1', publicationState: 'published' },
    );
    expectSequence(vi.mocked(opsRepo.listFees), vi.mocked(learningRepo.listResults));
  });

  it('returns zero totals for a student with no fees', async () => {
    vi.mocked(opsRepo.listFees).mockResolvedValue({ rows: [], total: 0 });
    vi.mocked(learningRepo.listResults).mockResolvedValue({ rows: [], total: 0 });

    const out = await studentDashboard(ctx, 'stu-1');

    expect(out).toEqual({ fees: [], totalDue: 0, totalPaid: 0, recentResults: [] });
  });
});

describe('reportData', () => {
  it('returns the aggregates object unchanged', async () => {
    const aggregates = { studentsPerProgram: [], totalStudents: 42 };
    vi.mocked(opsRepo.reportAggregates).mockResolvedValue(aggregates as never);

    const out = await reportData(ctx);

    expect(out).toBe(aggregates);
    expect(opsRepo.reportAggregates).toHaveBeenCalledTimes(1);
    expect(opsRepo.reportAggregates).toHaveBeenCalledWith(db);
  });
});

// 4. globalSearch ---------------------------------------------------------------

describe('globalSearch', () => {
  const q = 'ada';

  it('admin searches people, programs, subjects, assignments, and any-state circulars with exact args', async () => {
    const adminCtx: AuthCtx = { ...ctx, role: 'admin' };
    vi.mocked(peopleRepo.listStudents).mockResolvedValue({
      rows: [{ student: { firstName: 'Ada', lastName: 'Lovelace', registrationNumber: 'REG1' }, programName: 'CS' }],
      total: 1,
    } as never);
    vi.mocked(peopleRepo.listFaculty).mockResolvedValue({
      rows: [{ firstName: 'Alan', lastName: 'Turing', staffId: 'STAFF-1' }],
      total: 1,
    } as never);
    vi.mocked(academicRepo.listCourses).mockResolvedValue({
      rows: [{ name: 'Computer Science', code: 'CS' }],
      total: 1,
    } as never);
    vi.mocked(academicRepo.listSubjects).mockResolvedValue({
      rows: [{ name: 'Intro to CS', code: 'CS101' }],
      total: 1,
    } as never);
    vi.mocked(learningRepo.listAssignments).mockResolvedValue({
      rows: [{ title: 'HW1', subjectCode: 'CS101' }],
      total: 1,
    } as never);
    vi.mocked(opsRepo.listCirculars).mockResolvedValue({
      rows: [{ title: 'Notice', state: 'published' }],
      total: 1,
    } as never);

    const out = await globalSearch(adminCtx, q);

    expect(out).toEqual([
      { type: 'student', label: 'Ada Lovelace', detail: 'REG1', to: '/students' },
      { type: 'faculty', label: 'Alan Turing', detail: 'STAFF-1', to: '/faculty' },
      { type: 'program', label: 'Computer Science', detail: 'CS', to: '/programs' },
      { type: 'subject', label: 'Intro to CS', detail: 'CS101', to: '/subjects' },
      { type: 'assignment', label: 'HW1', detail: 'CS101', to: '/assignments' },
      { type: 'circular', label: 'Notice', detail: 'published', to: '/circulars' },
    ]);
    const page = { page: 1, pageSize: 4, q };
    expect(peopleRepo.listStudents).toHaveBeenCalledWith(db, page, {});
    expect(peopleRepo.listFaculty).toHaveBeenCalledWith(db, page, {});
    expect(academicRepo.listCourses).toHaveBeenCalledWith(db, page, {});
    expect(academicRepo.listSubjects).toHaveBeenCalledWith(db, page, {});
    expect(learningRepo.listAssignments).toHaveBeenCalledWith(db, page, {});
    // Admin sees circulars in any state.
    expect(opsRepo.listCirculars).toHaveBeenCalledWith(db, page, {});
    expectSequence(
      vi.mocked(peopleRepo.listStudents),
      vi.mocked(peopleRepo.listFaculty),
      vi.mocked(academicRepo.listCourses),
      vi.mocked(academicRepo.listSubjects),
      vi.mocked(learningRepo.listAssignments),
      vi.mocked(opsRepo.listCirculars),
    );
    expect(scopeLib.requireFacultyIdForUser).not.toHaveBeenCalled();
    expect(scopeLib.studentIdForUser).not.toHaveBeenCalled();
  });

  it('faculty searches people, filters subjects case-insensitively (cap 4), then scoped assignments and valid circulars', async () => {
    const facultyCtx: AuthCtx = { ...ctx, role: 'faculty' };
    const term = 'db';
    vi.mocked(peopleRepo.listStudents).mockResolvedValue({ rows: [], total: 0 });
    vi.mocked(peopleRepo.listFaculty).mockResolvedValue({ rows: [], total: 0 });
    vi.mocked(scopeLib.requireFacultyIdForUser).mockResolvedValue('f-1');
    vi.mocked(academicRepo.subjectIdsForFaculty).mockResolvedValue(['s-1', 's-2']);
    vi.mocked(academicRepo.subjectsForFaculty).mockResolvedValue([
      { subjectId: 'x1', subjectCode: 'DB101', subjectName: 'Databases' },
      { subjectId: 'x2', subjectCode: 'DB102', subjectName: 'DB Systems' },
      { subjectId: 'x3', subjectCode: 'DB103', subjectName: 'Advanced DB' },
      { subjectId: 'x4', subjectCode: 'DB104', subjectName: 'DB Admin' },
      { subjectId: 'x5', subjectCode: 'DB105', subjectName: 'DB Security' },
      { subjectId: 'x6', subjectCode: 'DB106', subjectName: 'DB Kernels' },
      { subjectId: 'm1', subjectCode: 'MA101', subjectName: 'Maths' },
    ] as never);
    vi.mocked(learningRepo.listAssignments).mockResolvedValue({
      rows: [{ title: 'ER Diagram', subjectCode: 'DB101' }],
      total: 1,
    } as never);
    vi.mocked(opsRepo.listCirculars).mockResolvedValue({
      rows: [{ title: 'Lab hours', state: 'published' }],
      total: 1,
    } as never);

    const out = await globalSearch(facultyCtx, term);

    expect(out).toEqual([
      { type: 'subject', label: 'Databases', detail: 'DB101', to: '/notes' },
      { type: 'subject', label: 'DB Systems', detail: 'DB102', to: '/notes' },
      { type: 'subject', label: 'Advanced DB', detail: 'DB103', to: '/notes' },
      { type: 'subject', label: 'DB Admin', detail: 'DB104', to: '/notes' },
      { type: 'assignment', label: 'ER Diagram', detail: 'DB101', to: '/assignments' },
      { type: 'circular', label: 'Lab hours', detail: 'published', to: '/circulars' },
    ]);
    expect(scopeLib.requireFacultyIdForUser).toHaveBeenCalledWith(db, 'user-1');
    expect(academicRepo.subjectIdsForFaculty).toHaveBeenCalledWith(db, 'f-1');
    expect(academicRepo.subjectsForFaculty).toHaveBeenCalledWith(db, 'f-1');
    expect(learningRepo.listAssignments).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 4, q: term },
      { subjectIds: ['s-1', 's-2'] },
    );
    expect(opsRepo.listCirculars).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 4, q: term },
      { currentlyValidPublished: true },
    );
    // Faculty never sees the admin-only program list or unscoped subject list.
    expect(academicRepo.listCourses).not.toHaveBeenCalled();
    expect(academicRepo.listSubjects).not.toHaveBeenCalled();
    expectSequence(
      vi.mocked(peopleRepo.listStudents),
      vi.mocked(peopleRepo.listFaculty),
      vi.mocked(scopeLib.requireFacultyIdForUser),
      vi.mocked(academicRepo.subjectIdsForFaculty),
      vi.mocked(academicRepo.subjectsForFaculty),
      vi.mocked(learningRepo.listAssignments),
      vi.mocked(opsRepo.listCirculars),
    );
  });

  it('faculty with no subject ids skips the assignment search entirely', async () => {
    const facultyCtx: AuthCtx = { ...ctx, role: 'faculty' };
    vi.mocked(peopleRepo.listStudents).mockResolvedValue({ rows: [], total: 0 });
    vi.mocked(peopleRepo.listFaculty).mockResolvedValue({ rows: [], total: 0 });
    vi.mocked(scopeLib.requireFacultyIdForUser).mockResolvedValue('f-1');
    vi.mocked(academicRepo.subjectIdsForFaculty).mockResolvedValue([]);
    vi.mocked(academicRepo.subjectsForFaculty).mockResolvedValue([] as never);
    vi.mocked(opsRepo.listCirculars).mockResolvedValue({ rows: [], total: 0 });

    const out = await globalSearch(facultyCtx, 'db');

    expect(out).toEqual([]);
    expect(learningRepo.listAssignments).not.toHaveBeenCalled();
    expect(opsRepo.listCirculars).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 4, q: 'db' },
      { currentlyValidPublished: true },
    );
  });

  it('propagates a scope failure and skips every later search', async () => {
    const facultyCtx: AuthCtx = { ...ctx, role: 'faculty' };
    vi.mocked(peopleRepo.listStudents).mockResolvedValue({ rows: [], total: 0 });
    vi.mocked(peopleRepo.listFaculty).mockResolvedValue({ rows: [], total: 0 });
    const err = new Error('Faculty profile for this account');
    vi.mocked(scopeLib.requireFacultyIdForUser).mockRejectedValue(err);

    await expect(globalSearch(facultyCtx, 'db')).rejects.toBe(err);
    expect(academicRepo.subjectsForFaculty).not.toHaveBeenCalled();
    expect(learningRepo.listAssignments).not.toHaveBeenCalled();
    expect(opsRepo.listCirculars).not.toHaveBeenCalled();
  });

  it('student with a cohort searches published assignments and notes for that cohort', async () => {
    const studentCtx: AuthCtx = { ...ctx, role: 'student' };
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValue('stu-1');
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue({
      student: { programId: 'c-1', currentSemester: 3 },
    } as never);
    vi.mocked(learningRepo.listAssignments).mockResolvedValue({
      rows: [{ title: 'HW1', subjectCode: 'CS101' }],
      total: 1,
    } as never);
    vi.mocked(learningRepo.listNotes).mockResolvedValue({
      rows: [{ title: 'Lecture note', subjectCode: 'CS101' }],
      total: 1,
    } as never);
    vi.mocked(opsRepo.listCirculars).mockResolvedValue({
      rows: [{ title: 'Notice', state: 'published' }],
      total: 1,
    } as never);

    const out = await globalSearch(studentCtx, 'cs');

    expect(out).toEqual([
      { type: 'assignment', label: 'HW1', detail: 'CS101', to: '/assignments' },
      { type: 'note', label: 'Lecture note', detail: 'CS101', to: '/notes' },
      { type: 'circular', label: 'Notice', detail: 'published', to: '/circulars' },
    ]);
    expect(scopeLib.studentIdForUser).toHaveBeenCalledWith(db, 'user-1');
    expect(peopleRepo.getStudentById).toHaveBeenCalledWith(db, 'stu-1');
    expect(learningRepo.listAssignments).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 4, q: 'cs' },
      { courseId: 'c-1', semester: 3, publicationState: 'published' },
    );
    expect(learningRepo.listNotes).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 4, q: 'cs' },
      { courseId: 'c-1', semester: 3, publicationState: 'published' },
    );
    expect(opsRepo.listCirculars).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 4, q: 'cs' },
      { currentlyValidPublished: true },
    );
    // Students never search people or admin catalogs.
    expect(peopleRepo.listStudents).not.toHaveBeenCalled();
    expect(peopleRepo.listFaculty).not.toHaveBeenCalled();
    expect(academicRepo.listCourses).not.toHaveBeenCalled();
    expect(academicRepo.listSubjects).not.toHaveBeenCalled();
    expectSequence(
      vi.mocked(scopeLib.studentIdForUser),
      vi.mocked(peopleRepo.getStudentById),
      vi.mocked(learningRepo.listAssignments),
      vi.mocked(learningRepo.listNotes),
      vi.mocked(opsRepo.listCirculars),
    );
  });

  it('student with no student profile falls back to circulars only', async () => {
    const studentCtx: AuthCtx = { ...ctx, role: 'student' };
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValue(null);
    vi.mocked(opsRepo.listCirculars).mockResolvedValue({
      rows: [{ title: 'Notice', state: 'published' }],
      total: 1,
    } as never);

    const out = await globalSearch(studentCtx, 'cs');

    expect(out).toEqual([
      { type: 'circular', label: 'Notice', detail: 'published', to: '/circulars' },
    ]);
    expect(peopleRepo.getStudentById).not.toHaveBeenCalled();
    expect(learningRepo.listAssignments).not.toHaveBeenCalled();
    expect(learningRepo.listNotes).not.toHaveBeenCalled();
    expect(opsRepo.listCirculars).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 4, q: 'cs' },
      { currentlyValidPublished: true },
    );
  });

  it('student without cohort information skips assignment and note searches', async () => {
    const studentCtx: AuthCtx = { ...ctx, role: 'student' };
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValue('stu-1');
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue({
      student: { programId: null, currentSemester: null },
    } as never);
    vi.mocked(opsRepo.listCirculars).mockResolvedValue({ rows: [], total: 0 });

    const out = await globalSearch(studentCtx, 'cs');

    expect(out).toEqual([]);
    expect(peopleRepo.getStudentById).toHaveBeenCalledWith(db, 'stu-1');
    expect(learningRepo.listAssignments).not.toHaveBeenCalled();
    expect(learningRepo.listNotes).not.toHaveBeenCalled();
    expect(opsRepo.listCirculars).toHaveBeenCalledTimes(1);
  });

  it('a null role defaults to the student search path', async () => {
    const defaultCtx: AuthCtx = { ...ctx, role: null };
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValue(null);
    vi.mocked(opsRepo.listCirculars).mockResolvedValue({ rows: [], total: 0 });

    const out = await globalSearch(defaultCtx, 'cs');

    expect(out).toEqual([]);
    expect(scopeLib.studentIdForUser).toHaveBeenCalledWith(db, 'user-1');
    expect(peopleRepo.listStudents).not.toHaveBeenCalled();
    expect(peopleRepo.listFaculty).not.toHaveBeenCalled();
    expect(academicRepo.listCourses).not.toHaveBeenCalled();
  });

  it('caps the combined result set at 12 rows', async () => {
    const adminCtx: AuthCtx = { ...ctx, role: 'admin' };
    vi.mocked(peopleRepo.listStudents).mockResolvedValue({ rows: [], total: 0 });
    vi.mocked(peopleRepo.listFaculty).mockResolvedValue({ rows: [], total: 0 });
    vi.mocked(academicRepo.listCourses).mockResolvedValue({ rows: [], total: 0 });
    vi.mocked(academicRepo.listSubjects).mockResolvedValue({ rows: [], total: 0 });
    vi.mocked(learningRepo.listAssignments).mockResolvedValue({ rows: [], total: 0 });
    vi.mocked(opsRepo.listCirculars).mockResolvedValue({
      rows: Array.from({ length: 15 }, (_, i) => ({ title: `C${i}`, state: 'published' })),
      total: 15,
    } as never);

    const out = await globalSearch(adminCtx, 'c');

    expect(out).toHaveLength(12);
    expect(out[0]).toEqual({ type: 'circular', label: 'C0', detail: 'published', to: '/circulars' });
    expect(out[11]).toEqual({ type: 'circular', label: 'C11', detail: 'published', to: '/circulars' });
  });
});
