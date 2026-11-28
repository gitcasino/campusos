import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assignment, note, submission } from '@campusos/db';
import { ADVISORY_GLOBAL_NAMESPACE, ADVISORY_RESOURCE_NAMESPACE, advisoryKey, OFFERING_LOCK_KEY } from '../db/offeringLock';
import type { AuthCtx } from '../lib/auth-context';
import * as scope from '../lib/scope';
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
import { deleteAssignment, deleteNote, upsertOwnSubmission } from './learning';

vi.mock('../lib/scope');

const NOTE_ID = '11111111-1111-4111-8111-111111111111';
const ASSIGNMENT_ID = '22222222-2222-4222-8222-222222222222';
const SUBMISSION_ID = '33333333-3333-4333-8333-333333333333';
const STUDENT_ID = '44444444-4444-4444-8444-444444444444';
const COURSE_ID = '55555555-5555-4555-8555-555555555555';
const SUBJECT_ID = '66666666-6666-4666-8666-666666666666';
const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');

const noteRow = (publicationState: 'draft' | 'published' = 'draft') =>
  tableRow(note, {
    id: NOTE_ID,
    title: 'Notes',
    content: 'Body',
    subjectId: SUBJECT_ID,
    authorId: 'user-1',
    courseId: COURSE_ID,
    semester: 3,
    publicationState,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  });

const assignmentRow = (publicationState: 'draft' | 'published' = 'draft') =>
  tableRow(assignment, {
    id: ASSIGNMENT_ID,
    title: 'Homework',
    description: 'Do it',
    subjectId: SUBJECT_ID,
    authorId: 'user-1',
    courseId: COURSE_ID,
    semester: 3,
    issueDate: '2026-01-01',
    dueDate: '2099-01-15',
    maxMarks: '80.00',
    publicationState,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  });

const submissionRow = () =>
  tableRow(submission, {
    id: SUBMISSION_ID,
    assignmentId: ASSIGNMENT_ID,
    studentId: STUDENT_ID,
    content: 'answers',
    submittedAt: new Date(),
    status: 'submitted',
    marks: null,
    feedback: null,
    gradedAt: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  });

function rawResult() {
  return {
    command: 'OK',
    rowCount: 0,
    rowAsArray: true,
    fields: [],
    rows: [],
  } as never;
}

function idResult(id: string) {
  return {
    command: 'OK',
    rowCount: 1,
    rowAsArray: true,
    fields: [{ name: 'id', dataTypeID: 2950 }],
    rows: [[id]],
  } as never;
}

function submissionKeyResult() {
  return {
    command: 'OK',
    rowCount: 1,
    rowAsArray: true,
    fields: [
      { name: 'assignment_id', dataTypeID: 2950 },
      { name: 'student_id', dataTypeID: 2950 },
    ],
    rows: [[ASSIGNMENT_ID, STUDENT_ID]],
  } as never;
}

function countResult(count: number) {
  return neonResult([{ name: 'count', dataTypeID: 25 }], [[String(count)]]);
}

function emptyResult() {
  return neonResult([], []);
}

