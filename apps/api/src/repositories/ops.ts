// Repository layer: circulars, fee records, audit events, dashboard.

import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { circular, feeRecord, auditEvent, student, course, faculty, result, assignment, user, subject, examEntry, submission } from '@campusos/db';
import type { Database } from '../db/client';
import { runAtomicBatch, type AtomicStatement } from '../db/batch';
import { advisoryKey, resourceLockStatement } from '../db/offeringLock';
import { auditInsertStatement, type AuditInput } from '../lib/audit';
import { type ListQuery, offsetFor } from '../lib/pagination';

// Circulars ------------------------------------------------------------------

export interface CircularFilter {
  state?: 'draft' | 'published' | 'archived';
  /** Only currently-valid published (not expired), per spec.md 5.9 */
  currentlyValidPublished?: boolean;
}

export function circularPublishedByNow(): SQL {
  return sql`(${circular.publishedAt} is null or ${circular.publishedAt} <= now())`;
}

export function circularNotExpired(): SQL {
  return sql`(${circular.expiresAt} is null or ${circular.expiresAt} > now())`;
}

export async function listCirculars(db: Database, query: ListQuery, filter: CircularFilter = {}) {
  const conditions: SQL[] = [circularPublishedByNow()];
  if (query.q) conditions.push(sql`${circular.title} ilike ${'%' + query.q + '%'}`);
  if (filter.state) conditions.push(eq(circular.state, filter.state));
  if (filter.currentlyValidPublished) {
    conditions.push(eq(circular.state, 'published'));
    conditions.push(circularNotExpired());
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

export async function getVisibleCircularById(db: Database, id: string) {
  const rows = await db
    .select()
    .from(circular)
    .where(and(eq(circular.id, id), eq(circular.state, 'published'), circularPublishedByNow(), circularNotExpired()))
    .limit(1);
  return rows[0] ?? null;
}

export async function listPublishedCircularFeeds(db: Database, limit = 6) {
  return db
    .select({ kind: sql<string>`'circular'`, title: circular.title, publishedAt: circular.publishedAt, expiresAt: circular.expiresAt })
    .from(circular)
    .where(and(eq(circular.state, 'published'), circularPublishedByNow(), circularNotExpired()))
    .orderBy(desc(circular.publishedAt))
    .limit(limit);
}

export async function insertCircular(db: Database, values: typeof circular.$inferInsert, audit?: AuditInput) {
  const id = audit ? values.id ?? crypto.randomUUID() : values.id;
  const write = db.insert(circular).values(audit ? { ...values, id } : values).returning();
  if (!audit) {
    const [row] = await write;
    return row;
  }
  const results = await runAtomicBatch(db, [
    write,
    auditInsertStatement(db, audit, sql`exists (select 1 from ${circular} where ${circular.id} = ${cast(id, 'uuid')} and ${circular}."xmin" = pg_current_xact_id()::xid)`),
  ] as [AtomicStatement, AtomicStatement]);
  return rowsFrom(results[0])[0] as typeof circular.$inferSelect;
}

export async function updateCircular(db: Database, id: string, patch: Partial<typeof circular.$inferInsert>, audit?: AuditInput) {
  const statements: AtomicStatement[] = [
    resourceLockStatement(db, advisoryKey('circular', id)),
    db.update(circular).set(patch).where(eq(circular.id, id)).returning(),
  ];
  if (audit) {
    statements.push(auditInsertStatement(db, audit, sql`exists (select 1 from ${circular} where ${circular.id} = ${cast(id, 'uuid')} and ${circular}."xmin" = pg_current_xact_id()::xid)`));
  }
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement, ...AtomicStatement[]]);
  return (rowsFrom(results[1])[0] as typeof circular.$inferSelect | undefined) ?? null;
}

