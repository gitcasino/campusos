// Repository tests for learning: results, notes, assignments, submissions.
// The recording Neon HTTP client keeps real Drizzle in the loop so SQL,
// params, joins (including the deliberate row/count join differences),
// correlated subselects, and row mapping are asserted as production emits
// them (see recordingClient.ts).

import { describe, expect, it } from 'vitest';
import { assignment, note, result, submission } from '@campusos/db';
import { ADVISORY_GLOBAL_NAMESPACE, ADVISORY_RESOURCE_NAMESPACE, advisoryKey, OFFERING_LOCK_KEY } from '../db/offeringLock';
import { auditFromContext, prepareAuditEvent } from '../lib/audit';
import type { ListQuery } from '../lib/pagination';
import {
  archiveAssignmentAtomically,
  archiveNoteAtomically,
  archiveResultAtomically,
  createAssignmentAtomically,
  createResultAtomically,
  createNoteAtomically,
  countSubmissionsForAssignment,
  deleteAssignmentAtomically,
  deleteNoteAtomically,
  deleteResult,
  deleteResultAtomically,
  findResultByBusinessKey,
  getAssignmentById,
  getNoteById,
  getResultById,
  getSubmissionById,
  getSubmissionForStudent,
  insertAssignment,
  insertNote,
  insertResult,
  listAssignments,
  listNotes,
  listResults,
  listSubmissions,
  updateAssignment,
  updateAssignmentAtomically,
  updateNote,
  updateNoteAtomically,
  updateResult,
  updateResultAtomically,
  updateSubmission,
  upsertSubmission,
} from './learning';
import { countRow, createRecordingDb, oneRow, tableRow } from './recordingClient';

const page1: ListQuery = { page: 1, pageSize: 20 };
const isoDate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const createdAt = new Date('2026-01-01T00:00:00.000Z');
const updatedAt = new Date('2026-02-01T00:00:00.000Z');

const resultRow = (overrides: Record<string, unknown> = {}) =>
  tableRow(result, {
    id: 'r1',
    studentId: 'st1',
    subjectId: 's1',
    academicTerm: '2026S',
    assessmentType: 'exam',
    marksObtained: '85.50',
    maxMarks: '100.00',
    grade: 'A',
    publicationState: 'published',
    publishedAt: new Date('2026-03-01T00:00:00.000Z'),
    createdAt,
    updatedAt,
    ...overrides,
  });

const noteRow = (overrides: Record<string, unknown> = {}) =>
  tableRow(note, {
    id: 'n1',
    title: 'Week 1 notes',
    content: 'Content',
    subjectId: 's1',
    authorId: 'u1',
    courseId: 'c1',
    semester: 3,
    publicationState: 'published',
    createdAt,
    updatedAt,
    ...overrides,
  });

const assignmentRow = (overrides: Record<string, unknown> = {}) =>
  tableRow(assignment, {
    id: 'a1',
    title: 'HW 1',
    description: 'Do it',
    subjectId: 's1',
    authorId: 'u1',
    courseId: 'c1',
    semester: 3,
    issueDate: '2026-01-01',
    dueDate: '2026-01-15',
    maxMarks: '10.00',
    publicationState: 'published',
    createdAt,
    updatedAt,
    ...overrides,
  });

const submissionRow = (overrides: Record<string, unknown> = {}) =>
  tableRow(submission, {
    id: 'sub1',
    assignmentId: 'a1',
    studentId: 'st1',
    content: 'my work',
    submittedAt: new Date('2026-01-14T00:00:00.000Z'),
    status: 'submitted',
    marks: null,
    feedback: null,
    gradedAt: null,
    createdAt,
    updatedAt,
    ...overrides,
  });