describe('learning destructive writes at the Neon HTTP boundary', () => {
  let stub: NeonFetchStub | undefined;

  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    if (stub) restoreNeonFetch(stub);
    stub = undefined;
  });

  it('deletes draft notes under the offering and note locks', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(neonResult(tableFields(note), [noteRow()])),
      () => neonBatchResponse([
        rawResult(),
        rawResult(),
        idResult(NOTE_ID),
        neonResult(tableFields(note), [noteRow()]),
        rawResult(),
      ]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await deleteNote(ctx, 'user-1', NOTE_ID);

    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(5);
    expect(statements[0].params).toEqual([String(ADVISORY_GLOBAL_NAMESPACE), String(OFFERING_LOCK_KEY)]);
    expect(statements[1].params).toEqual([String(ADVISORY_RESOURCE_NAMESPACE), String(advisoryKey('note-id', NOTE_ID))]);
    expect(statements[2].query).toContain('delete from "note" as target');
    expect(statements[2].query).toContain('"publication_state" = \'draft\'');
    expect(statements[4].query).toContain('insert into "audit_event"');
    expect(statements[4].query).toContain('not exists (select 1 from "note" where "note"."id"');
  });

  it('archives published notes instead of deleting them', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(neonResult(tableFields(note), [noteRow('published')])),
      () => neonBatchResponse([
        rawResult(),
        rawResult(),
        idResult(NOTE_ID),
        neonResult(tableFields(note), [noteRow('published')]),
      ]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await deleteNote(ctx, 'user-1', NOTE_ID);

    const statements = stub.batches[0].body.queries ?? [];
    expect(statements[2].query).toContain('update "note" as target');
    expect(statements[2].query).toContain('"publication_state" = \'archived\'');
    expect(statements[4].query).toContain('insert into "audit_event"');
    expect(statements[4].query).toContain('"publication_state" = \'archived\'');
  });

  it('rejects assignment deletion when submissions exist', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(neonResult(tableFields(assignment), [assignmentRow()])),
      () => neonResponse(countResult(1)),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await expect(deleteAssignment(ctx, 'user-1', ASSIGNMENT_ID)).rejects.toMatchObject({
      code: 'ASSIGNMENT_HAS_SUBMISSIONS',
      details: { submissions: 1 },
    });
    expect(stub.batches).toHaveLength(0);
  });

  it('deletes draft assignments under the offering and assignment locks', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(neonResult(tableFields(assignment), [assignmentRow()])),
      () => neonResponse(countResult(0)),
      () => neonBatchResponse([
        rawResult(),
        rawResult(),
        idResult(ASSIGNMENT_ID),
        neonResult(tableFields(assignment), [assignmentRow()]),
        rawResult(),
      ]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await deleteAssignment(ctx, 'user-1', ASSIGNMENT_ID);

    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(5);
    expect(statements[0].params).toEqual([String(ADVISORY_GLOBAL_NAMESPACE), String(OFFERING_LOCK_KEY)]);
    expect(statements[1].params).toEqual([String(ADVISORY_RESOURCE_NAMESPACE), String(advisoryKey('assignment-id', ASSIGNMENT_ID))]);
    expect(statements[2].query).toContain('delete from "assignment" as target');
    expect(statements[2].query).toContain('not exists (select 1 from "submission"');
    expect(statements[4].query).toContain('insert into "audit_event"');
    expect(statements[4].query).toContain('not exists (select 1 from "assignment" where "assignment"."id"');
  });

  it('takes sorted assignment and submission locks when a student submits', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(neonResult(tableFields(assignment), [assignmentRow('published')])),
      () => neonResponse(emptyResult()),
      () => neonBatchResponse([
        rawResult(),
        rawResult(),
        submissionKeyResult(),
        neonResult(tableFields(submission), [submissionRow()]),
        rawResult(),
      ]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'student' };
    vi.mocked(scope.requireStudentIdForUser).mockResolvedValue(STUDENT_ID);
    vi.mocked(scope.studentCohortForUser).mockResolvedValue({
      programId: COURSE_ID,
      currentSemester: 3,
    } as never);

    await upsertOwnSubmission(ctx, 'user-1', ASSIGNMENT_ID, { content: 'answers' });

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    const narrowKeys = [
      advisoryKey('assignment-id', ASSIGNMENT_ID),
      advisoryKey('submission', ASSIGNMENT_ID, STUDENT_ID),
    ].sort((left, right) => left - right);
    expect(statements[0].params).toEqual([String(ADVISORY_RESOURCE_NAMESPACE), String(narrowKeys[0])]);
    expect(statements[1].params).toEqual([String(ADVISORY_RESOURCE_NAMESPACE), String(narrowKeys[1])]);
    expect(statements[2].query).toContain('insert into "submission"');
    expect(statements[2].query).toContain('"publication_state" = \'published\'');
    expect(statements[4].query).toContain('insert into "audit_event"');
  });
});
