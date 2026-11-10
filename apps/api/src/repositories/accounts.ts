// Repository layer: user accounts, credentials, sessions, own-profile rows.
// Data access only — business rules live in services (spec.md §15/§22).

import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { account, course, faculty, session, student, user } from '@campusos/db';
import type { Database } from '../db/client';

// Disabled state -------------------------------------------------------------

export async function isUserDisabled(db: Database, userId: string): Promise<boolean> {
  const rows = await db
    .select({ disabledAt: user.disabledAt })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return Boolean(rows[0]?.disabledAt);
}

export async function setUserDisabled(db: Database, userId: string, disabled: boolean) {
  const [row] = await db
    .update(user)
    .set({ disabledAt: disabled ? new Date() : null })
    .where(eq(user.id, userId))
    .returning({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      disabledAt: user.disabledAt,
    });
  return row ?? null;
}

// Sessions -------------------------------------------------------------------

export interface SessionRow {
  id: string;
  token: string;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
}

const sessionColumns = {
  id: session.id,
  token: session.token,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  expiresAt: session.expiresAt,
  ipAddress: session.ipAddress,
  userAgent: session.userAgent,
};

export interface AdminSessionRow extends SessionRow {
  userId: string;
}

const adminSessionColumns = {
  id: session.id,
  token: session.token,
  userId: session.userId,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  expiresAt: session.expiresAt,
  ipAddress: session.ipAddress,
  userAgent: session.userAgent,
};

export async function listSessionsForUser(db: Database, userId: string): Promise<SessionRow[]> {
  return db
    .select(sessionColumns)
    .from(session)
    .where(and(eq(session.userId, userId), sql`${session.expiresAt} > now()`))
    .orderBy(desc(session.updatedAt));
}

export interface SessionPageQuery {
  limit: number;
  offset: number;
}

/** Bounded, user-scoped active-session page for administrative listing. */
export async function listSessionsForUserPage(
  db: Database,
  userId: string,
  query: SessionPageQuery
): Promise<{ rows: AdminSessionRow[]; total: number }> {
  const activeForUser = and(eq(session.userId, userId), gt(session.expiresAt, new Date()));

  const rows = await db
    .select(adminSessionColumns)
    .from(session)
    .where(activeForUser)
    .orderBy(desc(session.updatedAt))
    .limit(query.limit)
    .offset(query.offset);

  const [{ count }] = await db
    .select({ count: sql<string>`count(*)` })
    .from(session)
    .where(activeForUser);

  return { rows, total: Number(count) };
}

export async function findSessionForUser(db: Database, sessionId: string, userId: string): Promise<SessionRow | null> {
  const rows = await db
    .select(sessionColumns)
    .from(session)
    .where(and(eq(session.id, sessionId), eq(session.userId, userId)))
    .limit(1);
  return rows[0] ?? null;
}

export async function deleteSessionById(db: Database, sessionId: string): Promise<void> {
  await db.delete(session).where(eq(session.id, sessionId));
}

/**
 * Atomically deletes a session only when it belongs to the target user.
 * Returns the deleted row, or null when it was absent or owned by someone else.
 */
export async function deleteSessionForUser(
  db: Database,
  sessionId: string,
  userId: string
): Promise<AdminSessionRow | null> {
  const rows = await db
    .delete(session)
    .where(and(eq(session.id, sessionId), eq(session.userId, userId)))
    .returning(adminSessionColumns);
  return rows[0] ?? null;
}

export async function deleteSessionsForUser(db: Database, userId: string): Promise<void> {
  await db.delete(session).where(eq(session.userId, userId));
}

// Credentials ----------------------------------------------------------------

/** Sets the credential-provider password for a user (creates the row if absent). */
export async function upsertCredentialPassword(db: Database, userId: string, hashedPassword: string): Promise<void> {
  const updated = await db
    .update(account)
    .set({ password: hashedPassword, updatedAt: new Date() })
    .where(and(eq(account.userId, userId), eq(account.providerId, 'credential')))
    .returning({ id: account.id });
  if (updated.length === 0) {
    await db.insert(account).values({
      accountId: userId,
      providerId: 'credential',
      userId,
      password: hashedPassword,
    });
  }
}

// Account creation / removal --------------------------------------------------

