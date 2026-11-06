// Repository tests for learning: results, notes, assignments, submissions.
// The recording Neon HTTP client keeps real Drizzle in the loop so SQL,
// params, joins (including the deliberate row/count join differences),
// correlated subselects, and row mapping are asserted as production emits
// them (see recordingClient.ts).

import { describe, expect, it } from 'vitest';
import { assignment, note, result, submission } from '@campusos/db';
import type { ListQuery } from '../lib/pagination';
import {
  deleteAssignment,
  deleteNote,
  deleteResult,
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
  updateNote,
  updateResult,
  updateSubmission,
  upsertSubmission,
} from './learning';
import { countRow, createRecordingDb, tableRow } from './recordingClient';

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

  it('counts with only the course join while rows join three tables', async () => {
    const { db, queries } = createRecordingDb([[joinedRow()], [countRow(4)]]);
    await listNotes(db, page1, { subjectId: 's1' });
    expect(queries[0].sql.match(/inner join/g)).toHaveLength(3);
    expect(queries[1].sql).toContain('select count(*) from "note" inner join "course" on "course"."id" = "note"."course_id"');
    expect(queries[1].sql.match(/inner join/g)).toHaveLength(1);
    expect(queries[1].params).toEqual(['s1']);
  });

  it('returns an empty page when nothing matches', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const page = await listNotes(db, page1, { courseId: 'none' });
    expect(page).toEqual({ rows: [], total: 0 });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql.match(/inner join/g)).toHaveLength(3);
    expect(queries[0].params).toEqual(['none', 20]);
    expect(queries[1].sql).toContain('select count(*) from "note" inner join "course" on "course"."id" = "note"."course_id"');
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

describe('deleteNote', () => {
  it('emits only the delete statement', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await deleteNote(db, 'n1');
    expect(queries[0].sql).toContain('delete from "note" where "note"."id" = $1');
    expect(queries[0].params).toEqual(['n1']);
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

describe('deleteAssignment', () => {
  it('emits only the delete statement', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await deleteAssignment(db, 'a1');
    expect(queries[0].sql).toContain('delete from "assignment" where "assignment"."id" = $1');
    expect(queries[0].params).toEqual(['a1']);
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
  it('inserts with a conflict target and updates only the mutable columns', async () => {
    const submittedAt = new Date('2026-01-14T00:00:00.000Z');
    const { db, queries } = createRecordingDb([[submissionRow({ submittedAt })]]);
    const row = await upsertSubmission(db, {
      assignmentId: 'a1',
      studentId: 'st1',
      content: 'my work',
      submittedAt,
      status: 'submitted',
    });
    expect(row).toMatchObject({ id: 'sub1', status: 'submitted' });
    const sqlText = queries[0].sql;
    expect(sqlText).toContain('insert into "submission"');
    expect(sqlText).toContain('on conflict ("assignment_id","student_id") do update set');
    expect(sqlText).toContain('"content" = $6, "submitted_at" = $7, "status" = $8, "updated_at" = $9');
    expect(sqlText).toContain('returning "id", "assignment_id", "student_id"');
    expect(queries[0].params.slice(0, 5)).toEqual([
      'a1',
      'st1',
      'my work',
      submittedAt.toISOString(),
      'submitted',
    ]);
    expect(queries[0].params[5]).toBe('my work');
    expect(queries[0].params[6]).toBe(submittedAt.toISOString());
    expect(queries[0].params[7]).toBe('submitted');
    expect(String(queries[0].params[8])).toMatch(isoDate);
    expect(queries[0].params).toHaveLength(9);
  });

  it('omits undefined mutable columns from the conflict set', async () => {
    const { db, queries } = createRecordingDb([[submissionRow({ content: null, submittedAt: null })]]);
    await upsertSubmission(db, { assignmentId: 'a1', studentId: 'st1', status: 'not_submitted' });
    const sqlText = queries[0].sql;
    expect(sqlText).toContain('do update set "status" = $4, "updated_at" = $5');
    expect(queries[0].params).toEqual(['a1', 'st1', 'not_submitted', 'not_submitted', expect.any(String)]);
    expect(String(queries[0].params[4])).toMatch(isoDate);
  });

  it('rejects an upsert with no mutable fields without issuing a query', async () => {
    const { db, queries } = createRecordingDb([]);
    await expect(upsertSubmission(db, { assignmentId: 'a1', studentId: 'st1' })).rejects.toThrow(
      'No values to set'
    );
    expect(queries).toHaveLength(0);
  });
});

describe('updateSubmission', () => {
  it('updates the given fields and returns the row', async () => {
    const { db, queries } = createRecordingDb([
      [submissionRow({ status: 'graded', marks: '9.00', feedback: 'good' })],
    ]);
    const row = await updateSubmission(db, 'sub1', { status: 'graded', marks: '9.00', feedback: 'good' });
    expect(row).toMatchObject({ status: 'graded', marks: '9.00' });
    expect(queries[0].sql).toContain(
      'update "submission" set "status" = $1, "marks" = $2, "feedback" = $3, "updated_at" = $4 where "submission"."id" = $5'
    );
    expect(queries[0].params.slice(0, 3)).toEqual(['graded', '9.00', 'good']);
    expect(queries[0].params[4]).toBe('sub1');
  });

  it('returns null when the update matches no submission', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(updateSubmission(db, 'missing', { status: 'late' })).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('update "submission" set "status" = $1, "updated_at" = $2 where "submission"."id" = $3');
    expect(queries[0].params[0]).toBe('late');
    expect(String(queries[0].params[1])).toMatch(isoDate);
    expect(queries[0].params[2]).toBe('missing');
  });
});
