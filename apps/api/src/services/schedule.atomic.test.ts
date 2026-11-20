import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { examEntry } from '@campusos/db';
import type { AuthCtx } from '../lib/auth-context';
import { writeAudit } from '../lib/audit';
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
  publishExamEntry,
  updateExamEntry,
  type ExamInput,
} from './schedule';

vi.mock('../repositories/academic');
vi.mock('../lib/audit');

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
  let auditAtRequestCount: number | undefined;

  beforeEach(() => {
    vi.resetAllMocks();
    auditAtRequestCount = undefined;
    vi.mocked(academicRepo.listOfferings).mockResolvedValue({ rows: [], total: 1 } as never);
    vi.mocked(academicRepo.listFacultySubjects).mockResolvedValue({ rows: [], total: 1 } as never);
    vi.mocked(writeAudit).mockImplementation(() => {
      auditAtRequestCount = stub?.requests.length;
      return Promise.resolve(undefined as never);
    });
  });

  afterEach(() => {
    if (stub) restoreNeonFetch(stub);
    stub = undefined;
  });

  it('takes the advisory lock before the guarded insert and audits only after commit', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(emptyResult()),
      () => neonBatchResponse([rawResult(), rawResult(), idResult(), examResult()]),
      () => neonResponse(emptyResult()),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await createExamEntry(ctx, input);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(4);
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('pg_advisory_xact_lock');
    expect(statements[0].params[0]).not.toBe(statements[1].params[0]);
    expect(statements[2].query).toContain('insert into "exam_entry"');
    expect(statements[2].query).toContain('"subject_offering" as offering');
    expect(statements[2].query).toContain('"faculty_subject" as assignment');
    expect(statements[2].query).toContain('conflicting."publication_state" = \'published\'');
    expect(statements[3].query).toContain('from "exam_entry"');
    expect(stub.statements).toHaveLength(1);
    expect(writeAudit).toHaveBeenCalledTimes(1);
    expect(auditAtRequestCount).toBe(2);
  });

  it('updates under the same lock with offering, assignment and published-conflict guards', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(examResult()),
      () => neonResponse(emptyResult()),
      () => neonBatchResponse([rawResult(), rawResult(), idResult(), examResult()]),
      () => neonResponse(emptyResult()),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await updateExamEntry(ctx, EXAM_ID, { venue: 'Hall B' });

    const statements = stub.batches[0].body.queries ?? [];
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('pg_advisory_xact_lock');
    expect(statements[2].query).toContain('update "exam_entry" as target');
    expect(statements[2].query).toContain('"subject_offering" as offering');
    expect(statements[2].query).toContain('"faculty_subject" as assignment');
    expect(statements[2].query).toContain('conflicting."publication_state" = \'published\'');
    expect(statements[2].query).toContain('"updated_at" = now()');
  });

  it('validates publication before writing; a conditional miss leaves no audit event', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(examResult()),
      () => neonResponse(emptyResult()),
      () => neonBatchResponse([rawResult(), rawResult(), rawResult(), examResult()]),
      () => neonResponse(neonResult([{ name: 'id', dataTypeID: 2950 }], [[EXAM_ID]])),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await expect(publishExamEntry(ctx, EXAM_ID, 'published')).rejects.toMatchObject({
      code: 'EXAM_CONFLICT',
      message: 'Cannot publish: the cohort has an overlapping published exam',
    });

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('pg_advisory_xact_lock');
    expect(statements[2].query).toContain('update "exam_entry" as target');
    expect(statements[2].query).toContain('conflicting."publication_state" = \'published\'');
    expect(stub.requests).toHaveLength(4);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('publishes under the lock and writes the audit event after the batch', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(examResult()),
      () => neonResponse(emptyResult()),
      () => neonBatchResponse([rawResult(), rawResult(), idResult(), examResult('published')]),
      () => neonResponse(emptyResult()),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    const out = await publishExamEntry(ctx, EXAM_ID, 'published');

    expect(out.publicationState).toBe('published');
    expect(stub.batches).toHaveLength(1);
    expect(stub.batches[0].body.queries?.[0].query).toContain('pg_advisory_xact_lock');
    expect(stub.batches[0].body.queries?.[1].query).toContain('pg_advisory_xact_lock');
    expect(stub.requests).toHaveLength(3);
    expect(writeAudit).toHaveBeenCalledTimes(1);
    expect(auditAtRequestCount).toBe(3);
  });
});