export interface CreateUserInput {
  name: string;
  email: string;
  role: 'admin' | 'faculty' | 'student';
  hashedPassword: string;
  emailVerified?: boolean;
}

export async function insertUserWithCredential(db: Database, input: CreateUserInput) {
  const [created] = await db
    .insert(user)
    .values({
      name: input.name,
      email: input.email,
      role: input.role,
      emailVerified: input.emailVerified ?? true,
    })
    .returning();
  await db.insert(account).values({
    accountId: created.id,
    providerId: 'credential',
    userId: created.id,
    password: input.hashedPassword,
  });
  return created;
}

/** Removes a user; session/account/student/faculty rows cascade. */
export async function deleteUserById(db: Database, userId: string): Promise<void> {
  await db.delete(user).where(eq(user.id, userId));
}

// Own profile ----------------------------------------------------------------

export interface ProfileRow {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'faculty' | 'student';
  bio: string | null;
  phone: string | null;
  image: string | null;
  createdAt: Date;
  student: {
    id: string;
    registrationNumber: string;
    firstName: string;
    lastName: string;
    dateOfBirth: Date | null;
    email: string;
    phone: string | null;
    programId: string | null;
    programName: string | null;
    currentSemester: number | null;
    admissionYear: number | null;
    enrollmentStatus: string;
  } | null;
  faculty: {
    id: string;
    staffId: string;
    firstName: string;
    lastName: string;
    email: string;
    phone: string | null;
    department: string | null;
    employmentStatus: string;
  } | null;
}

export async function getProfileByUserId(db: Database, userId: string): Promise<ProfileRow | null> {
  const rows = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      bio: user.bio,
      phone: user.phone,
      image: user.image,
      createdAt: user.createdAt,
      student: {
        id: student.id,
        registrationNumber: student.registrationNumber,
        firstName: student.firstName,
        lastName: student.lastName,
        dateOfBirth: student.dateOfBirth,
        email: student.email,
        phone: student.phone,
        programId: student.programId,
        currentSemester: student.currentSemester,
        admissionYear: student.admissionYear,
        enrollmentStatus: student.enrollmentStatus,
      },
      faculty: {
        id: faculty.id,
        staffId: faculty.staffId,
        firstName: faculty.firstName,
        lastName: faculty.lastName,
        email: faculty.email,
        phone: faculty.phone,
        department: faculty.department,
        employmentStatus: faculty.employmentStatus,
      },
    })
    .from(user)
    .leftJoin(student, eq(student.userId, user.id))
    .leftJoin(faculty, eq(faculty.userId, user.id))
    .where(eq(user.id, userId))
    .limit(1);
  const row = rows[0];
  if (!row) return null;

  let programName: string | null = null;
  if (row.student?.programId) {
    const rows2 = await db.select({ name: course.name }).from(course).where(eq(course.id, row.student.programId)).limit(1);
    programName = rows2[0]?.name ?? null;
  }

  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    bio: row.bio,
    phone: row.phone,
    image: row.image,
    createdAt: row.createdAt,
    student: row.student?.id
      ? { ...row.student, enrollmentStatus: String(row.student.enrollmentStatus), programName }
      : null,
    faculty: row.faculty?.id ? { ...row.faculty, employmentStatus: String(row.faculty.employmentStatus) } : null,
  };
}

export async function updateUserProfileFields(
  db: Database,
  userId: string,
  patch: { name?: string; bio?: string; phone?: string | null }
) {
  const [row] = await db
    .update(user)
    .set({ name: patch.name, bio: patch.bio, phone: patch.phone })
    .where(eq(user.id, userId))
    .returning({ id: user.id, name: user.name, bio: user.bio, phone: user.phone });
  return row ?? null;
}

export async function updateStudentProfileFields(
  db: Database,
  studentId: string,
  patch: { firstName?: string; lastName?: string; phone?: string | null; dateOfBirth?: Date | null }
) {
  const [row] = await db
    .update(student)
    .set(patch)
    .where(eq(student.id, studentId))
    .returning();
  return row ?? null;
}

export async function updateFacultyProfileFields(
  db: Database,
  facultyId: string,
  patch: { firstName?: string; lastName?: string; phone?: string | null }
) {
  const [row] = await db
    .update(faculty)
    .set(patch)
    .where(eq(faculty.id, facultyId))
    .returning();
  return row ?? null;
}
