// Role/resource scope helpers shared by services (spec.md sections 3/12):
// resolve a user's student/faculty profile link and enforce faculty
// subject authorization server-side.

import { eq, and } from 'drizzle-orm';
import { faculty, student, facultySubject } from '@campusos/db';
import type { Database } from '../db/client';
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
