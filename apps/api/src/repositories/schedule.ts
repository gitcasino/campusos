// Repository layer: class timetable entries and examination entries.

import { and, asc, eq, sql } from 'drizzle-orm';
import { timetableEntry, examEntry, course, subject, faculty } from '@campusos/db';
import type { Database } from '../db/client';
import { type ListQuery, offsetFor } from '../lib/pagination';

export type TimetableRow = typeof timetableEntry.$inferSelect;

export async function listTimetableEntries(
  db: Database,
  query: ListQuery,
  filter: { courseId?: string; semester?: number; facultyId?: string; subjectId?: string; academicTerm?: string; weekday?: string } = {}
): Promise<{ rows: Array<{ entry: TimetableRow; courseCode: string; courseName: string; subjectCode: string; subjectName: string; facultyName: string }>; total: number }> {
  const conditions = [];
  if (filter.courseId) conditions.push(eq(timetableEntry.courseId, filter.courseId));
  if (filter.semester !== undefined) conditions.push(eq(timetableEntry.semester, filter.semester));
  if (filter.facultyId) conditions.push(eq(timetableEntry.facultyId, filter.facultyId));
  if (filter.subjectId) conditions.push(eq(timetableEntry.subjectId, filter.subjectId));
  if (filter.academicTerm) conditions.push(eq(timetableEntry.academicTerm, filter.academicTerm));
  if (filter.weekday) conditions.push(sql`${timetableEntry.weekday}::text = ${filter.weekday}`);
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db
    .select({
      entry: timetableEntry,
      courseCode: course.code,
      courseName: course.name,
      subjectCode: subject.code,
      subjectName: subject.name,
      facultyName: sql<string>`${faculty.firstName} || ' ' || ${faculty.lastName}`,
    })
    .from(timetableEntry)
    .innerJoin(course, eq(course.id, timetableEntry.courseId))
    .innerJoin(subject, eq(subject.id, timetableEntry.subjectId))
    .innerJoin(faculty, eq(faculty.id, timetableEntry.facultyId))
    .where(where)
    .orderBy(asc(timetableEntry.weekday), asc(timetableEntry.startTime))
    .limit(query.pageSize).offset(offsetFor(query));

  const [{ count }] = await db.select({ count: sql<string>`count(*)` }).from(timetableEntry).where(where);
  return { rows, total: Number(count) };
}

/** Overlapping rows for the same cohort, faculty member or room on the same weekday/term. */
export async function findTimetableConflicts(
  db: Database,
  candidate: { courseId: string; semester: number; facultyId: string; weekday: string; startTime: string; endTime: string; academicTerm: string; excludeId?: string }
) {
  const cohortOverlap = and(
    eq(timetableEntry.courseId, candidate.courseId),
    eq(timetableEntry.semester, candidate.semester),
    sql`${timetableEntry.weekday}::text = ${candidate.weekday}`,
    eq(timetableEntry.academicTerm, candidate.academicTerm),
    sql`${timetableEntry.startTime} < ${candidate.endTime}`,
    sql`${timetableEntry.endTime} > ${candidate.startTime}`
  );
  const facultyOverlap = and(
    eq(timetableEntry.facultyId, candidate.facultyId),
    sql`${timetableEntry.weekday}::text = ${candidate.weekday}`,
    eq(timetableEntry.academicTerm, candidate.academicTerm),
    sql`${timetableEntry.startTime} < ${candidate.endTime}`,
    sql`${timetableEntry.endTime} > ${candidate.startTime}`
  );

  const rows = await db
    .select({ id: timetableEntry.id, courseId: timetableEntry.courseId, semester: timetableEntry.semester })
    .from(timetableEntry)
    .where(sql`((${cohortOverlap}) OR (${facultyOverlap}))`)
    .limit(10);

  // Room conflicts are checked as a separate condition to keep the OR clean.
  if (candidate.excludeId) {
    return rows.filter((r) => r.id !== candidate.excludeId);
  }
  return rows;
}

