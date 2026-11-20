// Role/resource scope helpers shared by services (spec.md sections 3/12):
// resolve a user's student/faculty profile link and enforce faculty
// subject authorization server-side.

import { eq, and } from 'drizzle-orm';
import { faculty, student, facultySubject } from '@campusos/db';
import type { Database } from '../db/client';
import { subjectIdsForFaculty as subjectIdsForFacultyQuery } from '../repositories/academic';
import { forbidden, notFound } from './errors';

/** Resolve the student profile linked to an authenticated user, or null. */
export async function studentIdForUser(db: Database, userId: string): Promise<string | null> {
  const rows = await db
    .select({ id: student.id })
    .from(student)
    .where(eq(student.userId, userId))
    .limit(1);
  return rows[0]?.id ?? null;
}

/** Resolve a student profile for a user or throw 404. */
export async function requireStudentIdForUser(db: Database, userId: string): Promise<string> {
  const id = await studentIdForUser(db, userId);
  if (!id) throw notFound('Student profile for this account');
  return id;
}

/** Resolve the faculty profile linked to an authenticated user, or null. */
export async function facultyIdForUser(db: Database, userId: string): Promise<string | null> {
  const rows = await db
    .select({ id: faculty.id })
    .from(faculty)
    .where(eq(faculty.userId, userId))
    .limit(1);
  return rows[0]?.id ?? null;
}

/** Resolve a faculty profile for a user or throw 404. */
export async function requireFacultyIdForUser(db: Database, userId: string): Promise<string> {
  const id = await facultyIdForUser(db, userId);
  if (!id) throw notFound('Faculty profile for this account');
  return id;
}

/** Faculty may only touch canvasses for subjects they are assigned to. */
export async function assertFacultyAssigned(
  db: Database,
  facultyId: string,
  subjectId: string
): Promise<void> {
  const rows = await db
    .select({ id: facultySubject.id })
    .from(facultySubject)
    .where(and(eq(facultySubject.facultyId, facultyId), eq(facultySubject.subjectId, subjectId)))
    .limit(1);
  if (!rows[0]) throw forbidden('Not assigned to this subject');
}

/**
 * Subjects a faculty member is assigned to — the faculty's subject scope.
 * The query itself lives in the academic repository; the scope API is
 * exposed here so callers do not reach across domains for it.
 */
export function subjectIdsForFaculty(db: Database, facultyId: string): Promise<string[]> {
  return subjectIdsForFacultyQuery(db, facultyId);
}

/** Program and semester a student's content is scoped to. */
export interface StudentCohort {
  programId: string;
  currentSemester: number;
}

/**
 * Resolves the cohort (program + semester) of the student profile linked to
 * an authenticated user. Returns null when the user has no student profile
 * or the profile is not configured for cohort-scoped content.
 */
export async function studentCohortForUser(
  db: Database,
  userId: string
): Promise<StudentCohort | null> {
  const rows = await db
    .select({ programId: student.programId, currentSemester: student.currentSemester })
    .from(student)
    .where(eq(student.userId, userId))
    .limit(1);
  const row = rows[0];
  if (!row?.programId) return null;
  const semester = row.currentSemester;
  if (semester === null || semester === undefined) return null;
  if (!Number.isInteger(semester) || semester < 1) return null;
  return { programId: row.programId, currentSemester: semester };
}
