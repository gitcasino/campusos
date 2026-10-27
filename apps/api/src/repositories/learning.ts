// Repository layer: results, notes, assignments, submissions.

import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { result, note, assignment, submission, subject, student, course, user } from '@campusos/db';
import type { Database } from '../db/client';
import { type ListQuery, offsetFor } from '../lib/pagination';

// Results --------------------------------------------------------------------

export type ResultRow = typeof result.$inferSelect;

export async function listResults(
  db: Database,
  query: ListQuery,
  filter: {
    studentId?: string;
    subjectIds?: string[];
    subjectId?: string;
    studentIds?: string[];
    academicTerm?: string;
    publicationState?: 'draft' | 'published' | 'archived';
  } = {}
): Promise<{ rows: Array<ResultRow & { subjectCode: string; subjectName: string; studentName: string; registrationNumber: string }>; total: number }> {
  const conditions = [];
  if (filter.studentId) conditions.push(eq(result.studentId, filter.studentId));
  if (filter.studentIds) conditions.push(inArray(result.studentId, filter.studentIds));
  if (filter.subjectId) conditions.push(eq(result.subjectId, filter.subjectId));
  if (filter.subjectIds) conditions.push(inArray(result.subjectId, filter.subjectIds));
  if (filter.academicTerm) conditions.push(eq(result.academicTerm, filter.academicTerm));
  if (filter.publicationState) conditions.push(eq(result.publicationState, filter.publicationState));
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db
    .select({
      row: result,
      subjectCode: subject.code,
      subjectName: subject.name,
      studentName: sql<string>`${student.firstName} || ' ' || ${student.lastName}`,
      registrationNumber: student.registrationNumber,
    })
    .from(result)
    .innerJoin(subject, eq(subject.id, result.subjectId))
    .innerJoin(student, eq(student.id, result.studentId))
    .where(where)
    .orderBy(desc(result.createdAt))
    .limit(query.pageSize).offset(offsetFor(query));

  const [{ count }] = await db.select({ count: sql<string>`count(*)` }).from(result).where(where);
  return { rows: flatten(rows), total: Number(count) };
}

type JoinedResultRow = { row: ResultRow; subjectCode: string; subjectName: string; studentName: string; registrationNumber: string };
function flatten(rows: JoinedResultRow[]): Array<ResultRow & { subjectCode: string; subjectName: string; studentName: string; registrationNumber: string }> {
  return rows.map((r) => ({ ...r.row, subjectCode: r.subjectCode, subjectName: r.subjectName, studentName: r.studentName, registrationNumber: r.registrationNumber }));
}