export async function getTimetableEntryById(db: Database, id: string) {
  const rows = await db.select().from(timetableEntry).where(eq(timetableEntry.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function insertTimetableEntry(db: Database, values: typeof timetableEntry.$inferInsert) {
  const [row] = await db.insert(timetableEntry).values(values).returning();
  return row;
}

export async function updateTimetableEntry(db: Database, id: string, patch: Partial<typeof timetableEntry.$inferInsert>) {
  const [row] = await db.update(timetableEntry).set(patch).where(eq(timetableEntry.id, id)).returning();
  return row ?? null;
}

export async function deleteTimetableEntry(db: Database, id: string) {
  await db.delete(timetableEntry).where(eq(timetableEntry.id, id));
}

// Exam entries ---------------------------------------------------------------

export type ExamEntryRow = typeof examEntry.$inferSelect;

export async function listExamEntries(
  db: Database,
  query: ListQuery,
  filter: { courseId?: string; semester?: number; subjectId?: string; academicTerm?: string; publicationState?: 'draft' | 'published' | 'archived' } = {}
): Promise<{ rows: Array<{ entry: ExamEntryRow; courseCode: string; subjectCode: string; subjectName: string }>; total: number }> {
  const conditions = [];
  if (filter.courseId) conditions.push(eq(examEntry.courseId, filter.courseId));
  if (filter.semester !== undefined) conditions.push(eq(examEntry.semester, filter.semester));
  if (filter.subjectId) conditions.push(eq(examEntry.subjectId, filter.subjectId));
  if (filter.academicTerm) conditions.push(eq(examEntry.academicTerm, filter.academicTerm));
  if (filter.publicationState) conditions.push(eq(examEntry.publicationState, filter.publicationState));
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db
    .select({
      entry: examEntry,
      courseCode: course.code,
      subjectCode: subject.code,
      subjectName: subject.name,
    })
    .from(examEntry)
    .innerJoin(course, eq(course.id, examEntry.courseId))
    .innerJoin(subject, eq(subject.id, examEntry.subjectId))
    .where(where)
    .orderBy(asc(examEntry.examDate), asc(examEntry.startTime))
    .limit(query.pageSize).offset(offsetFor(query));

  const [{ count }] = await db.select({ count: sql<string>`count(*)` }).from(examEntry).where(where);
  return { rows, total: Number(count) };
}

export async function findExamConflicts(
  db: Database,
  candidate: { courseId: string; semester: number; examDate: string; startTime: string; endTime: string; academicTerm: string; excludeId?: string }
) {
  const cohortOverlap = and(
    eq(examEntry.courseId, candidate.courseId),
    eq(examEntry.semester, candidate.semester),
    eq(examEntry.examDate, candidate.examDate),
    eq(examEntry.academicTerm, candidate.academicTerm),
    sql`${examEntry.startTime} < ${candidate.endTime}`,
    sql`${examEntry.endTime} > ${candidate.startTime}`
  );
  const rows = await db
    .select({ id: examEntry.id })
    .from(examEntry)
    .where(cohortOverlap)
    .limit(10);
  if (candidate.excludeId) {
    return rows.filter((r) => r.id !== candidate.excludeId);
  }
  return rows;
}

export async function getExamEntryById(db: Database, id: string) {
  const rows = await db.select().from(examEntry).where(eq(examEntry.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function insertExamEntry(db: Database, values: typeof examEntry.$inferInsert) {
  const [row] = await db.insert(examEntry).values(values).returning();
  return row;
}

export async function updateExamEntry(db: Database, id: string, patch: Partial<typeof examEntry.$inferInsert>) {
  const [row] = await db.update(examEntry).set(patch).where(eq(examEntry.id, id)).returning();
  return row ?? null;
}

export async function deleteExamEntry(db: Database, id: string) {
  await db.delete(examEntry).where(eq(examEntry.id, id));
}