describe('listResults', () => {
  const joinedRow = () => [
    ...resultRow(),
    'CS101',
    'Intro',
    'Ada Lovelace',
    'REG-001',
  ];

  it('joins subject and student and flattens the nested row', async () => {
    const { db, queries } = createRecordingDb([[joinedRow()], [countRow(7)]]);
    const resultPage = await listResults(db, page1, {
      studentId: 'st1',
      subjectIds: ['s1', 's2'],
      academicTerm: '2026S',
      publicationState: 'published',
    });
    expect(resultPage.rows).toEqual([
      {
        id: 'r1',
        studentId: 'st1',
        subjectId: 's1',
        academicTerm: '2026S',
        assessmentType: 'exam',
        marksObtained: '85.50',
        maxMarks: '100.00',
        grade: 'A',
        publicationState: 'published',
        publishedAt: new Date('2026-03-01T00:00:00.000Z'),
        createdAt,
        updatedAt,
        subjectCode: 'CS101',
        subjectName: 'Intro',
        studentName: 'Ada Lovelace',
        registrationNumber: 'REG-001',
      },
    ]);
    expect(resultPage.total).toBe(7);
    expect(queries[0].sql).toContain('inner join "subject" on "subject"."id" = "result"."subject_id"');
    expect(queries[0].sql).toContain('inner join "student" on "student"."id" = "result"."student_id"');
    expect(queries[0].sql).toContain(`"student"."first_name" || ' ' || "student"."last_name"`);
    expect(queries[0].sql).toContain(
      'where ("result"."student_id" = $1 and "result"."subject_id" in ($2, $3) and "result"."academic_term" = $4 and "result"."publication_state" = $5)'
    );
    expect(queries[0].sql).toContain('order by "result"."created_at" desc limit $6');
    expect(queries[0].params).toEqual(['st1', 's1', 's2', '2026S', 'published', 20]);
  });

  it('counts without the joins while the rows query joins them', async () => {
    const { db, queries } = createRecordingDb([[joinedRow()], [countRow(7)]]);
    await listResults(db, page1, { subjectId: 's1' });
    expect(queries[0].sql).toContain('join');
    expect(queries[1].sql).toContain('select count(*) from "result"');
    expect(queries[1].sql).not.toContain('join');
    expect(queries[1].params).toEqual(['s1']);
  });

  it('filters everything out when subjectIds is an empty array', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const resultPage = await listResults(db, page1, { subjectIds: [] });
    expect(resultPage).toEqual({ rows: [], total: 0 });
    expect(queries[0].sql).toContain('false');
    expect(queries[0].params).toEqual([20]);
  });

  it('lists unfiltered results on page one', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    await listResults(db, page1);
    expect(queries[0].sql).not.toContain('where');
    expect(queries[0].params).toEqual([20]);
  });
});

describe('getResultById', () => {
  it('returns the result row', async () => {
    const { db, queries } = createRecordingDb([[resultRow()]]);
    await expect(getResultById(db, 'r1')).resolves.toMatchObject({ id: 'r1', marksObtained: '85.50' });
    expect(queries[0].sql).toContain('where "result"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['r1', 1]);
  });

  it('returns null when the result does not exist', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getResultById(db, 'missing')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('where "result"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['missing', 1]);
  });
});

describe('findResultByBusinessKey', () => {
  it('looks up the immutable student/subject/assessment identity', async () => {
    const { db, queries } = createRecordingDb([[resultRow()]]);
    const row = await findResultByBusinessKey(db, {
      studentId: 'st1',
      subjectId: 's1',
      assessmentType: 'exam',
    });
    expect(row).toMatchObject({ id: 'r1' });
    expect(queries[0].sql).toContain(
      'where ("result"."student_id" = $1 and "result"."subject_id" = $2 and "result"."assessment_type" = $3) limit $4'
    );
    expect(queries[0].params).toEqual(['st1', 's1', 'exam', 1]);
  });

  it('ignores academicTerm when matching the business key', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(findResultByBusinessKey(db, {
      studentId: 'st1',
      subjectId: 's1',
      assessmentType: 'quiz',
    })).resolves.toBeNull();
    expect(queries[0].sql).toContain(
      'where ("result"."student_id" = $1 and "result"."subject_id" = $2 and "result"."assessment_type" = $3) limit $4'
    );
    expect(queries[0].sql).not.toContain('"result"."academic_term"');
  });
});

describe('insertResult', () => {
  it('inserts and returns the full result row', async () => {
    const { db, queries } = createRecordingDb([[resultRow()]]);
    const row = await insertResult(db, {
      studentId: 'st1',
      subjectId: 's1',
      academicTerm: '2026S',
      assessmentType: 'exam',
      marksObtained: '85.50',
      maxMarks: '100.00',
      grade: 'A',
      publicationState: 'published',
      publishedAt: new Date('2026-03-01T00:00:00.000Z'),
    });
    expect(row).toMatchObject({ id: 'r1', marksObtained: '85.50' });
    expect(queries[0].sql).toContain('insert into "result"');
    expect(queries[0].params).toEqual([
      'st1',
      's1',
      '2026S',
      'exam',
      '85.50',
      '100.00',
      'A',
      'published',
      '2026-03-01T00:00:00.000Z',
    ]);
  });
});

describe('updateResult', () => {
  it('updates the given fields and returns the row', async () => {
    const { db, queries } = createRecordingDb([[resultRow({ marksObtained: '90.00', grade: 'A+' })]]);
    const row = await updateResult(db, 'r1', { marksObtained: '90.00', grade: 'A+' });
    expect(row).toMatchObject({ marksObtained: '90.00', grade: 'A+' });
    expect(queries[0].sql).toContain(
      'update "result" set "marks_obtained" = $1, "grade" = $2, "updated_at" = $3 where "result"."id" = $4'
    );
    expect(queries[0].params.slice(0, 2)).toEqual(['90.00', 'A+']);
    expect(queries[0].params[3]).toBe('r1');
  });

  it('returns null when the update matches no result', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(updateResult(db, 'missing', { grade: 'B' })).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('update "result" set "grade" = $1, "updated_at" = $2 where "result"."id" = $3');
    expect(queries[0].params[0]).toBe('B');
    expect(String(queries[0].params[1])).toMatch(isoDate);
    expect(queries[0].params[2]).toBe('missing');
  });
});