export async function getResultById(db: Database, id: string) {
  const rows = await db.select().from(result).where(eq(result.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function insertResult(db: Database, values: typeof result.$inferInsert) {
  const [row] = await db.insert(result).values(values).returning();
  return row;
}

export async function updateResult(db: Database, id: string, patch: Partial<typeof result.$inferInsert>) {
  const [row] = await db.update(result).set(patch).where(eq(result.id, id)).returning();
  return row ?? null;
}

export async function deleteResult(db: Database, id: string) {
  await db.delete(result).where(eq(result.id, id));
}

// Notes ----------------------------------------------------------------------

export type NoteRow = typeof note.$inferSelect;

export async function listNotes(
  db: Database,
  query: ListQuery,
  filter: { subjectIds?: string[]; subjectId?: string; courseId?: string; semester?: number; publicationState?: 'draft' | 'published' | 'archived' } = {}
): Promise<{ rows: Array<NoteRow & { subjectCode: string; subjectName: string; courseCode: string; authorName: string }>; total: number }> {
  const conditions = [];
  if (query.q) conditions.push(sql`${note.title} ilike ${'%' + query.q + '%'}`);
  if (filter.subjectIds) conditions.push(inArray(note.subjectId, filter.subjectIds));
  if (filter.subjectId) conditions.push(eq(note.subjectId, filter.subjectId));
  if (filter.courseId) conditions.push(eq(note.courseId, filter.courseId));
  if (filter.semester !== undefined) conditions.push(eq(note.semester, filter.semester));
  if (filter.publicationState) conditions.push(eq(note.publicationState, filter.publicationState));
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db
    .select({
      row: note,
      subjectCode: subject.code,
      subjectName: subject.name,
      courseCode: course.code,
      authorName: user.name,
    })
    .from(note)
    .innerJoin(subject, eq(subject.id, note.subjectId))
    .innerJoin(course, eq(course.id, note.courseId))
    .innerJoin(user, eq(user.id, note.authorId))
    .where(where)
    .orderBy(desc(note.updatedAt))
    .limit(query.pageSize).offset(offsetFor(query));

  const [{ count }] = await db
    .select({ count: sql<string>`count(*)` })
    .from(note)
    .innerJoin(course, eq(course.id, note.courseId))
    .where(where);
  return {
    rows: rows.map((r) => ({ ...r.row, subjectCode: r.subjectCode, subjectName: r.subjectName, courseCode: r.courseCode, authorName: r.authorName })),
    total: Number(count),
  };
}

export async function getNoteById(db: Database, id: string) {
  const rows = await db
    .select({ row: note, subjectId: note.subjectId })
    .from(note)
    .where(eq(note.id, id))
    .limit(1);
  return rows[0]?.row ?? null;
}

export async function insertNote(db: Database, values: typeof note.$inferInsert) {
  const [row] = await db.insert(note).values(values).returning();
  return row;
}

export async function updateNote(db: Database, id: string, patch: Partial<typeof note.$inferInsert>) {
  const [row] = await db.update(note).set(patch).where(eq(note.id, id)).returning();
  return row ?? null;
}

export async function deleteNote(db: Database, id: string) {
  await db.delete(note).where(eq(note.id, id));
}

// Assignments ----------------------------------------------------------------

export type AssignmentRow = typeof assignment.$inferSelect;

export async function listAssignments(
  db: Database,
  query: ListQuery,
  filter: { subjectIds?: string[]; subjectId?: string; courseId?: string; semester?: number; publicationState?: 'draft' | 'published' | 'archived' } = {}
): Promise<{ rows: Array<AssignmentRow & { subjectCode: string; subjectName: string; authorName: string; submissionCount: number }>; total: number }> {
  const conditions = [];
  if (query.q) conditions.push(sql`${assignment.title} ilike ${'%' + query.q + '%'}`);
  if (filter.subjectIds) conditions.push(inArray(assignment.subjectId, filter.subjectIds));
  if (filter.subjectId) conditions.push(eq(assignment.subjectId, filter.subjectId));
  if (filter.courseId) conditions.push(eq(assignment.courseId, filter.courseId));
  if (filter.semester !== undefined) conditions.push(eq(assignment.semester, filter.semester));
  if (filter.publicationState) conditions.push(eq(assignment.publicationState, filter.publicationState));
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db
    .select({
      row: assignment,
      subjectCode: subject.code,
      subjectName: subject.name,
      authorName: user.name,
      submissionCount: sql<number>`(select count(*) from "submission" s where s.assignment_id = ${assignment.id})`,
    })
    .from(assignment)
    .innerJoin(subject, eq(subject.id, assignment.subjectId))
    .innerJoin(user, eq(user.id, assignment.authorId))
    .where(where)
    .orderBy(desc(assignment.dueDate))
    .limit(query.pageSize).offset(offsetFor(query));

  const [{ count }] = await db.select({ count: sql<string>`count(*)` }).from(assignment).where(where);
  return {
    rows: rows.map((r) => ({ ...r.row, subjectCode: r.subjectCode, subjectName: r.subjectName, authorName: r.authorName, submissionCount: Number(r.submissionCount) })),
    total: Number(count),
  };
}

export async function getAssignmentById(db: Database, id: string) {
  const rows = await db.select().from(assignment).where(eq(assignment.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function insertAssignment(db: Database, values: typeof assignment.$inferInsert) {
  const [row] = await db.insert(assignment).values(values).returning();
  return row;
}

export async function updateAssignment(db: Database, id: string, patch: Partial<typeof assignment.$inferInsert>) {
  const [row] = await db.update(assignment).set(patch).where(eq(assignment.id, id)).returning();
  return row ?? null;
}

export async function deleteAssignment(db: Database, id: string) {
  await db.delete(assignment).where(eq(assignment.id, id));
}

// Submissions ----------------------------------------------------------------

export type SubmissionRow = typeof submission.$inferSelect;

export async function listSubmissions(
  db: Database,
  query: ListQuery,
  filter: { assignmentId?: string; studentId?: string; studentIds?: string[]; status?: 'not_submitted' | 'submitted' | 'late' | 'graded' | 'returned' } = {}
): Promise<{ rows: Array<SubmissionRow & { studentName: string; registrationNumber: string }>; total: number }> {
  const conditions = [];
  if (query.q) {
    conditions.push(sql`${student.firstName} ilike ${'%' + query.q + '%'}`);
  }
  if (filter.assignmentId) conditions.push(eq(submission.assignmentId, filter.assignmentId));
  if (filter.studentId) conditions.push(eq(submission.studentId, filter.studentId));
  if (filter.studentIds) conditions.push(inArray(submission.studentId, filter.studentIds));
  if (filter.status) conditions.push(eq(submission.status, filter.status));
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db
    .select({
      row: submission,
      studentName: sql<string>`${student.firstName} || ' ' || ${student.lastName}`,
      registrationNumber: student.registrationNumber,
    })
    .from(submission)
    .innerJoin(student, eq(student.id, submission.studentId))
    .where(where)
    .orderBy(desc(submission.submittedAt), asc(student.lastName))
    .limit(query.pageSize).offset(offsetFor(query));

  const [{ count }] = await db
    .select({ count: sql<string>`count(*)` })
    .from(submission)
    .innerJoin(student, eq(student.id, submission.studentId))
    .where(where);
  return {
    rows: rows.map((r) => ({ ...r.row, studentName: r.studentName, registrationNumber: r.registrationNumber })),
    total: Number(count),
  };
}

export async function getSubmissionById(db: Database, id: string) {
  const rows = await db.select().from(submission).where(eq(submission.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function getSubmissionForStudent(db: Database, assignmentId: string, studentId: string) {
  const rows = await db
    .select()
    .from(submission)
    .where(and(eq(submission.assignmentId, assignmentId), eq(submission.studentId, studentId)))
    .limit(1);
  return rows[0] ?? null;
}

export async function upsertSubmission(db: Database, values: typeof submission.$inferInsert) {
  // Unique constraint on (assignment_id, student_id); on conflict update
  // only mutable submission fields.
  const [row] = await db
    .insert(submission)
    .values(values)
    .onConflictDoUpdate({
      target: [submission.assignmentId, submission.studentId],
      set: {
        content: values.content,
        submittedAt: values.submittedAt,
        status: values.status,
      },
    })
    .returning();
  return row;
}

export async function updateSubmission(db: Database, id: string, patch: Partial<typeof submission.$inferInsert>) {
  const [row] = await db.update(submission).set(patch).where(eq(submission.id, id)).returning();
  return row ?? null;
}
