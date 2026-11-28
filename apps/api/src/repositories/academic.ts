// Repository layer: courses (programs), subjects, subject offerings,
// faculty-subject assignments.

import { and, asc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import {
  course,
  subject,
  subjectOffering,
  facultySubject,
  faculty,
  user,
  note,
  assignment,
  submission,
  timetableEntry,
  examEntry,
  result,
} from '@campusos/db';
import type { Database } from '../db/client';
import { runAtomicBatch, type AtomicStatement } from '../db/batch';
import { auditInsertStatement, type AuditInput } from '../lib/audit';
import { facultySubjectLockStatement, offeringLockStatement } from '../db/offeringLock';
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

export async function insertCourse(db: Database, values: typeof course.$inferInsert, audit?: AuditInput) {
  if (!audit) {
    const [row] = await db.insert(course).values(values).returning();
    return row;
  }
  const results = await runAtomicBatch(db, [
    db.insert(course).values(values).returning(),
    auditInsertStatement(db, audit, sql`exists (select 1 from ${course} where ${course.id} = ${cast(values.id, 'uuid')} and ${course}."xmin" = pg_current_xact_id()::xid)`),
  ] as [AtomicStatement, AtomicStatement]);
  return rowsFrom(results[0])[0] as typeof course.$inferSelect;
}

export async function updateCourse(db: Database, id: string, patch: Partial<typeof course.$inferInsert>, audit?: AuditInput) {
  if (!audit) {
    const [row] = await db.update(course).set(patch).where(eq(course.id, id)).returning();
    return row ?? null;
  }
  const results = await runAtomicBatch(db, [
    db.update(course).set(patch).where(eq(course.id, id)).returning(),
    auditInsertStatement(db, audit, sql`exists (select 1 from ${course} where ${course.id} = ${cast(id, 'uuid')} and ${course}."xmin" = pg_current_xact_id()::xid)`),
  ] as [AtomicStatement, AtomicStatement]);
  return (rowsFrom(results[0])[0] as typeof course.$inferSelect | undefined) ?? null;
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

export async function insertSubject(db: Database, values: typeof subject.$inferInsert, audit?: AuditInput) {
  if (!audit) {
    const [row] = await db.insert(subject).values(values).returning();
    return row;
  }
  const results = await runAtomicBatch(db, [
    db.insert(subject).values(values).returning(),
    auditInsertStatement(db, audit, sql`exists (select 1 from ${subject} where ${subject.id} = ${cast(values.id, 'uuid')} and ${subject}."xmin" = pg_current_xact_id()::xid)`),
  ] as [AtomicStatement, AtomicStatement]);
  return rowsFrom(results[0])[0] as typeof subject.$inferSelect;
}

export async function updateSubject(db: Database, id: string, patch: Partial<typeof subject.$inferInsert>, audit?: AuditInput) {
  if (!audit) {
    const [row] = await db.update(subject).set(patch).where(eq(subject.id, id)).returning();
    return row ?? null;
  }
  const results = await runAtomicBatch(db, [
    db.update(subject).set(patch).where(eq(subject.id, id)).returning(),
    auditInsertStatement(db, audit, sql`exists (select 1 from ${subject} where ${subject.id} = ${cast(id, 'uuid')} and ${subject}."xmin" = pg_current_xact_id()::xid)`),
  ] as [AtomicStatement, AtomicStatement]);
  return (rowsFrom(results[0])[0] as typeof subject.$inferSelect | undefined) ?? null;
}

// Subject offerings (program × subject × semester) ---------------------------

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

export async function insertOffering(db: Database, values: typeof subjectOffering.$inferInsert, audit?: AuditInput) {
  if (!audit) {
    const [row] = await db.insert(subjectOffering).values(values).returning();
    return row;
  }
  const results = await runAtomicBatch(db, [
    db.insert(subjectOffering).values(values).returning(),
    auditInsertStatement(db, audit, sql`exists (select 1 from ${subjectOffering} where ${subjectOffering.id} = ${cast(values.id, 'uuid')} and ${subjectOffering}."xmin" = pg_current_xact_id()::xid)`),
  ] as [AtomicStatement, AtomicStatement]);
  return rowsFrom(results[0])[0] as typeof subjectOffering.$inferSelect;
}

export async function deleteOffering(db: Database, id: string) {
  await db.delete(subjectOffering).where(eq(subjectOffering.id, id));
}

function cast(value: unknown, type: string) {
  return sql`${value}::${sql.raw(type)}`;
}

function rowsFrom(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const rows = (value as { rows?: unknown }).rows;
  return Array.isArray(rows) ? rows : [];
}

export interface OfferingDependencyCounts {
  notes: number;
  assignments: number;
  submissions: number;
  timetableEntries: number;
  examEntries: number;
  results: number;
}

function dependencyTupleExists(courseId: SQL, subjectId: SQL, semester: SQL) {
  return sql`
    (
      exists (select 1 from ${note} as dependent_note
        where dependent_note."course_id" = ${courseId}
          and dependent_note."subject_id" = ${subjectId}
          and dependent_note."semester" = ${semester})
      or exists (select 1 from ${assignment} as dependent_assignment
        where dependent_assignment."course_id" = ${courseId}
          and dependent_assignment."subject_id" = ${subjectId}
          and dependent_assignment."semester" = ${semester})
      or exists (select 1 from ${submission} as dependent_submission
        inner join ${assignment} as submission_assignment
          on submission_assignment."id" = dependent_submission."assignment_id"
        where submission_assignment."course_id" = ${courseId}
          and submission_assignment."subject_id" = ${subjectId}
          and submission_assignment."semester" = ${semester})
      or exists (select 1 from ${timetableEntry} as dependent_timetable
        where dependent_timetable."course_id" = ${courseId}
          and dependent_timetable."subject_id" = ${subjectId}
          and dependent_timetable."semester" = ${semester})
      or exists (select 1 from ${examEntry} as dependent_exam
        where dependent_exam."course_id" = ${courseId}
          and dependent_exam."subject_id" = ${subjectId}
          and dependent_exam."semester" = ${semester})
      or exists (select 1 from ${result} as dependent_result
        where dependent_result."subject_id" = ${subjectId})
    )
  `;
}

export async function countOfferingDependencies(
  db: Database,
  offering: { courseId: string; subjectId: string; semester: number }
): Promise<OfferingDependencyCounts> {
  const rows = rowsFrom(await db.execute(sql`
    select
      (select count(*) from ${note} as dependent_note
        where dependent_note."course_id" = ${offering.courseId}
          and dependent_note."subject_id" = ${offering.subjectId}
          and dependent_note."semester" = ${offering.semester})::text as "notes",
      (select count(*) from ${assignment} as dependent_assignment
        where dependent_assignment."course_id" = ${offering.courseId}
          and dependent_assignment."subject_id" = ${offering.subjectId}
          and dependent_assignment."semester" = ${offering.semester})::text as "assignments",
      (select count(*) from ${submission} as dependent_submission
        inner join ${assignment} as submission_assignment
          on submission_assignment."id" = dependent_submission."assignment_id"
        where submission_assignment."course_id" = ${offering.courseId}
          and submission_assignment."subject_id" = ${offering.subjectId}
          and submission_assignment."semester" = ${offering.semester})::text as "submissions",
      (select count(*) from ${timetableEntry} as dependent_timetable
        where dependent_timetable."course_id" = ${offering.courseId}
          and dependent_timetable."subject_id" = ${offering.subjectId}
          and dependent_timetable."semester" = ${offering.semester})::text as "timetableEntries",
      (select count(*) from ${examEntry} as dependent_exam
        where dependent_exam."course_id" = ${offering.courseId}
          and dependent_exam."subject_id" = ${offering.subjectId}
          and dependent_exam."semester" = ${offering.semester})::text as "examEntries",
      (select count(*) from ${result} as dependent_result
        where dependent_result."subject_id" = ${offering.subjectId})::text as "results"
  `));
  const row = rows[0] as Record<string, unknown> | unknown[] | undefined;
  const countAt = (key: keyof OfferingDependencyCounts, index: number) => {
    if (Array.isArray(row)) return Number(row[index] ?? 0);
    return Number(row?.[key as string] ?? 0);
  };
  return {
    notes: countAt('notes', 0),
    assignments: countAt('assignments', 1),
    submissions: countAt('submissions', 2),
    timetableEntries: countAt('timetableEntries', 3),
    examEntries: countAt('examEntries', 4),
    results: countAt('results', 5),
  };
}

function offeringDeleteStatement(db: Database, id: string): AtomicStatement {
  return db.execute(sql`
    with target_offering as (
      select "id", "course_id", "subject_id", "semester"
      from ${subjectOffering}
      where "id" = ${cast(id, 'uuid')}
    )
    delete from ${subjectOffering} as target
    using target_offering
    where target."id" = target_offering."id"
      and not ${dependencyTupleExists(
        sql`target_offering."course_id"`,
        sql`target_offering."subject_id"`,
        sql`target_offering."semester"`
      )}
    returning target."id"
  `);
}

export async function deleteOfferingAtomically(db: Database, id: string, audit?: AuditInput): Promise<boolean> {
  const statements: AtomicStatement[] = [
    offeringLockStatement(db),
    offeringDeleteStatement(db, id),
  ];
  if (audit) {
    statements.push(auditInsertStatement(db, audit, sql`not exists (select 1 from ${subjectOffering} where ${subjectOffering.id} = ${cast(id, 'uuid')})`));
  }
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement, ...AtomicStatement[]]);
  return rowsFrom(results[1]).length > 0;
}

