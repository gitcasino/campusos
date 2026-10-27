// Repository layer: courses (programs), subjects, subject offerings,
// faculty-subject assignments.

import { and, asc, eq, ilike, or, sql } from 'drizzle-orm';
import { course, subject, subjectOffering, facultySubject, faculty, user } from '@campusos/db';
import type { Database } from '../db/client';
import { type ListQuery, offsetFor } from '../lib/pagination';

// Courses (programs) ---------------------------------------------------------

export async function listCourses(db: Database, query: ListQuery, opts: { isActive?: boolean } = {}) {
  const conditions = [];
  if (opts.isActive !== undefined) conditions.push(eq(course.isActive, opts.isActive));
  if (query.q) {
    const term = `%${query.q}%`;
    conditions.push(or(ilike(course.name, term), ilike(course.code, term))!);
  }
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db.select().from(course).where(where).orderBy(asc(course.code))
    .limit(query.pageSize).offset(offsetFor(query));
  const [{ count }] = await db.select({ count: sql<string>`count(*)` }).from(course).where(where);
  return { rows, total: Number(count) };
}

export async function getCourseById(db: Database, id: string) {
  const rows = await db.select().from(course).where(eq(course.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function insertCourse(db: Database, values: typeof course.$inferInsert) {
  const [row] = await db.insert(course).values(values).returning();
  return row;
}

export async function updateCourse(db: Database, id: string, patch: Partial<typeof course.$inferInsert>) {
  const [row] = await db.update(course).set(patch).where(eq(course.id, id)).returning();
  return row ?? null;
}

// Subjects -------------------------------------------------------------------

export async function listSubjects(db: Database, query: ListQuery, opts: { isActive?: boolean } = {}) {
  const conditions = [];
  if (opts.isActive !== undefined) conditions.push(eq(subject.isActive, opts.isActive));
  if (query.q) {
    const term = `%${query.q}%`;
    conditions.push(or(ilike(subject.name, term), ilike(subject.code, term))!);
  }
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db.select().from(subject).where(where).orderBy(asc(subject.code))
    .limit(query.pageSize).offset(offsetFor(query));
  const [{ count }] = await db.select({ count: sql<string>`count(*)` }).from(subject).where(where);
  return { rows, total: Number(count) };
}

export async function getSubjectById(db: Database, id: string) {
  const rows = await db.select().from(subject).where(eq(subject.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function insertSubject(db: Database, values: typeof subject.$inferInsert) {
  const [row] = await db.insert(subject).values(values).returning();
  return row;
}

export async function updateSubject(db: Database, id: string, patch: Partial<typeof subject.$inferInsert>) {
  const [row] = await db.update(subject).set(patch).where(eq(subject.id, id)).returning();
  return row ?? null;
}

// Subject offerings (program × subject × semester) ---------------------------

export interface OfferingRow {
  id: string;
  courseId: string;
  courseCode: string;
  courseName: string;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  semester: number;
  isRequired: boolean;
  credits: number | null;
}

export async function listOfferings(db: Database, query: ListQuery, filter: { courseId?: string; subjectId?: string; semester?: number } = {}) {
  const conditions = [];
  if (filter.courseId) conditions.push(eq(subjectOffering.courseId, filter.courseId));
  if (filter.subjectId) conditions.push(eq(subjectOffering.subjectId, filter.subjectId));
  if (filter.semester !== undefined) conditions.push(eq(subjectOffering.semester, filter.semester));
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db
    .select({
      id: subjectOffering.id,
      courseId: subjectOffering.courseId,
      courseCode: course.code,
      courseName: course.name,
      subjectId: subjectOffering.subjectId,
      subjectCode: subject.code,
      subjectName: subject.name,
      semester: subjectOffering.semester,
      isRequired: subjectOffering.isRequired,
      credits: subjectOffering.credits,
    })
    .from(subjectOffering)
    .innerJoin(course, eq(course.id, subjectOffering.courseId))
    .innerJoin(subject, eq(subject.id, subjectOffering.subjectId))
    .where(where)
    .orderBy(asc(course.code), asc(subjectOffering.semester), asc(subject.code))
    .limit(query.pageSize).offset(offsetFor(query));

  const [{ count }] = await db
    .select({ count: sql<string>`count(*)` })
    .from(subjectOffering)
    .where(where);
  return { rows, total: Number(count) };
}

export async function getOfferingById(db: Database, id: string) {
  const rows = await db
    .select({ row: subjectOffering })
    .from(subjectOffering)
    .where(eq(subjectOffering.id, id))
    .limit(1);
  return rows[0]?.row ?? null;
}

export async function insertOffering(db: Database, values: typeof subjectOffering.$inferInsert) {
  const [row] = await db.insert(subjectOffering).values(values).returning();
  return row;
}

export async function deleteOffering(db: Database, id: string) {
  await db.delete(subjectOffering).where(eq(subjectOffering.id, id));
}

// Faculty-subject assignments ------------------------------------------------

export interface FacultySubjectRow {
  id: string;
  facultyId: string;
  facultyName: string;
  staffId: string;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  createdAt: Date;
}

export async function listFacultySubjects(
  db: Database,
  query: ListQuery,
  filter: { facultyId?: string; subjectId?: string } = {}
) {
  const conditions = [];
  if (filter.facultyId) conditions.push(eq(facultySubject.facultyId, filter.facultyId));
  if (filter.subjectId) conditions.push(eq(facultySubject.subjectId, filter.subjectId));
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db
    .select({
      id: facultySubject.id,
      facultyId: facultySubject.facultyId,
      facultyName: sql<string>`${faculty.firstName} || ' ' || ${faculty.lastName}`,
      staffId: faculty.staffId,
      subjectId: facultySubject.subjectId,
      subjectCode: subject.code,
      subjectName: subject.name,
      createdAt: facultySubject.createdAt,
    })
    .from(facultySubject)
    .innerJoin(faculty, eq(faculty.id, facultySubject.facultyId))
    .innerJoin(subject, eq(subject.id, facultySubject.subjectId))
    .where(where)
    .orderBy(asc(subject.code))
    .limit(query.pageSize).offset(offsetFor(query));

  const [{ count }] = await db.select({ count: sql<string>`count(*)` }).from(facultySubject).where(where);
  return { rows, total: Number(count) };
}

export async function insertFacultySubject(db: Database, values: typeof facultySubject.$inferInsert) {
  const [row] = await db.insert(facultySubject).values(values).returning();
  return row;
}

export async function deleteFacultySubject(db: Database, id: string) {
  await db.delete(facultySubject).where(eq(facultySubject.id, id));
}

// Subjects assigned to a faculty member (authorization lookups) ---------------

export async function subjectIdsForFaculty(db: Database, facultyId: string): Promise<string[]> {
  const rows = await db
    .select({ subjectId: facultySubject.subjectId })
    .from(facultySubject)
    .where(eq(facultySubject.facultyId, facultyId));
  return rows.map((r) => r.subjectId);
}

/** Assigned subjects with code/name (dashboard + AI scope display). */
export async function subjectsForFaculty(
  db: Database,
  facultyId: string
): Promise<Array<{ subjectId: string; subjectCode: string; subjectName: string }>> {
  const rows = await db
    .select({ subjectId: subject.id, subjectCode: subject.code, subjectName: subject.name })
    .from(facultySubject)
    .innerJoin(subject, eq(subject.id, facultySubject.subjectId))
    .where(eq(facultySubject.facultyId, facultyId))
    .orderBy(asc(subject.code));
  return rows;
}

// Minimal public user projection (used when linking profiles) -----------------

export async function getUserEmailById(db: Database, userId: string) {
  const rows = await db.select({ email: user.email }).from(user).where(eq(user.id, userId)).limit(1);
  return rows[0]?.email ?? null;
}
