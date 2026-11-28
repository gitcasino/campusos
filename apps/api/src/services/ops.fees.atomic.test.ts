import { afterEach, describe, expect, it } from 'vitest';
import { feeRecord } from '@campusos/db';
import type { AuthCtx } from '../lib/auth-context';
import {
  createNeonFetchDb,
  neonBatchResponse,
  neonErrorResponse,
  neonResponse,
  neonResult,
  restoreNeonFetch,
  tableFields,
  type NeonFetchStub,
} from '../test/neonFetch';
import { tableRow } from '../repositories/recordingClient';
import { createFee, deleteFee, patchFee, type FeeInput } from './ops';

const FEE_ID = '11111111-1111-4111-8111-111111111111';
const STUDENT_ID = '22222222-2222-4222-8222-222222222222';

const input: FeeInput = {
  studentId: STUDENT_ID,
  feeType: 'tuition',
  academicTerm: '2026-S1',
  amountDue: 100,
  dueDate: '2026-12-31',
};

function feeRow(overrides: Record<string, unknown> = {}) {
  return tableRow(feeRecord, {
    id: FEE_ID,
    studentId: STUDENT_ID,
    feeType: 'tuition',
    academicTerm: '2026-S1',
    amountDue: '100.00',
    amountPaid: '0.00',
    dueDate: '2026-12-31',
    paymentReference: null,
    status: 'unpaid',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  });
}

function feeResult(overrides: Record<string, unknown> = {}) {
  return neonResult(tableFields(feeRecord), [feeRow(overrides)]);
}

function emptyResult() {
  return neonResult([], []);
}

function rawResult(rows: unknown[][] = [], fields: Array<{ name: string; dataTypeID: number }> = []) {
  return {
    command: 'OK',
    rowCount: rows.length,
    rowAsArray: true,
    fields,
    rows,
  } as never;
}

function idResult() {
  return rawResult([[FEE_ID]], [{ name: 'id', dataTypeID: 2950 }]);
}

describe('fee writes at the Neon HTTP boundary', () => {
  let stub: NeonFetchStub | undefined;

  afterEach(() => {
    if (stub) restoreNeonFetch(stub);
    stub = undefined;
  });

  it('takes the lock before a guarded insert and appends the audit to the same batch', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(emptyResult()),
      () => neonBatchResponse([rawResult(), idResult(), feeResult(), rawResult()]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await createFee(ctx, input);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(4);
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('insert into "fee_record"');
    expect(statements[1].query).toContain('existing_fee."student_id"');
    expect(statements[1].query).toContain('existing_fee."fee_type"');
    expect(statements[1].query).toContain('existing_fee."academic_term"');
    expect(statements[1].query).toMatch(/::numeric\s*>=\s*0/);
    expect(statements[1].query).toMatch(/::numeric\s*<=\s*\$/);
    expect(statements[3].query).toContain('insert into "audit_event"');
    expect(statements[3].query).toContain('exists (select 1 from "fee_record"');
    expect(statements[3].query).toContain('pg_current_xact_id()::xid');
    expect(statements[3].params).toContain(statements[1].params[0]);
    expect(stub.requests).toHaveLength(2);
  });

  it('maps a conditional insert miss to a duplicate with a guarded audit', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(emptyResult()),
      () => neonBatchResponse([rawResult(), rawResult(), rawResult(), rawResult()]),
      () => neonResponse(feeResult()),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await expect(createFee(ctx, input)).rejects.toMatchObject({
      code: 'DUPLICATE_FEE',
      details: { existingFeeId: FEE_ID },
    });

    expect(stub.batches).toHaveLength(1);
    expect(stub.batches[0].body.queries?.[3].query).toContain('exists (select 1 from "fee_record"');
    expect(stub.requests).toHaveLength(3);
  });

  it('rolls back the fee insert when the guarded audit statement fails', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(emptyResult()),
      () => neonErrorResponse('forced audit failure'),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await expect(createFee(ctx, input)).rejects.toThrow(/forced audit failure/);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(4);
    expect(statements[1].query).toContain('insert into "fee_record"');
    expect(statements[3].query).toContain('insert into "audit_event"');
  });

  it('updates under the lock with a guarded audit mirroring the optimistic concurrency check', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(feeResult()),
      () => neonBatchResponse([
        rawResult(),
        idResult(),
        feeResult({ amountPaid: '25.00', status: 'partially_paid' }),
        rawResult(),
      ]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await patchFee(ctx, FEE_ID, { addPayment: 25 });

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(4);
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('update "fee_record" as target');
    expect(statements[1].query).toContain('from candidate as candidate');
    expect(statements[1].query).toContain('existing_fee."student_id"');
    expect(statements[1].query).toContain('candidate."amount_due" = $');
    expect(statements[1].query).toContain('candidate."current_amount_paid" = $');
    expect(statements[1].query).toContain('candidate."current_payment_reference" is null');
    expect(statements[1].query).toContain('candidate."current_due_date" = $');
    expect(statements[1].query).toContain('candidate."current_status" = $');
    expect(statements[1].query).toContain('candidate."amount_paid" <= candidate."amount_due"');
    expect(statements[1].query).toContain('::fee_status as "status"');
    expect(statements[3].query).toContain('insert into "audit_event"');
    expect(statements[3].query).toContain('audited_fee."amount_due"');
    expect(statements[3].query).toContain('audited_fee."amount_paid"');
    expect(statements[3].query).toContain('audited_fee."payment_reference" is null');
    expect(statements[3].query).toContain('audited_fee."due_date"');
    expect(statements[3].query).toContain('audited_fee."status"');
    expect(statements[3].query).toContain('pg_current_xact_id()::xid');
  });

  it('revalidates a conditional update miss with a guarded audit', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(feeResult()),
      () => neonBatchResponse([rawResult(), rawResult(), rawResult(), rawResult()]),
      () => neonResponse(feeResult()),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await expect(patchFee(ctx, FEE_ID, { addPayment: 25 })).rejects.toMatchObject({
      code: 'FEE_WRITE_REJECTED',
    });

    expect(stub.batches).toHaveLength(1);
    expect(stub.batches[0].body.queries?.[0].query).toContain('pg_advisory_xact_lock');
    expect(stub.batches[0].body.queries?.[3].query).toContain('audited_fee."amount_paid"');
    expect(stub.batches[0].body.queries?.[3].query).toContain('pg_current_xact_id()::xid');
  });

  it('deletes under the same lock with a guarded audit in the batch', async () => {
    stub = createNeonFetchDb([
      () => neonBatchResponse([rawResult(), idResult(), rawResult()]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await deleteFee(ctx, FEE_ID);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(3);
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('delete from "fee_record" as target');
    expect(statements[1].query).toContain('target."status" <> \'unpaid\' and target."amount_paid" > 0');
    expect(statements[2].query).toContain('insert into "audit_event"');
    expect(statements[2].query).toContain('not exists (select 1 from "fee_record"');
    expect(stub.requests).toHaveLength(1);
  });
});
