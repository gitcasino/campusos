// Repository layer: results, notes, assignments, submissions.

import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { result, note, assignment, submission, subject, student, course, user, subjectOffering } from '@campusos/db';
import type { Database } from '../db/client';
import { runAtomicBatch, type AtomicStatement } from '../db/batch';
import { auditInsertStatement, type AuditInput } from '../lib/audit';
import {
  advisoryKey,
  offeringLockStatement,
  resourceLockStatement,
  resourceLockStatements,
} from '../db/offeringLock';
import { type ListQuery, offsetFor } from '../lib/pagination';

// Results --------------------------------------------------------------------

export type ResultRow = typeof result.$inferSelect;

type ResultAssessmentType = ResultRow['assessmentType'];
type ResultPublicationState = ResultRow['publicationState'];

export interface ResultBusinessKey {
  studentId: string;
  subjectId: string;
  assessmentType: ResultAssessmentType;
}

export interface ResultAtomicInsert extends ResultBusinessKey {
  id: string;
  academicTerm: string;
  marksObtained: string;
  maxMarks: string;
  grade?: string | null;
  publicationState?: ResultPublicationState;
  publishedAt?: Date | null;
}

export interface ResultAtomicPatch {
  academicTerm?: string;
  marksObtained?: string;
  maxMarks?: string;
  grade?: string | null;
  publicationState?: ResultPublicationState;
  publishedAt?: Date | null;
}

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

