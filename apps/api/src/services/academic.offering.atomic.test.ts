import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assignment, note, subjectOffering } from '@campusos/db';
import { ADVISORY_GLOBAL_NAMESPACE, ADVISORY_RESOURCE_NAMESPACE, advisoryKey, OFFERING_LOCK_KEY } from '../db/offeringLock';
import type { AuthCtx } from '../lib/auth-context';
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
  const ctx: AuthCtx = { db: {} as never, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(assertOfferingContext).mockResolvedValue(undefined);
  });

  afterEach(() => {
    if (stub) restoreNeonFetch(stub);
    stub = undefined;
    vi.restoreAllMocks();
  });

  it('deletes an offering under the shared lock with a guarded audit in the same batch', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(neonResult(tableFields(subjectOffering), [offeringRow()])),
      () => neonResponse(dependencyCounts()),
      () => neonBatchResponse([rawResult(), idResult(OFFERING_ID), rawResult()]),
    ]);
    const localCtx: AuthCtx = { ...ctx, db: stub.db };

    await deleteOffering(localCtx, OFFERING_ID);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(3);
    expect(statements[0].params).toEqual([String(ADVISORY_GLOBAL_NAMESPACE), String(OFFERING_LOCK_KEY)]);
    expect(statements[1].query).toContain('delete from "subject_offering" as target');
    expect(statements[1].query).toContain('exists (select 1 from "note"');
    expect(statements[2].query).toContain('insert into "audit_event"');
    expect(statements[2].query).toContain('not exists (select 1 from "subject_offering"');
    expect(stub.requests).toHaveLength(3);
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
  });

  it('creates a note under the offering lock and sorted narrow locks with a guarded insert', async () => {
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(NOTE_ID);
    stub = createNeonFetchDb([
      () => neonBatchResponse([rawResult(), rawResult(), rawResult(), idResult(NOTE_ID), neonResult(tableFields(note), [noteRow()]), rawResult()]),
      () => neonResponse(emptyResult()),
    ]);
    const localCtx: AuthCtx = { ...ctx, db: stub.db };

    await createNote(localCtx, 'user-1', noteInput);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(6);
    expect(statements[0].params).toEqual([String(ADVISORY_GLOBAL_NAMESPACE), String(OFFERING_LOCK_KEY)]);
    const narrowKeys = [
      advisoryKey('note', COURSE_ID, SUBJECT_ID, '3'),
      advisoryKey('note-id', NOTE_ID),
    ].sort((left, right) => left - right);
    expect(statements[1].params).toEqual([String(ADVISORY_RESOURCE_NAMESPACE), String(narrowKeys[0])]);
    expect(statements[2].params).toEqual([String(ADVISORY_RESOURCE_NAMESPACE), String(narrowKeys[1])]);
    expect(statements[3].query).toContain('insert into "note"');
    expect(statements[3].query).toContain('"subject_offering" as offering');
    expect(statements[4].query).toContain('from "note"');
    expect(statements[5].query).toContain('insert into "audit_event"');
  });

  it('creates an assignment under the offering lock and sorted narrow locks with a guarded insert', async () => {
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(ASSIGNMENT_ID);
    stub = createNeonFetchDb([
      () => neonBatchResponse([
        rawResult(),
        rawResult(),
        rawResult(),
        idResult(ASSIGNMENT_ID),
        neonResult(tableFields(assignment), [assignmentRow()]),
        rawResult(),
      ]),
      () => neonResponse(emptyResult()),
    ]);
    const localCtx: AuthCtx = { ...ctx, db: stub.db };

    await createAssignment(localCtx, 'user-1', assignmentInput);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(6);
    expect(statements[0].params).toEqual([String(ADVISORY_GLOBAL_NAMESPACE), String(OFFERING_LOCK_KEY)]);
    const narrowKeys = [
      advisoryKey('assignment', COURSE_ID, SUBJECT_ID, '3'),
      advisoryKey('assignment-id', ASSIGNMENT_ID),
    ].sort((left, right) => left - right);
    expect(statements[1].params).toEqual([String(ADVISORY_RESOURCE_NAMESPACE), String(narrowKeys[0])]);
    expect(statements[2].params).toEqual([String(ADVISORY_RESOURCE_NAMESPACE), String(narrowKeys[1])]);
    expect(statements[3].query).toContain('insert into "assignment"');
    expect(statements[3].query).toContain('"subject_offering" as offering');
    expect(statements[4].query).toContain('from "assignment"');
    expect(statements[5].query).toContain('insert into "audit_event"');
  });

  it('revalidates a guarded note insert miss and emits no audit event', async () => {
    stub = createNeonFetchDb([
      () => neonBatchResponse([rawResult(), rawResult(), rawResult(), rawResult(), neonResult(tableFields(note), [noteRow()]), rawResult()]),
    ]);
    const localCtx: AuthCtx = { ...ctx, db: stub.db };

    await expect(createNote(localCtx, 'user-1', noteInput)).rejects.toMatchObject({
      code: 'NOTE_WRITE_REJECTED',
    });

    expect(assertOfferingContext).toHaveBeenCalledTimes(2);
  });
});