export async function deleteCircular(db: Database, id: string, audit?: AuditInput): Promise<typeof circular.$inferSelect | null> {
  const statements: AtomicStatement[] = [
    resourceLockStatement(db, advisoryKey('circular', id)),
    db.delete(circular).where(and(eq(circular.id, id), sql`${circular.state} = 'draft'`)).returning(),
  ];
  if (audit) {
    statements.push(auditInsertStatement(db, audit, sql`not exists (select 1 from ${circular} where ${circular.id} = ${cast(id, 'uuid')})`));
  }
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement, ...AtomicStatement[]]);
  return (rowsFrom(results[1])[0] as typeof circular.$inferSelect | undefined) ?? null;
}

export async function archiveCircular(db: Database, id: string, audit?: AuditInput): Promise<typeof circular.$inferSelect | null> {
  const statements: AtomicStatement[] = [
    resourceLockStatement(db, advisoryKey('circular', id)),
    db.update(circular)
      .set({ state: 'archived' })
      .where(and(eq(circular.id, id), sql`${circular.state} <> 'draft'`))
      .returning(),
  ];
  if (audit) {
    statements.push(auditInsertStatement(db, audit, sql`
      exists (
        select 1 from ${circular} as archived_circular
        where archived_circular."id" = ${cast(id, 'uuid')}
          and archived_circular."state" = 'archived'
          and archived_circular."xmin" = pg_current_xact_id()::xid
      )
    `));
  }
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement, ...AtomicStatement[]]);
  return (rowsFrom(results[1])[0] as typeof circular.$inferSelect | undefined) ?? null;
}

// Fee records (ledger) -------------------------------------------------------

export type FeeRow = typeof feeRecord.$inferSelect;

type FeeStatus = FeeRow['status'];

export interface FeeBusinessKey {
  studentId: string;
  feeType: string;
  academicTerm: string;
}

export interface FeeAtomicInsert extends FeeBusinessKey {
  id: string;
  amountDue: string;
  amountPaid: string;
  dueDate: string;
  status: FeeStatus;
  paymentReference?: string | null;
}

export interface FeeAtomicPatch {
  amountPaid?: string;
  paymentReference?: string | null;
  dueDate?: string;
  status?: FeeStatus;
  expectedAmountDue: string;
  expectedAmountPaid: string;
  expectedPaymentReference: string | null;
  expectedDueDate: string;
  expectedStatus: FeeStatus;
}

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