export async function findResultByBusinessKey(db: Database, key: ResultBusinessKey) {
  const rows = await db
    .select()
    .from(result)
    .where(and(
      eq(result.studentId, key.studentId),
      eq(result.subjectId, key.subjectId),
      eq(result.assessmentType, key.assessmentType)
    ))
    .limit(1);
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

function resultStudentContextExists(studentId: SQL, subjectId: SQL) {
  const alias = sql`context_student`;
  return sql`
    exists (
      select 1 from ${student} as ${alias}
      where ${alias}."id" = ${studentId}
        and ${alias}."program_id" is not null
        and ${alias}."current_semester" is not null
        and exists (
          select 1 from ${subjectOffering} as context_offering
          where context_offering."course_id" = ${alias}."program_id"
            and context_offering."subject_id" = ${subjectId}
            and context_offering."semester" = ${alias}."current_semester"
        )
    )
  `;
}

function resultKeyExists(columns: { id: SQL; studentId: SQL; subjectId: SQL; assessmentType: SQL }, excludeId?: SQL) {
  const alias = sql`existing_result`;
  return sql`
    exists (
      select 1 from ${result} as ${alias}
      where ${alias}."id" <> ${columns.id}
        and ${alias}."student_id" = ${columns.studentId}
        and ${alias}."subject_id" = ${columns.subjectId}
        and ${alias}."assessment_type" = ${columns.assessmentType}
        ${excludeId ? sql`and ${alias}."id" <> ${excludeId}` : sql.empty()}
    )
  `;
}

function resultCandidateColumns(patch: ResultAtomicPatch) {
  return sql`
    target."id" as "id",
    target."student_id" as "student_id",
    target."subject_id" as "subject_id",
    coalesce(${nullableCast(patch.academicTerm, 'text')}, target."academic_term") as "academic_term",
    target."assessment_type" as "assessment_type",
    coalesce(${nullableCast(patch.marksObtained, 'numeric')}, target."marks_obtained") as "marks_obtained",
    coalesce(${nullableCast(patch.maxMarks, 'numeric')}, target."max_marks") as "max_marks",
    ${patch.grade !== undefined ? nullableCast(patch.grade, 'text') : sql`target."grade"`} as "grade",
    ${patch.publicationState ? cast(patch.publicationState, 'publication_state') : sql`target."publication_state"`} as "publication_state",
    ${patch.publishedAt ? cast(patch.publishedAt, 'timestamp with time zone') : sql`target."published_at"`} as "published_at"
  `;
}

function resultCandidateRef(alias: SQL) {
  return {
    id: sql`${alias}."id"`,
    studentId: sql`${alias}."student_id"`,
    subjectId: sql`${alias}."subject_id"`,
    academicTerm: sql`${alias}."academic_term"`,
    assessmentType: sql`${alias}."assessment_type"`,
    marksObtained: sql`${alias}."marks_obtained"`,
    maxMarks: sql`${alias}."max_marks"`,
    grade: sql`${alias}."grade"`,
    publicationState: sql`${alias}."publication_state"`,
    publishedAt: sql`${alias}."published_at"`,
  };
}

export function resultInsertStatement(db: Database, values: ResultAtomicInsert): AtomicStatement {
  const id = cast(values.id, 'uuid');
  const studentId = cast(values.studentId, 'uuid');
  const subjectId = cast(values.subjectId, 'uuid');
  const academicTerm = cast(values.academicTerm, 'text');
  const assessmentType = cast(values.assessmentType, 'assessment_type');
  const marksObtained = cast(values.marksObtained, 'numeric');
  const maxMarks = cast(values.maxMarks, 'numeric');
  const grade = nullableCast(values.grade ?? null, 'text');
  const publicationState = cast(values.publicationState ?? 'draft', 'publication_state');
  const publishedAt = values.publishedAt
    ? cast(values.publishedAt, 'timestamp with time zone')
    : sql`null::timestamp with time zone`;
  return db.execute(sql`
    insert into ${result} ("id", "student_id", "subject_id", "academic_term", "assessment_type", "marks_obtained", "max_marks", "grade", "publication_state", "published_at")
    select ${id}, ${studentId}, ${subjectId}, ${academicTerm}, ${assessmentType}, ${marksObtained}, ${maxMarks}, ${grade}, ${publicationState}, ${publishedAt}
    where ${resultStudentContextExists(studentId, subjectId)}
      and not ${resultKeyExists({ id, studentId, subjectId, assessmentType })}
    returning "id"
  `);
}

export function resultUpdateStatement(db: Database, id: string, patch: ResultAtomicPatch): AtomicStatement {
  const alias = sql`candidate`;
  const columns = resultCandidateRef(alias);
  return db.execute(sql`
    with candidate as (
      select ${resultCandidateColumns(patch)}
      from ${result} as target
      where target."id" = ${cast(id, 'uuid')}
    )
    update ${result} as target
    set "student_id" = ${columns.studentId},
        "subject_id" = ${columns.subjectId},
        "academic_term" = ${columns.academicTerm},
        "assessment_type" = ${columns.assessmentType},
        "marks_obtained" = ${columns.marksObtained},
        "max_marks" = ${columns.maxMarks},
        "grade" = ${columns.grade},
        "publication_state" = ${columns.publicationState},
        "published_at" = ${columns.publishedAt},
        "updated_at" = now()
    from candidate as ${alias}
    where target."id" = ${columns.id}
      and ${resultStudentContextExists(columns.studentId, columns.subjectId)}
      and not ${resultKeyExists(columns, cast(id, 'uuid'))}
    returning target."id"
  `);
}

export function resultDeleteStatement(db: Database, id: string): AtomicStatement {
  return db.execute(sql`
    delete from ${result} as target
    where target."id" = ${cast(id, 'uuid')}
      and target."publication_state" = 'draft'
    returning target."id"
  `);
}

export function resultArchiveStatement(db: Database, id: string): AtomicStatement {
  return db.execute(sql`
    update ${result} as target
    set "publication_state" = 'archived',
        "updated_at" = now()
    where target."id" = ${cast(id, 'uuid')}
      and target."publication_state" <> 'draft'
    returning target."id"
  `);
}

async function runResultWrite(
  db: Database,
  write: AtomicStatement,
  lockKey: number,
  readBackId?: string,
  auditStatement?: AtomicStatement
): Promise<ResultRow | null> {
  const statements: AtomicStatement[] = [offeringLockStatement(db), resourceLockStatement(db, lockKey), write];
  if (readBackId) {
    statements.push(db.select().from(result).where(eq(result.id, readBackId)).limit(1));
  }
  if (auditStatement) statements.push(auditStatement);
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement, ...AtomicStatement[]]);
  if (rowsFrom(results[2]).length === 0) return null;
  if (!readBackId) return null;
  return (rowsFrom(results[3])[0] as ResultRow | undefined) ?? null;
}

