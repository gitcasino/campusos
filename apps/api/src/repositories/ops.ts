// Repository layer: circulars, fee records, audit events, dashboard.

import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { circular, feeRecord, auditEvent, student, course, faculty, result, assignment, user, subject, examEntry, submission } from '@campusos/db';
import type { Database } from '../db/client';
import { type ListQuery, offsetFor } from '../lib/pagination';

// Circulars ------------------------------------------------------------------

export interface CircularFilter {
  state?: 'draft' | 'published' | 'archived';
  /** Only currently-valid published (not expired), per spec.md 5.9 */
  currentlyValidPublished?: boolean;
}

export async function listCirculars(db: Database, query: ListQuery, filter: CircularFilter = {}) {
  const conditions = [];
  if (query.q) conditions.push(sql`${circular.title} ilike ${'%' + query.q + '%'}`);
  if (filter.state) conditions.push(eq(circular.state, filter.state));
  if (filter.currentlyValidPublished) {
    conditions.push(eq(circular.state, 'published'));
    conditions.push(or(isNull(circular.expiresAt), gt(circular.expiresAt, new Date()))!);
  }
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db
    .select({ row: circular, authorName: user.name })
    .from(circular)
    .innerJoin(user, eq(user.id, circular.authorId))
    .where(where)
    .orderBy(desc(circular.publishedAt), desc(circular.createdAt))
    .limit(query.pageSize).offset(offsetFor(query));

  const [{ count }] = await db.select({ count: sql<string>`count(*)` }).from(circular).where(where);
  return { rows: rows.map((r) => ({ ...r.row, authorName: r.authorName })), total: Number(count) };
}