describe('deleteResult', () => {
  it('emits only the delete statement', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await deleteResult(db, 'r1');
    expect(queries[0].sql).toContain('delete from "result" where "result"."id" = $1');
    expect(queries[0].params).toEqual(['r1']);
  });
});

describe('archiveResultAtomically', () => {
  it('archives non-draft results under the offering and result locks', async () => {
    const { db, queries } = createRecordingDb([
      [],
      [],
      [oneRow('r1')],
      [resultRow({ publicationState: 'archived' })],
    ]);

    const row = await archiveResultAtomically(db, 'r1');

    expect(row?.publicationState).toBe('archived');
    expect(queries).toHaveLength(4);
    expect(queries[0].params).toEqual([ADVISORY_GLOBAL_NAMESPACE, OFFERING_LOCK_KEY]);
    expect(queries[1].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, advisoryKey('result-id', 'r1')]);
    expect(queries[2].sql).toContain('update "result" as target');
    expect(queries[2].sql).toContain('"publication_state" = \'archived\'');
  });
});

describe('listNotes', () => {
  const joinedRow = () => [...noteRow(), 'CS101', 'Intro', 'CS', 'Ada'];

  it('joins subject, course, and author and flattens the nested row', async () => {
    const { db, queries } = createRecordingDb([[joinedRow()], [countRow(4)]]);
    const page = await listNotes(db, { ...page1, q: 'hw' }, {
      subjectIds: ['s1', 's2'],
      semester: 3,
      publicationState: 'published',
    });
    expect(page.rows).toEqual([
      expect.objectContaining({
        id: 'n1',
        title: 'Week 1 notes',
        subjectCode: 'CS101',
        subjectName: 'Intro',
        courseCode: 'CS',
        authorName: 'Ada',
      }),
    ]);
    expect(page.total).toBe(4);
    expect(queries[0].sql).toContain('inner join "user" on "user"."id" = "note"."author_id"');
    expect(queries[0].sql).toContain(
      'where ("note"."title" ilike $1 and "note"."subject_id" in ($2, $3) and "note"."semester" = $4 and "note"."publication_state" = $5)'
    );
    expect(queries[0].sql).toContain('order by "note"."updated_at" desc limit $6');
    expect(queries[0].params).toEqual(['%hw%', 's1', 's2', 3, 'published', 20]);
  });

  it('counts without joins while the row query joins three tables', async () => {
    const { db, queries } = createRecordingDb([[joinedRow()], [countRow(4)]]);
    await listNotes(db, page1, { subjectId: 's1' });
    expect(queries[0].sql.match(/inner join/g)).toHaveLength(3);
    expect(queries[1].sql).toContain('select count(*) from "note" where');
    expect(queries[1].sql).not.toContain('inner join');
    expect(queries[1].params).toEqual(['s1']);
  });

  it('returns an empty page when nothing matches', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const page = await listNotes(db, page1, { courseId: 'none' });
    expect(page).toEqual({ rows: [], total: 0 });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql.match(/inner join/g)).toHaveLength(3);
    expect(queries[0].params).toEqual(['none', 20]);
    expect(queries[1].sql).toContain('select count(*) from "note" where');
    expect(queries[1].sql).not.toContain('inner join');
    expect(queries[1].params).toEqual(['none']);
  });
});

describe('getNoteById', () => {
  it('returns the note row and discards the duplicate subjectId projection', async () => {
    const { db, queries } = createRecordingDb([[[...noteRow(), 's1']]]);
    const row = await getNoteById(db, 'n1');
    expect(row).toEqual({
      id: 'n1',
      title: 'Week 1 notes',
      content: 'Content',
      subjectId: 's1',
      authorId: 'u1',
      courseId: 'c1',
      semester: 3,
      publicationState: 'published',
      createdAt,
      updatedAt,
    });
    expect(queries[0].sql).toContain('where "note"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['n1', 1]);
  });

  it('returns null when the note does not exist', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getNoteById(db, 'missing')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('where "note"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['missing', 1]);
  });
});

describe('insertNote', () => {
  it('inserts and returns the full note row', async () => {
    const { db, queries } = createRecordingDb([[noteRow()]]);
    const row = await insertNote(db, {
      title: 'Week 1 notes',
      content: 'Content',
      subjectId: 's1',
      authorId: 'u1',
      courseId: 'c1',
      semester: 3,
      publicationState: 'published',
    });
    expect(row).toMatchObject({ id: 'n1' });
    expect(queries[0].sql).toContain('insert into "note"');
    expect(queries[0].params).toEqual(['Week 1 notes', 'Content', 's1', 'u1', 'c1', 3, 'published']);
  });
});

describe('createNoteAtomically', () => {
  it('takes the offering lock before sorted offering and row locks and inserts only when the offering exists', async () => {
    const { db, queries } = createRecordingDb([[], [], [], [oneRow('n1')], [noteRow()]]);

    const row = await createNoteAtomically(db, {
      id: 'n1',
      title: 'Week 1 notes',
      content: 'Content',
      subjectId: 's1',
      authorId: 'u1',
      courseId: 'c1',
      semester: 3,
      publicationState: 'published',
    });

    expect(row).toMatchObject({ id: 'n1' });
    expect(queries).toHaveLength(5);
    expect(queries[0].params).toEqual([ADVISORY_GLOBAL_NAMESPACE, OFFERING_LOCK_KEY]);
    const narrowKeys = [advisoryKey('note', 'c1', 's1', '3'), advisoryKey('note-id', 'n1')].sort((a, b) => a - b);
    expect(queries[1].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, narrowKeys[0]]);
    expect(queries[2].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, narrowKeys[1]]);
    expect(queries[3].sql).toContain('insert into "note"');
    expect(queries[3].sql).toContain('"subject_offering" as offering');
    expect(queries[4].sql).toContain('from "note" where "note"."id" = $1 limit $2');
  });

  it('returns null when the guarded insert matches no offering', async () => {
    const { db, queries } = createRecordingDb([[], [], [], [], [noteRow()]]);

    await expect(
      createNoteAtomically(db, {
        id: 'n1',
        title: 'Week 1 notes',
        content: 'Content',
        subjectId: 's1',
        authorId: 'u1',
        courseId: 'c1',
        semester: 3,
        publicationState: 'published',
      })
    ).resolves.toBeNull();
    expect(queries).toHaveLength(5);
  });
});