export async function createResultAtomically(db: Database, values: ResultAtomicInsert, audit?: AuditInput) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`exists (select 1 from ${result} where ${result.id} = ${cast(values.id, 'uuid')} and ${result}."xmin" = pg_current_xact_id()::xid)`)
    : undefined;
  return runResultWrite(
    db,
    resultInsertStatement(db, values),
    advisoryKey('result', values.studentId, values.subjectId, values.assessmentType),
    values.id,
    auditStatement
  );
}

export async function updateResultAtomically(db: Database, id: string, patch: ResultAtomicPatch, audit?: AuditInput) {
  const stateGuard = patch.publicationState
    ? sql`and ${result.publicationState} = ${cast(patch.publicationState, 'publication_state')}`
    : sql.empty();
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`exists (select 1 from ${result} where ${result.id} = ${cast(id, 'uuid')} and ${result}."xmin" = pg_current_xact_id()::xid) ${stateGuard}`)
    : undefined;
  return runResultWrite(db, resultUpdateStatement(db, id, patch), advisoryKey('result-id', id), id, auditStatement);
}

export async function deleteResultAtomically(db: Database, id: string, audit?: AuditInput) {
  const statements: AtomicStatement[] = [
    offeringLockStatement(db),
    resourceLockStatement(db, advisoryKey('result-id', id)),
    resultDeleteStatement(db, id),
  ];
  if (audit) {
    statements.push(auditInsertStatement(db, audit, sql`not exists (select 1 from ${result} where ${result.id} = ${cast(id, 'uuid')})`));
  }
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement, AtomicStatement]);
  return rowsFrom(results[2]).length > 0;
}

export async function archiveResultAtomically(db: Database, id: string, audit?: AuditInput) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`
        exists (
          select 1 from ${result} as archived_result
          where archived_result."id" = ${cast(id, 'uuid')}
            and archived_result."publication_state" = 'archived'
            and archived_result."xmin" = pg_current_xact_id()::xid
        )
      `)
    : undefined;
  return runResultWrite(db, resultArchiveStatement(db, id), advisoryKey('result-id', id), id, auditStatement);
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


export interface OfferingTuple {
  courseId: string;
  subjectId: string;
  semester: number;
}

function offeringExists(courseId: SQL, subjectId: SQL, semester: SQL) {
  return sql`
    exists (
      select 1 from ${subjectOffering} as offering
      where offering."course_id" = ${courseId}
        and offering."subject_id" = ${subjectId}
        and offering."semester" = ${semester}
    )
  `;
}

async function runOfferingDependentWrite(
  db: Database,
  write: AtomicStatement,
  readBack: AtomicStatement,
  narrowLocks: AtomicStatement[],
  auditStatement?: AtomicStatement
): Promise<unknown | null> {
  const statements: AtomicStatement[] = [offeringLockStatement(db), ...narrowLocks, write, readBack];
  if (auditStatement) statements.push(auditStatement);
  const results = await runAtomicBatch(db, statements as [
    AtomicStatement,
    AtomicStatement,
    AtomicStatement,
    AtomicStatement,
    ...AtomicStatement[],
  ]);
  const writeIndex = 1 + narrowLocks.length;
  const readBackIndex = writeIndex + 1;
  if (rowsFrom(results[writeIndex]).length === 0) return null;
  return rowsFrom(results[readBackIndex])[0] ?? null;
}

export interface NoteAtomicInsert extends OfferingTuple {
  id: string;
  title: string;
  content: string;
  authorId: string;
  publicationState: NoteRow['publicationState'];
}

export interface NoteAtomicPatch extends OfferingTuple {
  title: string;
  content: string;
  publicationState: NoteRow['publicationState'];
}

function noteInsertStatement(db: Database, values: NoteAtomicInsert): AtomicStatement {
  const courseId = cast(values.courseId, 'uuid');
  const subjectId = cast(values.subjectId, 'uuid');
  const semester = cast(values.semester, 'integer');
  return db.execute(sql`
    insert into ${note} ("id", "title", "content", "subject_id", "author_id", "course_id", "semester", "publication_state")
    select ${cast(values.id, 'uuid')}, ${cast(values.title, 'text')}, ${cast(values.content, 'text')},
      ${subjectId}, ${cast(values.authorId, 'uuid')}, ${courseId}, ${semester},
      ${cast(values.publicationState, 'publication_state')}
    where ${offeringExists(courseId, subjectId, semester)}
    returning "id"
  `);
}