export async function getCircularById(db: Database, id: string) {
  const rows = await db.select().from(circular).where(eq(circular.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function insertCircular(db: Database, values: typeof circular.$inferInsert) {
  const [row] = await db.insert(circular).values(values).returning();
  return row;
}

export async function updateCircular(db: Database, id: string, patch: Partial<typeof circular.$inferInsert>) {
  const [row] = await db.update(circular).set(patch).where(eq(circular.id, id)).returning();
  return row ?? null;
}

export async function deleteCircular(db: Database, id: string) {
  await db.delete(circular).where(eq(circular.id, id));
}

// Fee records (ledger) -------------------------------------------------------

export type FeeRow = typeof feeRecord.$inferSelect;

export async function listFees(
  db: Database,
  query: ListQuery,
  filter: { studentId?: string; studentIds?: string[]; status?: 'unpaid' | 'partially_paid' | 'paid' | 'overdue'; academicTerm?: string } = {}
): Promise<{ rows: Array<FeeRow & { studentName: string; registrationNumber: string }>; total: number }> {
  const conditions = [];
  if (query.q) {
    conditions.push(sql`(${student.firstName} ilike ${'%' + query.q + '%'} or ${student.lastName} ilike ${'%' + query.q + '%'} or ${student.registrationNumber} ilike ${'%' + query.q + '%'})`);
  }
  if (filter.studentId) conditions.push(eq(feeRecord.studentId, filter.studentId));
  if (filter.studentIds) conditions.push(inArray(feeRecord.studentId, filter.studentIds));
  if (filter.status) conditions.push(eq(feeRecord.status, filter.status));
  if (filter.academicTerm) conditions.push(eq(feeRecord.academicTerm, filter.academicTerm));
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db
    .select({
      row: feeRecord,
      studentName: sql<string>`${student.firstName} || ' ' || ${student.lastName}`,
      registrationNumber: student.registrationNumber,
    })
    .from(feeRecord)
    .innerJoin(student, eq(student.id, feeRecord.studentId))
    .where(where)
    .orderBy(asc(feeRecord.dueDate))
    .limit(query.pageSize).offset(offsetFor(query));

  const [{ count }] = await db
    .select({ count: sql<string>`count(*)` })
    .from(feeRecord)
    .innerJoin(student, eq(student.id, feeRecord.studentId))
    .where(where);
  return { rows: rows.map((r) => ({ ...r.row, studentName: r.studentName, registrationNumber: r.registrationNumber })), total: Number(count) };
}

export async function getFeeById(db: Database, id: string) {
  const rows = await db.select().from(feeRecord).where(eq(feeRecord.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function insertFee(db: Database, values: typeof feeRecord.$inferInsert) {
  const [row] = await db.insert(feeRecord).values(values).returning();
  return row;
}

export async function updateFee(db: Database, id: string, patch: Partial<typeof feeRecord.$inferInsert>) {
  const [row] = await db.update(feeRecord).set(patch).where(eq(feeRecord.id, id)).returning();
  return row ?? null;
}

export async function deleteFeeRecord(db: Database, id: string) {
  await db.delete(feeRecord).where(eq(feeRecord.id, id));
}

// Audit events (read-only for the API) ---------------------------------------

export async function listAuditEvents(
  db: Database,
  query: ListQuery,
  filter: { action?: string; resourceType?: string } = {}
) {
  const conditions = [];
  if (filter.action) conditions.push(eq(auditEvent.action, filter.action));
  if (filter.resourceType) conditions.push(eq(auditEvent.resourceType, filter.resourceType));
  if (query.q) {
    conditions.push(sql`${auditEvent.resourceId} ilike ${'%' + query.q + '%'}`);
  }
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db
    .select({ row: auditEvent, actorName: user.name })
    .from(auditEvent)
    .leftJoin(user, eq(user.id, auditEvent.actorUserId))
    .where(where)
    .orderBy(desc(auditEvent.createdAt))
    .limit(query.pageSize).offset(offsetFor(query));

  const [{ count }] = await db.select({ count: sql<string>`count(*)` }).from(auditEvent).where(where);
  return { rows: rows.map((r) => ({ ...r.row, actorName: r.actorName })), total: Number(count) };
}

// Dashboard metrics (aggregated from real data, spec.md 5.1) ------------------

/** Submissions waiting on the faculty for subjects in scope. */
export async function pendingGradingCount(db: Database, subjectIds: string[]): Promise<number> {
  if (subjectIds.length === 0) return 0;
  const [{ count }] = await db
    .select({ count: sql<string>`count(*)` })
    .from(submission)
    .innerJoin(assignment, eq(assignment.id, submission.assignmentId))
    .where(
      and(
        inArray(assignment.subjectId, subjectIds),
        inArray(submission.status, ['submitted', 'late'])
      )
    );
  return Number(count);
}

/** Results in draft state for subjects in scope. */
export async function draftResultCount(db: Database, subjectIds: string[]): Promise<number> {
  if (subjectIds.length === 0) return 0;
  const [{ count }] = await db
    .select({ count: sql<string>`count(*)` })
    .from(result)
    .where(and(inArray(result.subjectId, subjectIds), eq(result.publicationState, 'draft')));
  return Number(count);
}

/** Next due assignments for subjects in scope (any publication state). */
export async function upcomingAssignmentsForSubjects(db: Database, subjectIds: string[], limit = 5) {
  if (subjectIds.length === 0) return [];
  const rows = await db
    .select({ row: assignment, subjectCode: subject.code })
    .from(assignment)
    .innerJoin(subject, eq(subject.id, assignment.subjectId))
    .where(and(inArray(assignment.subjectId, subjectIds), sql`${assignment.dueDate} >= current_date`))
    .orderBy(asc(assignment.dueDate))
    .limit(limit);
  return rows.map((r) => ({ ...r.row, subjectCode: r.subjectCode }));
}

export async function dashboardMetrics(db: Database) {
  const [activeStudents] = await db.select({ c: sql<string>`count(*)` }).from(student).where(eq(student.enrollmentStatus, 'active'));
  const [activeFacultyRow] = await db.select({ c: sql<string>`count(*)` }).from(faculty).where(eq(faculty.employmentStatus, 'active'));
  const [programsRow] = await db.select({ c: sql<string>`count(*)` }).from(course).where(eq(course.isActive, true));
  const [activeSubjectsRow] = await db.select({ c: sql<string>`count(*)` }).from(subject).where(eq(subject.isActive, true));
  const [totalUsersRow] = await db.select({ c: sql<string>`count(*)` }).from(user);
  const [outstandingRow] = await db
    .select({ c: sql<string>`count(*)`, total: sql<string>`coalesce(sum(${feeRecord.amountDue} - ${feeRecord.amountPaid}), 0)` })
    .from(feeRecord)
    .where(inArray(feeRecord.status, ['unpaid', 'partially_paid', 'overdue']));
  const [overdueRow] = await db.select({ c: sql<string>`count(*)` }).from(feeRecord).where(eq(feeRecord.status, 'overdue'));
  const [upcomingExamsRow] = await db
    .select({ c: sql<string>`count(*)` })
    .from(examEntry)
    .where(and(eq(examEntry.publicationState, 'published'), sql`${examEntry.examDate} >= current_date`));
  const [activeAssignmentsRow] = await db
    .select({ c: sql<string>`count(*)` })
    .from(assignment)
    .where(and(eq(assignment.publicationState, 'published'), sql`${assignment.dueDate} >= current_date`));

  return {
    activeStudents: Number(activeStudents?.c ?? 0),
    activeFaculty: Number(activeFacultyRow?.c ?? 0),
    programs: Number(programsRow?.c ?? 0),
    activeSubjects: Number(activeSubjectsRow?.c ?? 0),
    outstandingFees: Number(outstandingRow?.c ?? 0),
    overdueFees: Number(overdueRow?.c ?? 0),
    outstandingFeeAmount: Number(outstandingRow?.total ?? 0),
    upcomingExams: Number(upcomingExamsRow?.c ?? 0),
    activeAssignments: Number(activeAssignmentsRow?.c ?? 0),
    totalUsers: Number(totalUsersRow?.c ?? 0),
  };
}

/** Admin report aggregates for the analytics view. */
export async function reportAggregates(db: Database) {
  const studentsPerProgram = await db
    .select({
      courseId: course.id,
      programName: course.name,
      programCode: course.code,
      count: sql<number>`count(${student.id})`,
    })
    .from(course)
    .leftJoin(student, and(eq(student.programId, course.id), eq(student.enrollmentStatus, 'active')))
    .groupBy(course.id, course.name, course.code)
    .orderBy(desc(sql`count(${student.id})`));

  const feeTotals = await db
    .select({
      status: feeRecord.status,
      count: sql<number>`count(*)`,
      totalDue: sql<number>`coalesce(sum(${feeRecord.amountDue}), 0)::float8`,
      totalPaid: sql<number>`coalesce(sum(${feeRecord.amountPaid}), 0)::float8`,
    })
    .from(feeRecord)
    .groupBy(feeRecord.status);

  const publishedResults = await db
    .select({
      subjectCode: subject.code,
      subjectName: subject.name,
      publishedCount: sql<number>`count(*)`,
    })
    .from(result)
    .innerJoin(subject, eq(subject.id, result.subjectId))
    .where(eq(result.publicationState, 'published'))
    .groupBy(subject.code, subject.name)
    .orderBy(desc(sql`count(*)`))
    .limit(10);

  return {
    studentsPerProgram,
    feeTotals: feeTotals.map((f) => ({ ...f, count: Number(f.count), totalDue: Number(f.totalDue), totalPaid: Number(f.totalPaid) })),
    publishedResults: publishedResults.map((r) => ({ ...r, publishedCount: Number(r.publishedCount) })),
  };
}