export async function findFeeByBusinessKey(db: Database, key: FeeBusinessKey) {
  const rows = await db
    .select()
    .from(feeRecord)
    .where(and(
      eq(feeRecord.studentId, key.studentId),
      eq(feeRecord.feeType, key.feeType),
      eq(feeRecord.academicTerm, key.academicTerm)
    ))
    .limit(1);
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

function cast(value: unknown, type: string) {
  return sql`${value}::${sql.raw(type)}`;
}

function nullableCast(value: unknown, type: string) {
  return value === undefined || value === null ? sql`null::${sql.raw(type)}` : cast(value, type);
}

function rowsFrom(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const rows = (value as { rows?: unknown }).rows;
  return Array.isArray(rows) ? rows : [];
}

function feeKeyExists(columns: { id: SQL; studentId: SQL; feeType: SQL; academicTerm: SQL }, excludeId?: SQL) {
  const alias = sql`existing_fee`;
  return sql`
    exists (
      select 1 from ${feeRecord} as ${alias}
      where ${alias}."id" <> ${columns.id}
        and ${alias}."student_id" = ${columns.studentId}
        and ${alias}."fee_type" = ${columns.feeType}
        and ${alias}."academic_term" = ${columns.academicTerm}
        ${excludeId ? sql`and ${alias}."id" <> ${excludeId}` : sql.empty()}
    )
  `;
}

function feeValueMatches(column: SQL, value: unknown, type: string) {
  return value === null || value === undefined
    ? sql`${column} is null`
    : sql`${column} = ${cast(value, type)}`;
}

function feeUpdateAuditGuard(id: string, patch: FeeAtomicPatch): SQL {
  const alias = sql`audited_fee`;
  return sql`
    exists (
      select 1 from ${feeRecord} as ${alias}
      where ${alias}."id" = ${cast(id, 'uuid')}
        and ${feeValueMatches(sql`${alias}."amount_due"`, patch.expectedAmountDue, 'numeric')}
        and ${feeValueMatches(sql`${alias}."amount_paid"`, patch.amountPaid ?? patch.expectedAmountPaid, 'numeric')}
        and ${feeValueMatches(sql`${alias}."payment_reference"`, patch.paymentReference !== undefined ? patch.paymentReference : patch.expectedPaymentReference, 'text')}
        and ${feeValueMatches(sql`${alias}."due_date"`, patch.dueDate ?? patch.expectedDueDate, 'date')}
        and ${feeValueMatches(sql`${alias}."status"`, patch.status ?? patch.expectedStatus, 'fee_status')}
        and ${alias}."xmin" = pg_current_xact_id()::xid
        and ${alias}."amount_due" >= 0
        and ${alias}."amount_paid" >= 0
        and ${alias}."amount_paid" <= ${alias}."amount_due"
    )
  `;
}

function feeCandidateColumns(patch: FeeAtomicPatch) {
  return sql`
    target."id" as "id",
    target."student_id" as "student_id",
    target."fee_type" as "fee_type",
    target."academic_term" as "academic_term",
    target."amount_due" as "amount_due",
    target."amount_paid" as "current_amount_paid",
    target."payment_reference" as "current_payment_reference",
    target."due_date" as "current_due_date",
    target."status" as "current_status",
    coalesce(${nullableCast(patch.amountPaid, 'numeric')}, target."amount_paid") as "amount_paid",
    ${patch.paymentReference !== undefined ? nullableCast(patch.paymentReference, 'text') : sql`target."payment_reference"`} as "payment_reference",
    coalesce(${nullableCast(patch.dueDate, 'date')}, target."due_date") as "due_date",
    ${patch.status ? cast(patch.status, 'fee_status') : sql`target."status"`} as "status"
  `;
}

function feeCandidateRef(alias: SQL) {
  return {
    id: sql`${alias}."id"`,
    studentId: sql`${alias}."student_id"`,
    feeType: sql`${alias}."fee_type"`,
    academicTerm: sql`${alias}."academic_term"`,
    amountDue: sql`${alias}."amount_due"`,
    currentAmountPaid: sql`${alias}."current_amount_paid"`,
    currentPaymentReference: sql`${alias}."current_payment_reference"`,
    currentDueDate: sql`${alias}."current_due_date"`,
    currentStatus: sql`${alias}."current_status"`,
    amountPaid: sql`${alias}."amount_paid"`,
    paymentReference: sql`${alias}."payment_reference"`,
    dueDate: sql`${alias}."due_date"`,
    status: sql`${alias}."status"`,
  };
}

export function feeInsertStatement(db: Database, values: FeeAtomicInsert): AtomicStatement {
  const id = cast(values.id, 'uuid');
  const studentId = cast(values.studentId, 'uuid');
  const feeType = cast(values.feeType, 'text');
  const academicTerm = cast(values.academicTerm, 'text');
  const amountDue = cast(values.amountDue, 'numeric');
  const amountPaid = cast(values.amountPaid, 'numeric');
  const dueDate = cast(values.dueDate, 'date');
  const status = cast(values.status, 'fee_status');
  const paymentReference = nullableCast(values.paymentReference ?? null, 'text');
  return db.execute(sql`
    insert into ${feeRecord} ("id", "student_id", "fee_type", "academic_term", "amount_due", "amount_paid", "due_date", "status", "payment_reference")
    select ${id}, ${studentId}, ${feeType}, ${academicTerm}, ${amountDue}, ${amountPaid}, ${dueDate}, ${status}, ${paymentReference}
    where not ${feeKeyExists({ id, studentId, feeType, academicTerm })}
      and ${amountDue} >= 0
      and ${amountPaid} >= 0
      and ${amountPaid} <= ${amountDue}
    returning "id"
  `);
}

export function feeUpdateStatement(db: Database, id: string, patch: FeeAtomicPatch): AtomicStatement {
  const alias = sql`candidate`;
  const columns = feeCandidateRef(alias);
  return db.execute(sql`
    with candidate as (
      select ${feeCandidateColumns(patch)}
      from ${feeRecord} as target
      where target."id" = ${cast(id, 'uuid')}
    )
    update ${feeRecord} as target
    set "amount_paid" = ${columns.amountPaid},
        "payment_reference" = ${columns.paymentReference},
        "due_date" = ${columns.dueDate},
        "status" = ${columns.status},
        "updated_at" = now()
    from candidate as ${alias}
    where target."id" = ${columns.id}
      and not ${feeKeyExists(columns, cast(id, 'uuid'))}
      and ${feeValueMatches(columns.amountDue, patch.expectedAmountDue, 'numeric')}
      and ${feeValueMatches(columns.currentAmountPaid, patch.expectedAmountPaid, 'numeric')}
      and ${feeValueMatches(columns.currentPaymentReference, patch.expectedPaymentReference, 'text')}
      and ${feeValueMatches(columns.currentDueDate, patch.expectedDueDate, 'date')}
      and ${feeValueMatches(columns.currentStatus, patch.expectedStatus, 'fee_status')}
      and ${columns.amountDue} >= 0
      and ${columns.amountPaid} >= 0
      and ${columns.amountPaid} <= ${columns.amountDue}
    returning target."id"
  `);
}

export function feeDeleteStatement(db: Database, id: string): AtomicStatement {
  return db.execute(sql`
    delete from ${feeRecord} as target
    where target."id" = ${cast(id, 'uuid')}
      and not (target."status" <> 'unpaid' and target."amount_paid" > 0)
    returning target."id"
  `);
}

async function runFeeWrite(
  db: Database,
  write: AtomicStatement,
  lockKey: number,
  readBackId?: string,
  auditStatement?: AtomicStatement
): Promise<FeeRow | null> {
  const statements: AtomicStatement[] = [resourceLockStatement(db, lockKey), write];
  if (readBackId) {
    statements.push(db.select().from(feeRecord).where(eq(feeRecord.id, readBackId)).limit(1));
  }
  if (auditStatement) statements.push(auditStatement);
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement, ...AtomicStatement[]]);
  if (rowsFrom(results[1]).length === 0) return null;
  if (!readBackId) return null;
  return (rowsFrom(results[2])[0] as FeeRow | undefined) ?? null;
}