// Faculty-subject assignments ------------------------------------------------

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

export async function insertFacultySubject(db: Database, values: typeof facultySubject.$inferInsert, audit?: AuditInput) {
  if (!audit) {
    const [row] = await db.insert(facultySubject).values(values).returning();
    return row;
  }
  const results = await runAtomicBatch(db, [
    db.insert(facultySubject).values(values).returning(),
    auditInsertStatement(db, audit, sql`exists (select 1 from ${facultySubject} where ${facultySubject.id} = ${cast(values.id, 'uuid')} and ${facultySubject}."xmin" = pg_current_xact_id()::xid)`),
  ] as [AtomicStatement, AtomicStatement]);
  return rowsFrom(results[0])[0] as typeof facultySubject.$inferSelect;
}

export async function getFacultySubjectById(db: Database, id: string) {
  const rows = await db.select().from(facultySubject).where(eq(facultySubject.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function countFacultySubjectTimetableEntries(db: Database, id: string): Promise<number> {
  const rows = rowsFrom(await db.execute(sql`
    select count(*)::text as "count"
    from ${timetableEntry} as entry
    inner join ${facultySubject} as assignment on assignment."faculty_id" = entry."faculty_id"
      and assignment."subject_id" = entry."subject_id"
    where assignment."id" = ${cast(id, 'uuid')}
  `));
  const row = rows[0] as Record<string, unknown> | unknown[] | undefined;
  if (Array.isArray(row)) return Number(row[0] ?? 0);
  return Number(row?.count ?? 0);
}

function facultySubjectDeleteStatement(db: Database, id: string): AtomicStatement {
  return db.execute(sql`
    with target_assignment as (
      select "id", "faculty_id", "subject_id"
      from ${facultySubject}
      where "id" = ${cast(id, 'uuid')}
    )
    delete from ${facultySubject} as target
    using target_assignment
    where target."id" = target_assignment."id"
      and not exists (
        select 1 from ${timetableEntry} as dependent_entry
        where dependent_entry."faculty_id" = target_assignment."faculty_id"
          and dependent_entry."subject_id" = target_assignment."subject_id"
      )
    returning target."id"
  `);
}

export async function deleteFacultySubject(db: Database, id: string, audit?: AuditInput): Promise<boolean> {
  const statements: AtomicStatement[] = [
    offeringLockStatement(db),
    facultySubjectLockStatement(db),
    facultySubjectDeleteStatement(db, id),
  ];
  if (audit) {
    statements.push(auditInsertStatement(db, audit, sql`not exists (select 1 from ${facultySubject} where ${facultySubject.id} = ${cast(id, 'uuid')})`));
  }
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement, AtomicStatement]);
  return rowsFrom(results[2]).length > 0;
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