function noteUpdateStatement(db: Database, id: string, values: NoteAtomicPatch): AtomicStatement {
  const alias = sql`candidate`;
  const courseId = cast(values.courseId, 'uuid');
  const subjectId = cast(values.subjectId, 'uuid');
  const semester = cast(values.semester, 'integer');
  return db.execute(sql`
    with candidate as (
      select target."id" as "id",
        ${cast(values.title, 'text')} as "title",
        ${cast(values.content, 'text')} as "content",
        ${subjectId} as "subject_id",
        ${courseId} as "course_id",
        ${semester} as "semester",
        ${cast(values.publicationState, 'publication_state')} as "publication_state"
      from ${note} as target
      where target."id" = ${cast(id, 'uuid')}
    )
    update ${note} as target
    set "title" = ${alias}."title",
        "content" = ${alias}."content",
        "subject_id" = ${alias}."subject_id",
        "course_id" = ${alias}."course_id",
        "semester" = ${alias}."semester",
        "publication_state" = ${alias}."publication_state",
        "updated_at" = now()
    from candidate as ${alias}
    where target."id" = ${alias}."id"
      and ${offeringExists(courseId, subjectId, semester)}
    returning target."id"
  `);
}

function noteDeleteStatement(db: Database, id: string, subjectId: string): AtomicStatement {
  return db.execute(sql`
    delete from ${note} as target
    where target."id" = ${cast(id, 'uuid')}
      and target."subject_id" = ${cast(subjectId, 'uuid')}
      and target."publication_state" = 'draft'
    returning target."id"
  `);
}

function noteArchiveStatement(db: Database, id: string, subjectId: string): AtomicStatement {
  return db.execute(sql`
    update ${note} as target
    set "publication_state" = 'archived',
        "updated_at" = now()
    where target."id" = ${cast(id, 'uuid')}
      and target."subject_id" = ${cast(subjectId, 'uuid')}
      and target."publication_state" <> 'draft'
    returning target."id"
  `);
}

export async function createNoteAtomically(db: Database, values: NoteAtomicInsert, audit?: AuditInput) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`exists (select 1 from ${note} where ${note.id} = ${cast(values.id, 'uuid')} and ${note}."xmin" = pg_current_xact_id()::xid)`)
    : undefined;
  return runOfferingDependentWrite(
    db,
    noteInsertStatement(db, values),
    db.select().from(note).where(eq(note.id, values.id)).limit(1),
    resourceLockStatements(db, [
      advisoryKey('note', values.courseId, values.subjectId, String(values.semester)),
      advisoryKey('note-id', values.id),
    ]),
    auditStatement
  ) as Promise<NoteRow | null>;
}

export async function updateNoteAtomically(db: Database, id: string, values: NoteAtomicPatch, audit?: AuditInput) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`
        exists (
          select 1 from ${note}
          where ${note.id} = ${cast(id, 'uuid')}
            and ${note}."xmin" = pg_current_xact_id()::xid
            and ${note.publicationState} = ${cast(values.publicationState, 'publication_state')}
        )
      `)
    : undefined;
  return runOfferingDependentWrite(
    db,
    noteUpdateStatement(db, id, values),
    db.select().from(note).where(eq(note.id, id)).limit(1),
    resourceLockStatements(db, [
      advisoryKey('note', values.courseId, values.subjectId, String(values.semester)),
      advisoryKey('note-id', id),
    ]),
    auditStatement
  ) as Promise<NoteRow | null>;
}

export async function deleteNoteAtomically(db: Database, id: string, subjectId: string, audit?: AuditInput) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`not exists (select 1 from ${note} where ${note.id} = ${cast(id, 'uuid')})`)
    : undefined;
  return runOfferingDependentWrite(
    db,
    noteDeleteStatement(db, id, subjectId),
    db.select({ id: sql<string>`candidate."id"` })
      .from(sql`(select ${cast(id, 'uuid')} as "id") as candidate`),
    [resourceLockStatement(db, advisoryKey('note-id', id))],
    auditStatement
  ) as Promise<NoteRow | null>;
}

