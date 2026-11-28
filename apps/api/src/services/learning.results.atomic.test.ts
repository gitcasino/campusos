import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { result } from '@campusos/db';
import type { AuthCtx } from '../lib/auth-context';
import * as academicRepo from '../repositories/academic';
import * as peopleRepo from '../repositories/people';
import {
  createNeonFetchDb,
  neonBatchResponse,
  neonResponse,
  neonResult,
  restoreNeonFetch,
  tableFields,
  type NeonFetchStub,
} from '../test/neonFetch';
import { tableRow } from '../repositories/recordingClient';
import { createResult, deleteResult, updateResult, type ResultInput } from './learning';

vi.mock('../repositories/academic');
vi.mock('../repositories/people');

const RESULT_ID = '11111111-1111-4111-8111-111111111111';
const STUDENT_ID = '22222222-2222-4222-8222-222222222222';
const SUBJECT_ID = '33333333-3333-4333-8333-333333333333';
const COURSE_ID = '44444444-4444-4444-8444-444444444444';

const input: ResultInput = {
  studentId: STUDENT_ID,
  subjectId: SUBJECT_ID,
  academicTerm: '2026-S1',
  assessmentType: 'exam',
  marksObtained: 84,
  maxMarks: 100,
};

function resultRow(overrides: Record<string, unknown> = {}) {
  return tableRow(result, {
    id: RESULT_ID,
    studentId: STUDENT_ID,
    subjectId: SUBJECT_ID,
    academicTerm: input.academicTerm,
    assessmentType: input.assessmentType,
    marksObtained: '84.00',
    maxMarks: '100.00',
    grade: 'B',
    publicationState: 'draft',
    publishedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  });
}

function resultResult(overrides: Record<string, unknown> = {}) {
  return neonResult(tableFields(result), [resultRow(overrides)]);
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
  return rawResult([[RESULT_ID]], [{ name: 'id', dataTypeID: 2950 }]);
}

describe('result writes at the Neon HTTP boundary', () => {
  let stub: NeonFetchStub | undefined;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue({
      student: { id: STUDENT_ID, programId: COURSE_ID, currentSemester: 3 },
      programName: 'BCA',
    } as never);
    vi.mocked(academicRepo.listOfferings).mockResolvedValue({ rows: [], total: 1 } as never);
  });

  afterEach(() => {
    if (stub) restoreNeonFetch(stub);
    stub = undefined;
  });

  it('takes the lock before a guarded insert and audits in the same batch', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(emptyResult()),
      () => neonBatchResponse([rawResult(), rawResult(), idResult(), resultResult(), rawResult()]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await createResult(ctx, input);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(5);
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('pg_advisory_xact_lock');
    expect(statements[2].query).toContain('insert into "result"');
    expect(statements[2].query).toContain('"student" as context_student');
    expect(statements[2].query).toContain('"subject_offering" as context_offering');
    expect(statements[2].query).toContain('existing_result."student_id"');
    expect(statements[2].query).toContain('existing_result."subject_id"');
    expect(statements[2].query).toContain('existing_result."assessment_type"');
    expect(statements[4].query).toContain('insert into "audit_event"');
    expect(statements[4].query).toContain('exists (select 1 from "result" where "result"."id"');
    expect(stub.requests).toHaveLength(2);
  });

  it('maps a conditional insert miss to a duplicate and emits no audit event', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(emptyResult()),
      () => neonBatchResponse([rawResult(), rawResult(), rawResult(), resultResult(), rawResult()]),
      () => neonResponse(resultResult()),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await expect(createResult(ctx, input)).rejects.toMatchObject({
      code: 'DUPLICATE_RESULT',
      details: { existingResultId: RESULT_ID },
    });

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(5);
    expect(statements[4].query).toContain('insert into "audit_event"');
    expect(statements[4].query).toContain('exists (select 1 from "result" where "result"."id"');
    expect(stub.requests).toHaveLength(3);
  });

  it('updates under the lock with relationship and duplicate guards', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(resultResult()),
      () => neonBatchResponse([rawResult(), rawResult(), idResult(), resultResult({ marksObtained: '90.00', grade: 'A' }), rawResult()]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await updateResult(ctx, RESULT_ID, { marksObtained: 90 });

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(5);
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('pg_advisory_xact_lock');
    expect(statements[2].query).toContain('update "result" as target');
    expect(statements[2].query).toContain('"student" as context_student');
    expect(statements[2].query).toContain('"subject_offering" as context_offering');
    expect(statements[2].query).toContain('existing_result."student_id"');
    expect(statements[2].query).toContain('"updated_at" = now()');
    expect(statements[4].query).toContain('insert into "audit_event"');
    expect(statements[4].query).toContain('exists (select 1 from "result" where "result"."id"');
  });

  it('revalidates a conditional update miss and emits no audit event', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(resultResult()),
      () => neonBatchResponse([rawResult(), rawResult(), rawResult(), resultResult(), rawResult()]),
      () => neonResponse(resultResult()),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await expect(updateResult(ctx, RESULT_ID, { marksObtained: 90 })).rejects.toMatchObject({
      code: 'RESULT_WRITE_REJECTED',
    });

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(5);
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('pg_advisory_xact_lock');
    expect(statements[4].query).toContain('insert into "audit_event"');
    expect(statements[4].query).toContain('exists (select 1 from "result" where "result"."id"');
  });

  it('deletes drafts under the same lock and audits inside the batch', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(resultResult()),
      () => neonBatchResponse([rawResult(), rawResult(), idResult(), rawResult()]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await deleteResult(ctx, RESULT_ID);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(4);
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('pg_advisory_xact_lock');
    expect(statements[2].query).toContain('delete from "result" as target');
    expect(statements[2].query).toContain('"publication_state" = \'draft\'');
    expect(statements[3].query).toContain('insert into "audit_event"');
    expect(statements[3].query).toContain('not exists (select 1 from "result" where "result"."id"');
    expect(stub.requests).toHaveLength(2);
  });

  it('archives published results under the same lock and audits result.archived', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(resultResult({ publicationState: 'published' })),
      () => neonBatchResponse([rawResult(), rawResult(), idResult(), resultResult({ publicationState: 'archived' }), rawResult()]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await deleteResult(ctx, RESULT_ID);

    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(5);
    expect(statements[2].query).toContain('update "result" as target');
    expect(statements[2].query).toContain('"publication_state" = \'archived\'');
    expect(statements[4].query).toContain('insert into "audit_event"');
    expect(statements[4].query).toContain('"publication_state" = \'archived\'');
  });
});