describe('updateNote', () => {
  it('updates the given fields and returns the row', async () => {
    const { db, queries } = createRecordingDb([[noteRow({ title: 'New title' })]]);
    const row = await updateNote(db, 'n1', { title: 'New title' });
    expect(row?.title).toBe('New title');
    expect(queries[0].sql).toContain(
      'update "note" set "title" = $1, "updated_at" = $2 where "note"."id" = $3'
    );
    expect(queries[0].params[0]).toBe('New title');
    expect(queries[0].params[2]).toBe('n1');
  });

  it('returns null when the update matches no note', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(updateNote(db, 'missing', { title: 'X' })).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('update "note" set "title" = $1, "updated_at" = $2 where "note"."id" = $3');
    expect(queries[0].params[0]).toBe('X');
    expect(String(queries[0].params[1])).toMatch(isoDate);
    expect(queries[0].params[2]).toBe('missing');
  });
});

describe('updateNoteAtomically', () => {
  it('updates all note fields under the offering lock and sorted narrow locks', async () => {
    const { db, queries } = createRecordingDb([[], [], [], [oneRow('n1')], [noteRow({ title: 'New title' })]]);

    const row = await updateNoteAtomically(db, 'n1', {
      title: 'New title',
      content: 'Content',
      subjectId: 's1',
      courseId: 'c1',
      semester: 3,
      publicationState: 'published',
    });

    expect(row?.title).toBe('New title');
    expect(queries).toHaveLength(5);
    expect(queries[0].params).toEqual([ADVISORY_GLOBAL_NAMESPACE, OFFERING_LOCK_KEY]);
    const narrowKeys = [advisoryKey('note', 'c1', 's1', '3'), advisoryKey('note-id', 'n1')].sort((a, b) => a - b);
    expect(queries[1].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, narrowKeys[0]]);
    expect(queries[2].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, narrowKeys[1]]);
    expect(queries[3].sql).toContain('update "note" as target');
    expect(queries[3].sql).toContain('"subject_offering" as offering');
    expect(queries[3].sql).toContain('"updated_at" = now()');
    expect(queries[4].sql).toContain('from "note" where "note"."id" = $1 limit $2');
  });
});

describe('deleteNoteAtomically', () => {
  it('guards draft deletion under the offering and note locks', async () => {
    const { db, queries } = createRecordingDb([
      [],
      [],
      [oneRow('n1')],
      [noteRow({ publicationState: 'draft' })],
    ]);

    const row = await deleteNoteAtomically(db, 'n1', 's1');

    expect(row).toMatchObject({ id: 'n1' });
    expect(queries).toHaveLength(4);
    expect(queries[0].params).toEqual([ADVISORY_GLOBAL_NAMESPACE, OFFERING_LOCK_KEY]);
    expect(queries[1].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, advisoryKey('note-id', 'n1')]);
    expect(queries[2].sql).toContain('delete from "note" as target');
    expect(queries[2].sql).toContain('"publication_state" = \'draft\'');
  });
});

describe('archiveNoteAtomically', () => {
  it('archives non-draft notes under the same locks', async () => {
    const { db, queries } = createRecordingDb([
      [],
      [],
      [oneRow('n1')],
      [noteRow({ publicationState: 'archived' })],
    ]);

    const row = await archiveNoteAtomically(db, 'n1', 's1');

    expect(row?.publicationState).toBe('archived');
    expect(queries[2].sql).toContain('update "note" as target');
    expect(queries[2].sql).toContain('"publication_state" = \'archived\'');
  });
});

