import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assignment, note, subjectOffering } from '@campusos/db';
import { ASSIGNMENT_LOCK_KEY, NOTE_LOCK_KEY, OFFERING_LOCK_KEY } from '../db/offeringLock';
import type { AuthCtx } from '../lib/auth-context';
import { writeAudit } from '../lib/audit';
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
import { deleteOffering } from './academic';
import { createAssignment, createNote, type AssignmentInput, type NoteInput } from './learning';
import { assertOfferingContext } from './academic';

vi.mock('./academic', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./academic')>();
  return { ...actual, assertOfferingContext: vi.fn() };
});
vi.mock('../lib/audit');

const OFFERING_ID = '11111111-1111-4111-8111-111111111111';
const COURSE_ID = '22222222-2222-4222-8222-222222222222';
const SUBJECT_ID = '33333333-3333-4333-8333-333333333333';
const NOTE_ID = '44444444-4444-4444-8444-444444444444';
const ASSIGNMENT_ID = '55555555-5555-4555-8555-555555555555';
const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');

const noteInput: NoteInput = {
  title: 'Lecture 1',
  content: 'Notes body',
  subjectId: SUBJECT_ID,
  courseId: COURSE_ID,
  semester: 3,
};

const assignmentInput: AssignmentInput = {
  title: 'HW1',
  description: 'Exercises',
  subjectId: SUBJECT_ID,
  courseId: COURSE_ID,
  semester: 3,
  issueDate: '2026-06-01',
  dueDate: '2026-06-15',
  maxMarks: 80,
};

function rawResult(rows: unknown[][] = [], fields: Array<{ name: string; dataTypeID: number }> = []) {
  return {
    command: 'OK',
    rowCount: rows.length,
    rowAsArray: true,
    fields,
    rows,
  } as never;
}

function emptyResult() {
  return neonResult([], []);
}

function idResult(id: string) {
  return rawResult([[id]], [{ name: 'id', dataTypeID: 2950 }]);
}

function offeringRow() {
  return tableRow(subjectOffering, {
    id: OFFERING_ID,
    courseId: COURSE_ID,
    subjectId: SUBJECT_ID,
    semester: 3,
    isRequired: false,
    credits: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  });
}

function noteRow() {
  return tableRow(note, {
    id: NOTE_ID,
    ...noteInput,
    authorId: 'user-1',
    publicationState: 'draft',
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  });
}

function assignmentRow() {
  return tableRow(assignment, {
    id: ASSIGNMENT_ID,
    ...assignmentInput,
    maxMarks: '80.00',
    authorId: 'user-1',
    publicationState: 'draft',
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  });
}

function dependencyCounts(notes = 0) {
  return neonResult(
    ['notes', 'assignments', 'submissions', 'timetableEntries', 'examEntries', 'results'].map((name) => ({
      name,
      dataTypeID: 25,
    })),
    [[String(notes), '0', '0', '0', '0', '0']]
  );
}

describe('offering integrity at the Neon HTTP boundary', () => {
  let stub: NeonFetchStub | undefined;
  let auditAtRequestCount: number | undefined;
  const ctx: AuthCtx = { db: {} as never, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

  beforeEach(() => {
    vi.resetAllMocks();
    auditAtRequestCount = undefined;
    vi.mocked(assertOfferingContext).mockResolvedValue(undefined);
    vi.mocked(writeAudit).mockImplementation(() => {
      auditAtRequestCount = stub?.requests.length;
      return Promise.resolve(undefined as never);
    });
  });

  afterEach(() => {
    if (stub) restoreNeonFetch(stub);
    stub = undefined;
  });

  it('deletes an offering under the shared lock only when no dependent exists', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(neonResult(tableFields(subjectOffering), [offeringRow()])),
      () => neonResponse(dependencyCounts()),
      () => neonBatchResponse([rawResult(), idResult(OFFERING_ID)]),
      () => neonResponse(emptyResult()),
    ]);
    const localCtx: AuthCtx = { ...ctx, db: stub.db };

    await deleteOffering(localCtx, OFFERING_ID);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(2);
    expect(statements[0].params).toEqual([String(OFFERING_LOCK_KEY)]);
    expect(statements[1].query).toContain('delete from "subject_offering" as target');
    expect(statements[1].query).toContain('exists (select 1 from "note"');
    expect(stub.requests).toHaveLength(3);
    expect(auditAtRequestCount).toBe(3);
  });

  it('refuses deletion when a dependent note exists and emits no audit event', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(neonResult(tableFields(subjectOffering), [offeringRow()])),
      () => neonResponse(dependencyCounts(1)),
    ]);
    const localCtx: AuthCtx = { ...ctx, db: stub.db };

    await expect(deleteOffering(localCtx, OFFERING_ID)).rejects.toMatchObject({
      code: 'OFFERING_HAS_DEPENDENCIES',
      details: { dependencies: { notes: 1 } },
    });

    expect(stub.batches).toHaveLength(0);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('creates a note under the same offering lock with a guarded insert', async () => {
    stub = createNeonFetchDb([
      () => neonBatchResponse([rawResult(), rawResult(), idResult(NOTE_ID), neonResult(tableFields(note), [noteRow()])]),
      () => neonResponse(emptyResult()),
    ]);
    const localCtx: AuthCtx = { ...ctx, db: stub.db };

    await createNote(localCtx, 'user-1', noteInput);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(4);
    expect(statements[0].params).toEqual([String(OFFERING_LOCK_KEY)]);
    expect(statements[1].params).toEqual([String(NOTE_LOCK_KEY)]);
    expect(statements[2].query).toContain('insert into "note"');
    expect(statements[2].query).toContain('"subject_offering" as offering');
    expect(statements[3].query).toContain('from "note"');
    expect(auditAtRequestCount).toBe(1);
  });

  it('creates an assignment under the same offering lock with a guarded insert', async () => {
    stub = createNeonFetchDb([
      () => neonBatchResponse([
        rawResult(),
        rawResult(),
        idResult(ASSIGNMENT_ID),
        neonResult(tableFields(assignment), [assignmentRow()]),
      ]),
      () => neonResponse(emptyResult()),
    ]);
    const localCtx: AuthCtx = { ...ctx, db: stub.db };

    await createAssignment(localCtx, 'user-1', assignmentInput);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(4);
    expect(statements[0].params).toEqual([String(OFFERING_LOCK_KEY)]);
    expect(statements[1].params).toEqual([String(ASSIGNMENT_LOCK_KEY)]);
    expect(statements[2].query).toContain('insert into "assignment"');
    expect(statements[2].query).toContain('"subject_offering" as offering');
    expect(statements[3].query).toContain('from "assignment"');
    expect(auditAtRequestCount).toBe(1);
  });

  it('revalidates a guarded note insert miss and emits no audit event', async () => {
    stub = createNeonFetchDb([
      () => neonBatchResponse([rawResult(), rawResult(), rawResult(), neonResult(tableFields(note), [noteRow()])]),
    ]);
    const localCtx: AuthCtx = { ...ctx, db: stub.db };

    await expect(createNote(localCtx, 'user-1', noteInput)).rejects.toMatchObject({
      code: 'NOTE_WRITE_REJECTED',
    });

    expect(assertOfferingContext).toHaveBeenCalledTimes(2);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});