export async function createFeeAtomically(db: Database, values: FeeAtomicInsert, audit?: AuditInput) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`exists (select 1 from ${feeRecord} where ${feeRecord.id} = ${cast(values.id, 'uuid')} and ${feeRecord}."xmin" = pg_current_xact_id()::xid)`)
    : undefined;
  return runFeeWrite(
    db,
    feeInsertStatement(db, values),
    advisoryKey('fee', values.studentId, values.feeType, values.academicTerm),
    values.id,
    auditStatement
  );
}

export async function updateFeeAtomically(db: Database, id: string, patch: FeeAtomicPatch, audit?: AuditInput) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, feeUpdateAuditGuard(id, patch))
    : undefined;
  return runFeeWrite(db, feeUpdateStatement(db, id, patch), advisoryKey('fee-id', id), id, auditStatement);
}

export async function deleteFeeAtomically(db: Database, id: string, audit?: AuditInput) {
  const statements: AtomicStatement[] = [
    resourceLockStatement(db, advisoryKey('fee-id', id)),
    feeDeleteStatement(db, id),
  ];
  if (audit) {
    statements.push(auditInsertStatement(db, audit, sql`not exists (select 1 from ${feeRecord} where ${feeRecord.id} = ${cast(id, 'uuid')})`));
  }
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement, ...AtomicStatement[]]);
  return rowsFrom(results[1]).length > 0;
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