describe('listAssignments', () => {
  const joinedRow = (submissionCount: unknown) => [...assignmentRow(), 'CS101', 'Intro', 'Ada', submissionCount];

  it('includes the correlated submission count and converts it to a number', async () => {
    const { db, queries } = createRecordingDb([[joinedRow('3')], [countRow(2)]]);
    const page = await listAssignments(db, page1, { courseId: 'c1', semester: 3 });
    expect(page.rows[0]).toMatchObject({
      id: 'a1',
      subjectCode: 'CS101',
      subjectName: 'Intro',
      authorName: 'Ada',
      submissionCount: 3,
    });
    expect(page.total).toBe(2);
    expect(queries[0].sql).toContain(
      '(select count(*) from "submission" s where s.assignment_id = "assignment"."id")'
    );
    expect(queries[0].sql).toContain(
      'where ("assignment"."course_id" = $1 and "assignment"."semester" = $2)'
    );
    expect(queries[0].sql).toContain('order by "assignment"."due_date" desc limit $3');
    expect(queries[0].params).toEqual(['c1', 3, 20]);
  });

  it('counts without the joins while the rows query joins subject and author', async () => {
    const { db, queries } = createRecordingDb([[joinedRow(0)], [countRow(1)]]);
    await listAssignments(db, page1, { subjectIds: ['s1', 's2'], publicationState: 'draft' });
    expect(queries[0].sql.match(/inner join/g)).toHaveLength(2);
    expect(queries[1].sql).toContain('select count(*) from "assignment"');
    expect(queries[1].sql).not.toContain('join');
    expect(queries[1].params).toEqual(['s1', 's2', 'draft']);
    expect(queries[0].params).toEqual(['s1', 's2', 'draft', 20]);
  });

  it('returns an empty page when nothing matches', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const page = await listAssignments(db, { ...page1, q: 'zzz' });
    expect(page).toEqual({ rows: [], total: 0 });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('where "assignment"."title" ilike $1');
    expect(queries[0].params).toEqual(['%zzz%', 20]);
    expect(queries[1].sql).toContain('select count(*) from "assignment"');
    expect(queries[1].params).toEqual(['%zzz%']);
  });
});

describe('getAssignmentById', () => {
  it('returns the assignment row', async () => {
    const { db, queries } = createRecordingDb([[assignmentRow()]]);
    await expect(getAssignmentById(db, 'a1')).resolves.toMatchObject({ id: 'a1', title: 'HW 1' });
    expect(queries[0].params).toEqual(['a1', 1]);
  });

  it('returns null when the assignment does not exist', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getAssignmentById(db, 'missing')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('where "assignment"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['missing', 1]);
  });
});

describe('insertAssignment', () => {
  it('inserts and returns the full assignment row', async () => {
    const { db, queries } = createRecordingDb([[assignmentRow()]]);
    const row = await insertAssignment(db, {
      title: 'HW 1',
      description: 'Do it',
      subjectId: 's1',
      authorId: 'u1',
      courseId: 'c1',
      semester: 3,
      issueDate: '2026-01-01',
      dueDate: '2026-01-15',
      maxMarks: '10.00',
      publicationState: 'published',
    });
    expect(row).toMatchObject({ id: 'a1' });
    expect(queries[0].sql).toContain('insert into "assignment"');
    expect(queries[0].params).toEqual([
      'HW 1',
      'Do it',
      's1',
      'u1',
      'c1',
      3,
      '2026-01-01',
      '2026-01-15',
      '10.00',
      'published',
    ]);
  });
});

describe('createAssignmentAtomically', () => {
  it('takes the offering lock before sorted offering and row locks and inserts only when the offering exists', async () => {
    const { db, queries } = createRecordingDb([[], [], [], [oneRow('a1')], [assignmentRow()]]);

    const row = await createAssignmentAtomically(db, {
      id: 'a1',
      title: 'HW 1',
      description: 'Do it',
      subjectId: 's1',
      authorId: 'u1',
      courseId: 'c1',
      semester: 3,
      issueDate: '2026-01-01',
      dueDate: '2026-01-15',
      maxMarks: '10.00',
      publicationState: 'published',
    });

    expect(row).toMatchObject({ id: 'a1' });
    expect(queries).toHaveLength(5);
    expect(queries[0].params).toEqual([ADVISORY_GLOBAL_NAMESPACE, OFFERING_LOCK_KEY]);
    const narrowKeys = [advisoryKey('assignment', 'c1', 's1', '3'), advisoryKey('assignment-id', 'a1')].sort((a, b) => a - b);
    expect(queries[1].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, narrowKeys[0]]);
    expect(queries[2].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, narrowKeys[1]]);
    expect(queries[3].sql).toContain('insert into "assignment"');
    expect(queries[3].sql).toContain('"subject_offering" as offering');
    expect(queries[4].sql).toContain('from "assignment" where "assignment"."id" = $1 limit $2');
  });
});

