import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { examEntry } from '@campusos/db';
import type { AuthCtx } from '../lib/auth-context';
import * as academicRepo from '../repositories/academic';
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
import {
  createExamEntry,
  deleteExamEntry,
  publishExamEntry,
  updateExamEntry,
  type ExamInput,
} from './schedule';

vi.mock('../repositories/academic');

const EXAM_ID = '11111111-1111-4111-8111-111111111111';
const COURSE_ID = '22222222-2222-4222-8222-222222222222';
const SUBJECT_ID = '33333333-3333-4333-8333-333333333333';

const input: ExamInput = {
  courseId: COURSE_ID,
  semester: 3,
  subjectId: SUBJECT_ID,
  examDate: '2026-12-01',
  startTime: '09:00',
  endTime: '11:00',
  venue: 'Hall A',
  academicTerm: '2026-S1',
};

function examRow(publicationState: 'draft' | 'published' | 'archived' = 'draft') {
  return tableRow(examEntry, {
    id: EXAM_ID,
    ...input,
    publicationState,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  });
}

function examResult(publicationState: 'draft' | 'published' | 'archived' = 'draft') {
  return neonResult(tableFields(examEntry), [examRow(publicationState)]);
}

function idResult() {
  return rawResult([[EXAM_ID]], [{ name: 'id', dataTypeID: 2950 }]);
}

function emptyResult() {
  return neonResult([], []);
}

function rawResult(
  rows: unknown[][] = [],
  fields: Array<{ name: string; dataTypeID: number }> = [],
) {
  return {
    command: 'OK',
    rowCount: rows.length,
    rowAsArray: true,
    fields,
    rows,
  } as never;
}

describe('exam lifecycle atomic writes', () => {
  let stub: NeonFetchStub | undefined;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(academicRepo.listOfferings).mockResolvedValue({ rows: [], total: 1 } as never);
    vi.mocked(academicRepo.listFacultySubjects).mockResolvedValue({ rows: [], total: 1 } as never);
  });

  afterEach(() => {
    if (stub) restoreNeonFetch(stub);
    stub = undefined;
  });

  it('takes the advisory lock and appends the guarded audit insert to the same batch', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(emptyResult()),
      () => neonBatchResponse([rawResult(), rawResult(), idResult(), examResult(), rawResult()]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await createExamEntry(ctx, input);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(5);
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('pg_advisory_xact_lock');
    expect(statements[0].params[0]).toBe(statements[1].params[0]);
    expect(statements[0].params[1]).not.toBe(statements[1].params[1]);
    expect(statements[2].query).toContain('insert into "exam_entry"');
    expect(statements[2].query).toContain('"subject_offering" as offering');
    expect(statements[2].query).toContain('"faculty_subject" as assignment');
    expect(statements[2].query).toContain('conflicting."publication_state" = \'published\'');
    expect(statements[3].query).toContain('from "exam_entry"');
    expect(statements[4].query).toContain('insert into "audit_event"');
    expect(statements[4].query).toContain('exists (select 1 from "exam_entry"');
    expect(stub.statements).toHaveLength(1);
    expect(stub.requests).toHaveLength(2);
  });

  it('updates under the same lock with an audit guard on the post-state', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(examResult()),
      () => neonResponse(emptyResult()),
      () => neonBatchResponse([rawResult(), rawResult(), idResult(), examResult(), rawResult()]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await updateExamEntry(ctx, EXAM_ID, { venue: 'Hall B' });

    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(5);
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('pg_advisory_xact_lock');
    expect(statements[2].query).toContain('update "exam_entry" as target');
    expect(statements[2].query).toContain('"subject_offering" as offering');
    expect(statements[2].query).toContain('"faculty_subject" as assignment');
    expect(statements[2].query).toContain('conflicting."publication_state" = \'published\'');
    expect(statements[2].query).toContain('"updated_at" = now()');
    expect(statements[4].query).toContain('insert into "audit_event"');
    expect(statements[4].query).toContain('"exam_entry"."venue" = $');
  });

  it('validates publication before writing; a conditional miss leaves no separate audit request', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(examResult()),
      () => neonResponse(emptyResult()),
      () => neonBatchResponse([rawResult(), rawResult(), rawResult(), examResult(), rawResult()]),
      () => neonResponse(neonResult([{ name: 'id', dataTypeID: 2950 }], [[EXAM_ID]])),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await expect(publishExamEntry(ctx, EXAM_ID, 'published')).rejects.toMatchObject({
      code: 'EXAM_CONFLICT',
      message: 'Cannot publish: the cohort has an overlapping published exam',
    });

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(5);
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('pg_advisory_xact_lock');
    expect(statements[2].query).toContain('update "exam_entry" as target');
    expect(statements[2].query).toContain('conflicting."publication_state" = \'published\'');
    expect(statements[4].query).toContain('insert into "audit_event"');
    expect(statements[4].query).toContain('"exam_entry"."publication_state" = $');
    expect(stub.requests).toHaveLength(4);
    expect(stub.statements.filter((request) => request.body.query?.includes('audit_event'))).toHaveLength(0);
  });

  it('publishes under the lock with a post-state audit guard and state metadata', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(examResult()),
      () => neonResponse(emptyResult()),
      () => neonBatchResponse([rawResult(), rawResult(), idResult(), examResult('published'), rawResult()]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    const out = await publishExamEntry(ctx, EXAM_ID, 'published');

    expect(out.publicationState).toBe('published');
    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(5);
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('pg_advisory_xact_lock');
    expect(statements[4].query).toContain('insert into "audit_event"');
    expect(statements[4].query).toContain('"exam_entry"."publication_state" = $');
    expect(statements[4].params).toContain('exam_entry.published');
    expect(statements[4].params).toContain('published');
    expect(stub.requests).toHaveLength(3);
  });

  it('deletes with a not-exists audit guard in the same batch', async () => {
    stub = createNeonFetchDb([
      () => neonBatchResponse([rawResult(), rawResult(), idResult(), rawResult()]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await deleteExamEntry(ctx, EXAM_ID);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(4);
    expect(statements[2].query).toContain('delete from "exam_entry"');
    expect(statements[3].query).toContain('insert into "audit_event"');
    expect(statements[3].query).toContain('not exists (select 1 from "exam_entry"');
    expect(stub.requests).toHaveLength(1);
  });
});
