// Repository layer: student and faculty profiles plus user lookups.
// Pure data access — no HTTP or business rules (spec.md section 15).

import { and, asc, eq, ilike, or, sql } from 'drizzle-orm';
import { student, faculty, user, course } from '@campusos/db';
import { runAtomicBatch, type AtomicStatement } from '../db/batch';
import type { Database } from '../db/client';
import { auditInsertStatement, type AuditInput } from '../lib/audit';
import { type ListQuery, offsetFor } from '../lib/pagination';

function rowsFrom(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const rows = (value as { rows?: unknown }).rows;
  return Array.isArray(rows) ? rows : [];
}

export type StudentRow = typeof student.$inferSelect;

export interface StudentFilter {
  programId?: string;
  semester?: number;
  enrollmentStatus?: 'active' | 'suspended' | 'graduated' | 'withdrawn' | 'archived';
  admissionYear?: number;
}

export async function listStudents(
  db: Database,
  query: ListQuery,
  filter: StudentFilter = {}
): Promise<{ rows: Array<{ student: StudentRow; programName: string | null }>; total: number }> {
  const conditions = [];
  if (filter.programId) conditions.push(eq(student.programId, filter.programId));
  if (filter.semester !== undefined) conditions.push(eq(student.currentSemester, filter.semester));
  if (filter.enrollmentStatus) conditions.push(eq(student.enrollmentStatus, filter.enrollmentStatus));
  if (filter.admissionYear !== undefined) conditions.push(eq(student.admissionYear, filter.admissionYear));
  if (query.q) {
    const term = `%${query.q}%`;
    conditions.push(
      or(
        ilike(student.firstName, term),
        ilike(student.lastName, term),
        ilike(student.registrationNumber, term),
        ilike(student.email, term)
      )!
    );
  }
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db
    .select({
      student,
      programName: course.name,
    })
    .from(student)
    .leftJoin(course, eq(course.id, student.programId))
    .where(where)
    .orderBy(asc(student.lastName), asc(student.firstName))
    .limit(query.pageSize)
    .offset(offsetFor(query));

  const [{ count }] = await db
    .select({ count: sql<string>`count(*)` })
    .from(student)
    .where(where);

  return { rows, total: Number(count) };
}

export async function getStudentById(db: Database, id: string) {
  const rows = await db
    .select({ student, programName: course.name })
    .from(student)
    .leftJoin(course, eq(course.id, student.programId))
    .where(eq(student.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function getStudentByUserId(db: Database, userId: string) {
  const rows = await db
    .select({ student, programName: course.name })
    .from(student)
    .leftJoin(course, eq(course.id, student.programId))
    .where(eq(student.userId, userId))
    .limit(1);
  return rows[0] ?? null;
}

export async function updateStudent(
  db: Database,
  id: string,
  patch: Partial<typeof student.$inferInsert>,
  audit?: AuditInput
): Promise<StudentRow | null> {
  const update = db.update(student).set(patch).where(eq(student.id, id)).returning();
  if (!audit) {
    const [row] = await update;
    return row ?? null;
  }
  const statements: AtomicStatement[] = [
    update,
    auditInsertStatement(db, audit, sql`exists (select 1 from ${student} where ${student.id} = ${id} and ${student}."xmin" = pg_current_xact_id()::xid)`),
  ];
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement]);
  return (rowsFrom(results[0])[0] as StudentRow | undefined) ?? null;
}

// Faculty -------------------------------------------------------------------

export type FacultyRow = typeof faculty.$inferSelect;

export async function listFaculty(
  db: Database,
  query: ListQuery,
  opts: { department?: string; employmentStatus?: 'active' | 'on_leave' | 'terminated' | 'retired' } = {}
): Promise<{ rows: FacultyRow[]; total: number }> {
  const conditions = [];
  if (opts.department) conditions.push(eq(faculty.department, opts.department));
  if (opts.employmentStatus) conditions.push(eq(faculty.employmentStatus, opts.employmentStatus));
  if (query.q) {
    const term = `%${query.q}%`;
    conditions.push(or(ilike(faculty.firstName, term), ilike(faculty.lastName, term), ilike(faculty.staffId, term), ilike(faculty.email, term))!);
  }
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db.select().from(faculty).where(where)
    .orderBy(asc(faculty.lastName), asc(faculty.firstName))
    .limit(query.pageSize).offset(offsetFor(query));

  const [{ count }] = await db.select({ count: sql<string>`count(*)` }).from(faculty).where(where);
  return { rows, total: Number(count) };
}

export async function getFacultyById(db: Database, id: string): Promise<FacultyRow | null> {
  const rows = await db.select().from(faculty).where(eq(faculty.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function updateFaculty(
  db: Database,
  id: string,
  patch: Partial<typeof faculty.$inferInsert>,
  audit?: AuditInput
): Promise<FacultyRow | null> {
  const update = db.update(faculty).set(patch).where(eq(faculty.id, id)).returning();
  if (!audit) {
    const [row] = await update;
    return row ?? null;
  }
  const statements: AtomicStatement[] = [
    update,
    auditInsertStatement(db, audit, sql`exists (select 1 from ${faculty} where ${faculty.id} = ${id} and ${faculty}."xmin" = pg_current_xact_id()::xid)`),
  ];
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement]);
  return (rowsFrom(results[0])[0] as FacultyRow | undefined) ?? null;
}

// User lookups for authentication and owned profiles -------------------------

export async function getUserById(db: Database, id: string) {
  const rows = await db.select().from(user).where(eq(user.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function getUserByEmail(db: Database, email: string) {
  const normalizedEmail = email.trim().toLowerCase();
  const rows = await db
    .select()
    .from(user)
    .where(sql`lower(${user.email}) = ${normalizedEmail}`)
    .limit(1);
  return rows[0] ?? null;
}