export async function archiveNoteAtomically(db: Database, id: string, subjectId: string, audit?: AuditInput) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`
        exists (
          select 1 from ${note} as archived_note
          where archived_note."id" = ${cast(id, 'uuid')}
            and archived_note."publication_state" = 'archived'
            and archived_note."xmin" = pg_current_xact_id()::xid
        )
      `)
    : undefined;
  return runOfferingDependentWrite(
    db,
    noteArchiveStatement(db, id, subjectId),
    db.select().from(note).where(eq(note.id, id)).limit(1),
    [resourceLockStatement(db, advisoryKey('note-id', id))],
    auditStatement
  ) as Promise<NoteRow | null>;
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


export interface AssignmentAtomicInsert extends OfferingTuple {
  id: string;
  title: string;
  description: string;
  authorId: string;
  issueDate: string;
  dueDate: string;
  maxMarks: string;
  publicationState: AssignmentRow['publicationState'];
}

export interface AssignmentAtomicPatch extends OfferingTuple {
  title: string;
  description: string;
  issueDate: string;
  dueDate: string;
  maxMarks: string;
  publicationState: AssignmentRow['publicationState'];
}

function assignmentInsertStatement(db: Database, values: AssignmentAtomicInsert): AtomicStatement {
  const courseId = cast(values.courseId, 'uuid');
  const subjectId = cast(values.subjectId, 'uuid');
  const semester = cast(values.semester, 'integer');
  return db.execute(sql`
    insert into ${assignment} (
      "id", "title", "description", "subject_id", "author_id", "course_id", "semester",
      "issue_date", "due_date", "max_marks", "publication_state"
    )
    select ${cast(values.id, 'uuid')}, ${cast(values.title, 'text')}, ${cast(values.description, 'text')},
      ${subjectId}, ${cast(values.authorId, 'uuid')}, ${courseId}, ${semester},
      ${cast(values.issueDate, 'date')}, ${cast(values.dueDate, 'date')},
      ${cast(values.maxMarks, 'numeric(6,2)')}, ${cast(values.publicationState, 'publication_state')}
    where ${offeringExists(courseId, subjectId, semester)}
    returning "id"
  `);
}

function assignmentUpdateStatement(db: Database, id: string, values: AssignmentAtomicPatch): AtomicStatement {
  const alias = sql`candidate`;
  const courseId = cast(values.courseId, 'uuid');
  const subjectId = cast(values.subjectId, 'uuid');
  const semester = cast(values.semester, 'integer');
  return db.execute(sql`
    with candidate as (
      select target."id" as "id",
        ${cast(values.title, 'text')} as "title",
        ${cast(values.description, 'text')} as "description",
        ${subjectId} as "subject_id",
        ${courseId} as "course_id",
        ${semester} as "semester",
        ${cast(values.issueDate, 'date')} as "issue_date",
        ${cast(values.dueDate, 'date')} as "due_date",
        ${cast(values.maxMarks, 'numeric(6,2)')} as "max_marks",
        ${cast(values.publicationState, 'publication_state')} as "publication_state"
      from ${assignment} as target
      where target."id" = ${cast(id, 'uuid')}
    )
    update ${assignment} as target
    set "title" = ${alias}."title",
        "description" = ${alias}."description",
        "subject_id" = ${alias}."subject_id",
        "course_id" = ${alias}."course_id",
        "semester" = ${alias}."semester",
        "issue_date" = ${alias}."issue_date",
        "due_date" = ${alias}."due_date",
        "max_marks" = ${alias}."max_marks",
        "publication_state" = ${alias}."publication_state",
        "updated_at" = now()
    from candidate as ${alias}
    where target."id" = ${alias}."id"
      and ${offeringExists(courseId, subjectId, semester)}
    returning target."id"
  `);
}

function assignmentDeleteStatement(db: Database, id: string, subjectId: string): AtomicStatement {
  return db.execute(sql`
    delete from ${assignment} as target
    where target."id" = ${cast(id, 'uuid')}
      and target."subject_id" = ${cast(subjectId, 'uuid')}
      and target."publication_state" = 'draft'
      and not exists (select 1 from ${submission} as dependent where dependent."assignment_id" = target."id")
    returning target."id"
  `);
}