describe('updateAssignment', () => {
  it('updates the given fields and returns the row', async () => {
    const { db, queries } = createRecordingDb([[assignmentRow({ title: 'HW 1 (revised)' })]]);
    const row = await updateAssignment(db, 'a1', { title: 'HW 1 (revised)' });
    expect(row?.title).toBe('HW 1 (revised)');
    expect(queries[0].sql).toContain(
      'update "assignment" set "title" = $1, "updated_at" = $2 where "assignment"."id" = $3'
    );
    expect(queries[0].params[2]).toBe('a1');
  });

  it('returns null when the update matches no assignment', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(updateAssignment(db, 'missing', { title: 'X' })).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('update "assignment" set "title" = $1, "updated_at" = $2 where "assignment"."id" = $3');
    expect(queries[0].params[0]).toBe('X');
    expect(String(queries[0].params[1])).toMatch(isoDate);
    expect(queries[0].params[2]).toBe('missing');
  });
});

describe('updateAssignmentAtomically', () => {
  it('updates all assignment fields under the offering lock and sorted narrow locks', async () => {
    const { db, queries } = createRecordingDb([
      [],
      [],
      [],
      [oneRow('a1')],
      [assignmentRow({ title: 'HW 1 (revised)' })],
    ]);

    const row = await updateAssignmentAtomically(db, 'a1', {
      title: 'HW 1 (revised)',
      description: 'Do it',
      subjectId: 's1',
      courseId: 'c1',
      semester: 3,
      issueDate: '2026-01-01',
      dueDate: '2026-01-15',
      maxMarks: '10.00',
      publicationState: 'published',
    });

    expect(row?.title).toBe('HW 1 (revised)');
    expect(queries).toHaveLength(5);
    expect(queries[0].params).toEqual([ADVISORY_GLOBAL_NAMESPACE, OFFERING_LOCK_KEY]);
    const narrowKeys = [advisoryKey('assignment', 'c1', 's1', '3'), advisoryKey('assignment-id', 'a1')].sort((a, b) => a - b);
    expect(queries[1].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, narrowKeys[0]]);
    expect(queries[2].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, narrowKeys[1]]);
    expect(queries[3].sql).toContain('update "assignment" as target');
    expect(queries[3].sql).toContain('"subject_offering" as offering');
    expect(queries[3].sql).toContain('"updated_at" = now()');
    expect(queries[4].sql).toContain('from "assignment" where "assignment"."id" = $1 limit $2');
  });
});

describe('countSubmissionsForAssignment', () => {
  it('returns the submission count as a number', async () => {
    const { db, queries } = createRecordingDb([[countRow(4)]]);

    await expect(countSubmissionsForAssignment(db, 'a1')).resolves.toBe(4);
    expect(queries[0].sql).toContain('count(*)::text');
    expect(queries[0].params).toEqual(['a1']);
  });
});

describe('deleteAssignmentAtomically', () => {
  it('guards draft deletion against submissions under the assignment lock', async () => {
    const { db, queries } = createRecordingDb([
      [],
      [],
      [oneRow('a1')],
      [assignmentRow({ publicationState: 'draft' })],
    ]);

    const row = await deleteAssignmentAtomically(db, 'a1', 's1');

    expect(row).toMatchObject({ id: 'a1' });
    expect(queries).toHaveLength(4);
    expect(queries[0].params).toEqual([ADVISORY_GLOBAL_NAMESPACE, OFFERING_LOCK_KEY]);
    expect(queries[1].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, advisoryKey('assignment-id', 'a1')]);
    expect(queries[2].sql).toContain('delete from "assignment" as target');
    expect(queries[2].sql).toContain('"publication_state" = \'draft\'');
    expect(queries[2].sql).toContain('not exists (select 1 from "submission"');
  });
});

describe('archiveAssignmentAtomically', () => {
  it('archives non-draft assignments without submissions', async () => {
    const { db, queries } = createRecordingDb([
      [],
      [],
      [oneRow('a1')],
      [assignmentRow({ publicationState: 'archived' })],
    ]);

    const row = await archiveAssignmentAtomically(db, 'a1', 's1');

    expect(row?.publicationState).toBe('archived');
    expect(queries[2].sql).toContain('update "assignment" as target');
    expect(queries[2].sql).toContain('"publication_state" = \'archived\'');
    expect(queries[2].sql).toContain('not exists (select 1 from "submission"');
  });
});

describe('listSubmissions', () => {
  const joinedRow = () => [...submissionRow(), 'Ada Lovelace', 'REG-001'];

  it('searches the student name and orders by submittedAt then lastName', async () => {
    const { db, queries } = createRecordingDb([[joinedRow()], [countRow(5)]]);
    const page = await listSubmissions(
      db,
      { ...page1, page: 2, q: 'ad' },
      { assignmentId: 'a1', studentIds: ['st1', 'st2'], status: 'submitted' }
    );
    expect(page.rows[0]).toMatchObject({
      id: 'sub1',
      studentName: 'Ada Lovelace',
      registrationNumber: 'REG-001',
      status: 'submitted',
    });
    expect(page.total).toBe(5);
    expect(queries[0].sql).toContain(`"student"."first_name" || ' ' || "student"."last_name"`);
    expect(queries[0].sql).toContain(
      'where ("student"."first_name" ilike $1 and "submission"."assignment_id" = $2 and "submission"."student_id" in ($3, $4) and "submission"."status" = $5)'
    );
    expect(queries[0].sql).toContain(
      'order by "submission"."submitted_at" desc, "student"."last_name" asc limit $6 offset $7'
    );
    expect(queries[0].params).toEqual(['%ad%', 'a1', 'st1', 'st2', 'submitted', 20, 20]);
  });

  it('counts with the same student join as the rows query', async () => {
    const { db, queries } = createRecordingDb([[joinedRow()], [countRow(1)]]);
    await listSubmissions(db, page1, { studentId: 'st1' });
    expect(queries[0].sql).toContain('inner join "student"');
    expect(queries[1].sql).toContain('select count(*) from "submission" inner join "student"');
    expect(queries[1].params).toEqual(['st1']);
  });

  it('returns an empty page when nothing matches', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const page = await listSubmissions(db, page1, { status: 'graded' });
    expect(page).toEqual({ rows: [], total: 0 });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('inner join "student"');
    expect(queries[0].params).toEqual(['graded', 20]);
    expect(queries[1].sql).toContain('select count(*) from "submission" inner join "student"');
    expect(queries[1].params).toEqual(['graded']);
  });
});