function assignmentArchiveStatement(db: Database, id: string, subjectId: string): AtomicStatement {
  return db.execute(sql`
    update ${assignment} as target
    set "publication_state" = 'archived',
        "updated_at" = now()
    where target."id" = ${cast(id, 'uuid')}
      and target."subject_id" = ${cast(subjectId, 'uuid')}
      and target."publication_state" <> 'draft'
      and not exists (select 1 from ${submission} as dependent where dependent."assignment_id" = target."id")
    returning target."id"
  `);
}

export async function createAssignmentAtomically(db: Database, values: AssignmentAtomicInsert, audit?: AuditInput) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`exists (select 1 from ${assignment} where ${assignment.id} = ${cast(values.id, 'uuid')} and ${assignment}."xmin" = pg_current_xact_id()::xid)`)
    : undefined;
  return runOfferingDependentWrite(
    db,
    assignmentInsertStatement(db, values),
    db.select().from(assignment).where(eq(assignment.id, values.id)).limit(1),
    resourceLockStatements(db, [
      advisoryKey('assignment', values.courseId, values.subjectId, String(values.semester)),
      advisoryKey('assignment-id', values.id),
    ]),
    auditStatement
  ) as Promise<AssignmentRow | null>;
}

export async function updateAssignmentAtomically(db: Database, id: string, values: AssignmentAtomicPatch, audit?: AuditInput) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`
        exists (
          select 1 from ${assignment}
          where ${assignment.id} = ${cast(id, 'uuid')}
            and ${assignment}."xmin" = pg_current_xact_id()::xid
            and ${assignment.publicationState} = ${cast(values.publicationState, 'publication_state')}
        )
      `)
    : undefined;
  return runOfferingDependentWrite(
    db,
    assignmentUpdateStatement(db, id, values),
    db.select().from(assignment).where(eq(assignment.id, id)).limit(1),
    resourceLockStatements(db, [
      advisoryKey('assignment', values.courseId, values.subjectId, String(values.semester)),
      advisoryKey('assignment-id', id),
    ]),
    auditStatement
  ) as Promise<AssignmentRow | null>;
}

export async function countSubmissionsForAssignment(db: Database, id: string): Promise<number> {
  const rows = rowsFrom(await db.execute(sql`
    select count(*)::text as "count"
    from ${submission}
    where "assignment_id" = ${cast(id, 'uuid')}
  `));
  const row = rows[0] as Record<string, unknown> | unknown[] | undefined;
  if (Array.isArray(row)) return Number(row[0] ?? 0);
  return Number(row?.count ?? 0);
}

export async function deleteAssignmentAtomically(db: Database, id: string, subjectId: string, audit?: AuditInput) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`not exists (select 1 from ${assignment} where ${assignment.id} = ${cast(id, 'uuid')})`)
    : undefined;
  return runOfferingDependentWrite(
    db,
    assignmentDeleteStatement(db, id, subjectId),
    db.select({ id: sql<string>`candidate."id"` })
      .from(sql`(select ${cast(id, 'uuid')} as "id") as candidate`),
    [resourceLockStatement(db, advisoryKey('assignment-id', id))],
    auditStatement
  ) as Promise<AssignmentRow | null>;
}

export async function archiveAssignmentAtomically(db: Database, id: string, subjectId: string, audit?: AuditInput) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`
        exists (
          select 1 from ${assignment} as archived_assignment
          where archived_assignment."id" = ${cast(id, 'uuid')}
            and archived_assignment."publication_state" = 'archived'
            and archived_assignment."xmin" = pg_current_xact_id()::xid
        )
      `)
    : undefined;
  return runOfferingDependentWrite(
    db,
    assignmentArchiveStatement(db, id, subjectId),
    db.select().from(assignment).where(eq(assignment.id, id)).limit(1),
    [resourceLockStatement(db, advisoryKey('assignment-id', id))],
    auditStatement
  ) as Promise<AssignmentRow | null>;
}

// Submissions ----------------------------------------------------------------

export const EDITABLE_SUBMISSION_STATUSES = ['not_submitted', 'submitted', 'late'] as const;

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

function submissionUpsertStatement(
  db: Database,
  values: typeof submission.$inferInsert,
  id: string
): AtomicStatement {
  return db.execute(sql`
    insert into ${submission} ("id", "assignment_id", "student_id", "content", "submitted_at", "status")
    select ${cast(id, 'uuid')}, ${cast(values.assignmentId, 'uuid')}, ${cast(values.studentId, 'uuid')},
      ${nullableCast(values.content, 'text')}, ${cast(values.submittedAt ?? new Date(), 'timestamptz')},
      ${cast(values.status, 'submission_status')}
    where exists (
      select 1 from ${assignment} as target
      where target."id" = ${cast(values.assignmentId, 'uuid')}
        and target."publication_state" = 'published'
    )
    on conflict ("assignment_id", "student_id") do update
    set "content" = excluded."content",
        "submitted_at" = excluded."submitted_at",
        "status" = excluded."status",
        "updated_at" = now()
    where ${submission}."status" in (${sql.join(
      EDITABLE_SUBMISSION_STATUSES.map((status) => sql`${status}::submission_status`),
      sql`, `
    )})
    returning "assignment_id", "student_id"
  `);
}

export async function upsertSubmission(
  db: Database,
  values: typeof submission.$inferInsert,
  audit?: AuditInput
): Promise<SubmissionRow | null> {
  const id = values.id ?? crypto.randomUUID();
  const statements: AtomicStatement[] = [
    ...resourceLockStatements(db, [
      advisoryKey('assignment-id', values.assignmentId),
      advisoryKey('submission', values.assignmentId, values.studentId),
    ]),
    submissionUpsertStatement(db, values, id),
    db.select().from(submission).where(and(
      eq(submission.assignmentId, values.assignmentId),
      eq(submission.studentId, values.studentId)
    )).limit(1),
  ];
  if (audit) {
    statements.push(auditInsertStatement(db, audit, sql`
      exists (
        select 1 from ${submission}
        where ${submission.assignmentId} = ${cast(values.assignmentId, 'uuid')}
          and ${submission.studentId} = ${cast(values.studentId, 'uuid')}
          and ${submission}."xmin" = pg_current_xact_id()::xid
      )
    `));
  }
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement, AtomicStatement, AtomicStatement, ...AtomicStatement[]]);
  if (rowsFrom(results[2]).length === 0) return null;
  return (rowsFrom(results[3])[0] as SubmissionRow | undefined) ?? null;
}

export async function updateSubmission(
  db: Database,
  id: string,
  patch: Partial<typeof submission.$inferInsert>,
  audit?: AuditInput
): Promise<SubmissionRow | null> {
  const stateGuard = patch.status
    ? sql`and ${submission.status} = ${cast(patch.status, 'submission_status')}`
    : sql.empty();
  const [existing] = await db
    .select({ assignmentId: submission.assignmentId, studentId: submission.studentId })
    .from(submission)
    .where(eq(submission.id, id))
    .limit(1);
  const lockKeys = existing
    ? [
      advisoryKey('assignment-id', existing.assignmentId),
      advisoryKey('submission', existing.assignmentId, existing.studentId),
    ]
    : [advisoryKey('submission-id', id)];
  const statements: AtomicStatement[] = [
    ...resourceLockStatements(db, lockKeys),
    db.update(submission).set(patch).where(and(
      eq(submission.id, id),
      sql`exists (select 1 from ${assignment} where ${assignment.id} = ${submission.assignmentId})`
    )).returning(),
    db.select().from(submission).where(eq(submission.id, id)).limit(1),
  ];
  if (audit) {
    statements.push(auditInsertStatement(db, audit, sql`
      exists (select 1 from ${submission} where ${submission.id} = ${cast(id, 'uuid')} and ${submission}."xmin" = pg_current_xact_id()::xid ${stateGuard})
    `));
  }
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement, AtomicStatement, AtomicStatement, ...AtomicStatement[]]);
  if (rowsFrom(results[2]).length === 0) return null;
  return (rowsFrom(results[3])[0] as SubmissionRow | undefined) ?? null;
}