describe('getSubmissionById', () => {
  it('returns the submission row', async () => {
    const { db, queries } = createRecordingDb([[submissionRow()]]);
    await expect(getSubmissionById(db, 'sub1')).resolves.toMatchObject({ id: 'sub1', status: 'submitted' });
    expect(queries[0].params).toEqual(['sub1', 1]);
  });

  it('returns null when the submission does not exist', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getSubmissionById(db, 'missing')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('where "submission"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['missing', 1]);
  });
});

describe('getSubmissionForStudent', () => {
  it('scopes the lookup to both assignment and student', async () => {
    const { db, queries } = createRecordingDb([[submissionRow()]]);
    const row = await getSubmissionForStudent(db, 'a1', 'st1');
    expect(row).toMatchObject({ id: 'sub1', assignmentId: 'a1', studentId: 'st1' });
    expect(queries[0].sql).toContain(
      'where ("submission"."assignment_id" = $1 and "submission"."student_id" = $2) limit $3'
    );
    expect(queries[0].params).toEqual(['a1', 'st1', 1]);
  });

  it('returns null when the student has not submitted', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getSubmissionForStudent(db, 'a1', 'st2')).resolves.toBeNull();
    expect(queries[0].params.slice(0, 2)).toEqual(['a1', 'st2']);
  });
});

describe('upsertSubmission', () => {
  it('guards the upsert with sorted assignment and submission locks and a published-assignment check', async () => {
    const submittedAt = new Date('2026-01-14T00:00:00.000Z');
    const { db, queries } = createRecordingDb([
      [],
      [],
      [['a1', 'st1']],
      [submissionRow({ submittedAt })],
    ]);
    const row = await upsertSubmission(db, {
      id: 'sub1',
      assignmentId: 'a1',
      studentId: 'st1',
      content: 'my work',
      submittedAt,
      status: 'submitted',
    });
    expect(row).toMatchObject({ id: 'sub1', status: 'submitted' });
    const narrowKeys = [advisoryKey('assignment-id', 'a1'), advisoryKey('submission', 'a1', 'st1')].sort((a, b) => a - b);
    expect(queries[0].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, narrowKeys[0]]);
    expect(queries[1].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, narrowKeys[1]]);
    const sqlText = queries[2].sql;
    expect(sqlText).toContain('insert into "submission"');
    expect(sqlText).toContain('"assignment" as target');
    expect(sqlText).toContain('"publication_state" = \'published\'');
    expect(sqlText).toContain('on conflict ("assignment_id", "student_id") do update');
    expect(sqlText).toContain('"status" in (');
    expect(sqlText).toContain('returning "assignment_id", "student_id"');
    expect(queries).toHaveLength(4);
    expect(queries[0].sql).toContain('pg_advisory_xact_lock');
  });

  it('appends a business-key xmin-guarded audit statement to the same batch', async () => {
    const audit = auditFromContext(
      { actorUserId: 'u1', requestId: 'req-1', role: 'student' },
      { action: 'submission.created', resourceType: 'submission', resourceId: 'sub1', outcome: 'success' }
    );
    const { db, queries } = createRecordingDb([
      [],
      [],
      [['a1', 'st1']],
      [submissionRow()],
      [],
    ]);

    await expect(upsertSubmission(db, {
      id: 'sub1',
      assignmentId: 'a1',
      studentId: 'st1',
      content: 'my work',
      submittedAt: new Date('2026-01-14T00:00:00.000Z'),
      status: 'submitted',
    }, audit)).resolves.toMatchObject({ id: 'sub1' });

    expect(queries).toHaveLength(5);
    expect(queries[4].sql).toContain('insert into "audit_event"');
    expect(queries[4].sql).toMatch(/exists \(\s*select 1 from "submission"\s+where "submission"\."assignment_id" =/);
    expect(queries[4].sql).toContain('"submission"."student_id" =');
    expect(queries[4].sql).toContain('"submission"."xmin" = pg_current_xact_id()::xid');
    expect(queries[4].params[0]).toBe(prepareAuditEvent(audit).id);
  });

  it('returns null when the assignment is unavailable', async () => {
    const { db, queries } = createRecordingDb([[], [], [], [submissionRow()]]);

    await expect(
      upsertSubmission(db, { assignmentId: 'a1', studentId: 'st1', status: 'not_submitted' })
    ).resolves.toBeNull();
    expect(queries).toHaveLength(4);
  });
});

describe('updateSubmission', () => {
  it('updates under the same submission-scoped keys as an upsert and returns the row', async () => {
    const { db, queries } = createRecordingDb([
      [oneRow('a1', 'st1')],
      [],
      [],
      [submissionRow({ status: 'graded', marks: '9.00', feedback: 'good' })],
      [submissionRow({ status: 'graded', marks: '9.00', feedback: 'good' })],
    ]);
    const row = await updateSubmission(db, 'sub1', { status: 'graded', marks: '9.00', feedback: 'good' });
    expect(row).toMatchObject({ status: 'graded', marks: '9.00' });
    expect(queries).toHaveLength(5);
    expect(queries[0].sql).toContain('from "submission" where "submission"."id" = $1 limit $2');
    const narrowKeys = [advisoryKey('assignment-id', 'a1'), advisoryKey('submission', 'a1', 'st1')].sort((a, b) => a - b);
    expect(queries[1].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, narrowKeys[0]]);
    expect(queries[2].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, narrowKeys[1]]);
    expect(queries[3].sql).toContain('update "submission" set');
    expect(queries[3].sql).toContain('exists (select 1 from "assignment"');
  });

  it('returns null when the update matches no submission', async () => {
    const { db, queries } = createRecordingDb([[], [], [], []]);
    await expect(updateSubmission(db, 'missing', { status: 'late' })).resolves.toBeNull();
    expect(queries).toHaveLength(4);
    expect(queries[1].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, advisoryKey('submission-id', 'missing')]);
  });
});

describe('audited atomic learning writes', () => {
  const audit = auditFromContext(
    { actorUserId: 'u1', requestId: 'req-1', role: 'admin' },
    { action: 'result.created', resourceType: 'result', resourceId: 'r1', outcome: 'success' }
  );
  const values = {
    id: 'r1',
    studentId: 'st1',
    subjectId: 's1',
    academicTerm: '2026S',
    assessmentType: 'exam' as const,
    marksObtained: '85.50',
    maxMarks: '100.00',
    grade: 'A',
    publicationState: 'draft' as const,
  };

  it('appends a deterministic guarded audit statement after the result read-back', async () => {
    const { db, queries } = createRecordingDb([[], [], [oneRow('r1')], [resultRow()], []]);

    await expect(createResultAtomically(db, values, audit)).resolves.toMatchObject({ id: 'r1' });

    expect(queries).toHaveLength(5);
    expect(queries[4].sql).toContain('insert into "audit_event"');
    expect(queries[4].sql).toContain('exists (select 1 from "result" where "result"."id"');
    expect(queries[4].params[0]).toBe(prepareAuditEvent(audit).id);
  });

  it('propagates a failing audit statement from the same batch', async () => {
    const { db, queries } = createRecordingDb([
      [],
      [],
      [oneRow('r1')],
      [resultRow()],
      new Error('audit down'),
    ]);

    await expect(createResultAtomically(db, values, audit)).rejects.toThrow('audit down');
    expect(queries).toHaveLength(5);
  });

  it('guards the audit statement when the business write misses', async () => {
    const { db, queries } = createRecordingDb([[], [], [], [resultRow()], []]);

    await expect(createResultAtomically(db, values, audit)).resolves.toBeNull();
    expect(queries[4].sql).toContain('exists (select 1 from "result" where "result"."id"');
  });

  it('guards audit statements for result updates and archives on the post-write state', async () => {
    const { db: updateDb, queries: updateQueries } = createRecordingDb([
      [],
      [],
      [oneRow('r1')],
      [resultRow({ publicationState: 'published' })],
      [],
    ]);
    await updateResultAtomically(
      updateDb,
      'r1',
      { publicationState: 'published' },
      { ...audit, action: 'result.updated' }
    );
    expect(updateQueries[4].sql).toContain('"result"."publication_state" =');

    const { db: archiveDb, queries: archiveQueries } = createRecordingDb([
      [],
      [],
      [oneRow('r1')],
      [resultRow({ publicationState: 'archived' })],
      [],
    ]);
    await archiveResultAtomically(archiveDb, 'r1', { ...audit, action: 'result.archived' });
    expect(archiveQueries[4].sql).toContain('archived_result."publication_state" = \'archived\'');
  });

  it('guards the audit statement for result deletes on the row being gone', async () => {
    const { db, queries } = createRecordingDb([[], [], [oneRow('r1')], []]);

    await expect(deleteResultAtomically(db, 'r1', { ...audit, action: 'result.deleted' })).resolves.toBe(true);
    expect(queries).toHaveLength(4);
    expect(queries[3].sql).toContain('not exists (select 1 from "result" where "result"."id"');
  });
});
