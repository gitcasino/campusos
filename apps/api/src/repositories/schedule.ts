// Repository layer: class timetable entries and examination entries.

import { and, asc, eq, ne, sql, type Column, type SQL } from 'drizzle-orm';
import { timetableEntry, examEntry, course, subject, faculty, subjectOffering, facultySubject } from '@campusos/db';
import type { Database } from '../db/client';
import { runAtomicBatch, type AtomicStatement } from '../db/batch';
import { auditInsertStatement, type AuditInput } from '../lib/audit';
import { facultySubjectLockStatement, globalLockStatement, offeringLockStatement } from '../db/offeringLock';
import { type ListQuery, offsetFor } from '../lib/pagination';

export type TimetableRow = typeof timetableEntry.$inferSelect;

export interface TimetableCandidate {
  courseId: string;
  semester: number;
  subjectId: string;
  facultyId: string;
  weekday: string;
  startTime: string;
  endTime: string;
  room: string;
  academicTerm: string;
  section?: string | null;
  excludeId?: string;
}

export interface TimetableAtomicInsert extends TimetableCandidate {
  id: string;
}

export interface TimetableAtomicPatch {
  courseId?: string;
  semester?: number;
  subjectId?: string;
  facultyId?: string;
  weekday?: string;
  startTime?: string;
  endTime?: string;
  room?: string;
  academicTerm?: string;
  section?: string | null;
}

export const TIMETABLE_LOCK_KEY = 0x54696d65;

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

/** Overlapping faculty, room or class-section rows on the same weekday/term. */
export async function findTimetableConflicts(db: Database, candidate: TimetableCandidate) {
  const overlap = and(
    sql`${timetableEntry.weekday}::text = ${candidate.weekday}`,
    eq(timetableEntry.academicTerm, candidate.academicTerm),
    sql`${timetableEntry.startTime} < ${candidate.endTime}`,
    sql`${timetableEntry.endTime} > ${candidate.startTime}`
  );
  const facultyOverlap = and(overlap, eq(timetableEntry.facultyId, candidate.facultyId));
  const roomOverlap = and(overlap, eq(timetableEntry.room, candidate.room));
  const classOverlap = and(
    overlap,
    eq(timetableEntry.courseId, candidate.courseId),
    eq(timetableEntry.semester, candidate.semester),
    candidate.section === undefined || candidate.section === null
      ? sql`${timetableEntry.section} is null`
      : eq(timetableEntry.section, candidate.section)
  );
  const conditions = [sql`(${facultyOverlap}) OR (${roomOverlap}) OR (${classOverlap})`];
  if (candidate.excludeId) conditions.unshift(ne(timetableEntry.id, candidate.excludeId));

  return db
    .select({ id: timetableEntry.id, courseId: timetableEntry.courseId, semester: timetableEntry.semester })
    .from(timetableEntry)
    .where(and(...conditions))
    .limit(10);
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

function timetableOverlap(alias: SQL, candidate: {
  weekday: SQL;
  academicTerm: SQL;
  startTime: SQL;
  endTime: SQL;
}) {
  return sql`
    ${alias}."weekday"::text = ${candidate.weekday}
    and ${alias}."academic_term" = ${candidate.academicTerm}
    and ${alias}."start_time" < ${candidate.endTime}
    and ${alias}."end_time" > ${candidate.startTime}
  `;
}

function facultyAssignedToSubject(facultyId: SQL, subjectId: SQL) {
  return sql`
    exists (
      select 1 from ${facultySubject} as assignment
      where assignment."faculty_id" = ${facultyId}
        and assignment."subject_id" = ${subjectId}
    )
  `;
}

function timetableConflictExists(columns: {
  id: SQL;
  courseId: SQL;
  semester: SQL;
  subjectId: SQL;
  facultyId: SQL;
  weekday: SQL;
  startTime: SQL;
  endTime: SQL;
  room: SQL;
  academicTerm: SQL;
  section: SQL;
}, excludeId?: SQL) {
  const alias = sql`conflicting`;
  return sql`
    exists (
      select 1 from ${timetableEntry} as ${alias}
      where ${alias}."id" <> ${columns.id}
        and ${timetableOverlap(alias, columns)}
        and (
          ${alias}."faculty_id" = ${columns.facultyId}
          or ${alias}."room" = ${columns.room}
          or (
            ${alias}."course_id" = ${columns.courseId}
            and ${alias}."semester" = ${columns.semester}
            and ${alias}."section" is not distinct from ${columns.section}
          )
        )
        ${excludeId ? sql`and ${alias}."id" <> ${excludeId}` : sql.empty()}
    )
  `;
}

function timetableCandidateColumns(patch: TimetableAtomicPatch) {
  return sql`
    target."id" as "id",
    coalesce(${nullableCast(patch.courseId, 'uuid')}, target."course_id") as "course_id",
    coalesce(${nullableCast(patch.semester, 'integer')}, target."semester") as "semester",
    coalesce(${nullableCast(patch.subjectId, 'uuid')}, target."subject_id") as "subject_id",
    coalesce(${nullableCast(patch.facultyId, 'uuid')}, target."faculty_id") as "faculty_id",
    coalesce(${nullableCast(patch.weekday, 'weekday')}, target."weekday") as "weekday",
    coalesce(${nullableCast(patch.startTime, 'time')}, target."start_time") as "start_time",
    coalesce(${nullableCast(patch.endTime, 'time')}, target."end_time") as "end_time",
    coalesce(${nullableCast(patch.room, 'text')}, target."room") as "room",
    coalesce(${nullableCast(patch.academicTerm, 'text')}, target."academic_term") as "academic_term",
    coalesce(${nullableCast(patch.section ?? null, 'text')}, target."section") as "section"
  `;
}

function timetableCandidateRef(alias: SQL) {
  return {
    id: sql`${alias}."id"`,
    courseId: sql`${alias}."course_id"`,
    semester: sql`${alias}."semester"`,
    subjectId: sql`${alias}."subject_id"`,
    facultyId: sql`${alias}."faculty_id"`,
    weekday: sql`${alias}."weekday"`,
    startTime: sql`${alias}."start_time"`,
    endTime: sql`${alias}."end_time"`,
    room: sql`${alias}."room"`,
    academicTerm: sql`${alias}."academic_term"`,
    section: sql`${alias}."section"`,
  };
}

export function timetableLockStatement(db: Database): AtomicStatement {
  return globalLockStatement(db, TIMETABLE_LOCK_KEY);
}

export function timetableInsertStatement(db: Database, values: TimetableAtomicInsert): AtomicStatement {
  const id = cast(values.id, 'uuid');
  const courseId = cast(values.courseId, 'uuid');
  const semester = cast(values.semester, 'integer');
  const subjectId = cast(values.subjectId, 'uuid');
  const facultyId = cast(values.facultyId, 'uuid');
  const weekday = cast(values.weekday, 'weekday');
  const weekdayText = cast(values.weekday, 'text');
  const startTime = cast(values.startTime, 'time');
  const endTime = cast(values.endTime, 'time');
  const room = cast(values.room, 'text');
  const academicTerm = cast(values.academicTerm, 'text');
  const section = nullableCast(values.section ?? null, 'text');
  return db.execute(sql`
    insert into ${timetableEntry} ("id", "course_id", "semester", "subject_id", "faculty_id", "weekday", "start_time", "end_time", "room", "academic_term", "section")
    select ${id}, ${courseId}, ${semester}, ${subjectId}, ${facultyId}, ${weekday}, ${startTime}, ${endTime}, ${room}, ${academicTerm}, ${section}
    where ${offeringExists(courseId, subjectId, semester)}
      and ${facultyAssignedToSubject(facultyId, subjectId)}
      and not ${timetableConflictExists({
        id,
        courseId,
        semester,
        subjectId,
        facultyId,
        weekday: weekdayText,
        startTime,
        endTime,
        room,
        academicTerm,
        section,
      })}
    returning "id"
  `);
}

export function timetableUpdateStatement(db: Database, id: string, patch: TimetableAtomicPatch): AtomicStatement {
  const alias = sql`candidate`;
  const columns = timetableCandidateRef(alias);
  const guardColumns = { ...columns, weekday: sql`${columns.weekday}::text` };
  return db.execute(sql`
    with candidate as (
      select ${timetableCandidateColumns(patch)}
      from ${timetableEntry} as target
      where target."id" = ${cast(id, 'uuid')}
    )
    update ${timetableEntry} as target
    set "course_id" = ${columns.courseId},
        "semester" = ${columns.semester},
        "subject_id" = ${columns.subjectId},
        "faculty_id" = ${columns.facultyId},
        "weekday" = ${columns.weekday},
        "start_time" = ${columns.startTime},
        "end_time" = ${columns.endTime},
        "room" = ${columns.room},
        "academic_term" = ${columns.academicTerm},
        "section" = ${columns.section},
        "updated_at" = now()
    from candidate as ${alias}
    where target."id" = ${columns.id}
      and ${offeringExists(columns.courseId, columns.subjectId, columns.semester)}
      and ${facultyAssignedToSubject(columns.facultyId, columns.subjectId)}
      and not ${timetableConflictExists(guardColumns, cast(id, 'uuid'))}
    returning target."id"
  `);
}

export function timetableDeleteStatement(db: Database, id: string): AtomicStatement {
  return db.execute(sql`
    delete from ${timetableEntry} as target
    where target."id" = ${cast(id, 'uuid')}
    returning target."id"
  `);
}

async function runTimetableWrite(
  db: Database,
  write: AtomicStatement,
  readBackId?: string,
  auditStatement?: AtomicStatement
): Promise<TimetableRow | null> {
  const statements: AtomicStatement[] = [
    offeringLockStatement(db),
    facultySubjectLockStatement(db),
    timetableLockStatement(db),
    write,
  ];
  if (readBackId) {
    statements.push(db.select().from(timetableEntry).where(eq(timetableEntry.id, readBackId)).limit(1));
  }
  if (auditStatement) statements.push(auditStatement);
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement, ...AtomicStatement[]]);
  if (rowsFrom(results[3]).length === 0) return null;
  if (!readBackId) return null;
  return (rowsFrom(results[4])[0] as TimetableRow | undefined) ?? null;
}

export async function createTimetableEntryAtomically(
  db: Database,
  values: TimetableAtomicInsert,
  audit?: AuditInput
) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`exists (select 1 from ${timetableEntry} where ${timetableEntry.id} = ${cast(values.id, 'uuid')} and ${timetableEntry}."xmin" = pg_current_xact_id()::xid)`)
    : undefined;
  return runTimetableWrite(db, timetableInsertStatement(db, values), values.id, auditStatement);
}

export async function updateTimetableEntryAtomically(
  db: Database,
  id: string,
  patch: TimetableAtomicPatch,
  audit?: AuditInput
) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`exists (select 1 from ${timetableEntry} where ${timetableEntry.id} = ${cast(id, 'uuid')} and ${timetableEntry}."xmin" = pg_current_xact_id()::xid ${timetableStateGuard(patch)})`)
    : undefined;
  return runTimetableWrite(db, timetableUpdateStatement(db, id, patch), id, auditStatement);
}

export async function deleteTimetableEntryAtomically(db: Database, id: string, audit?: AuditInput) {
  const statements: AtomicStatement[] = [
    offeringLockStatement(db),
    facultySubjectLockStatement(db),
    timetableLockStatement(db),
    timetableDeleteStatement(db, id),
  ];
  if (audit) {
    statements.push(auditInsertStatement(db, audit, sql`not exists (select 1 from ${timetableEntry} where ${timetableEntry.id} = ${cast(id, 'uuid')})`));
  }
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement, ...AtomicStatement[]]);
  return rowsFrom(results[3]).length > 0;
}

// Exam entries ---------------------------------------------------------------

export type ExamEntryRow = typeof examEntry.$inferSelect;

export interface ExamScheduleCandidate {
  courseId: string;
  semester: number;
  subjectId: string;
  examDate: string;
  startTime: string;
  endTime: string;
  academicTerm: string;
  excludeId?: string;
}

export interface ExamAtomicInsert extends ExamScheduleCandidate {
  id: string;
  venue: string;
}

export interface ExamAtomicPatch {
  courseId?: string;
  semester?: number;
  subjectId?: string;
  examDate?: string;
  startTime?: string;
  endTime?: string;
  venue?: string;
  academicTerm?: string;
  publicationState?: 'draft' | 'published' | 'archived';
}

export const EXAM_LIFECYCLE_LOCK_KEY = 0x43616d4f;

function cast(value: unknown, type: string) {
  return sql`${value}::${sql.raw(type)}`;
}

function nullableCast(value: unknown, type: string) {
  return value === undefined || value === null ? sql`null::${sql.raw(type)}` : cast(value, type);
}

function publishedOverlap(columns: {
  id: SQL;
  courseId: SQL;
  semester: SQL;
  examDate: SQL;
  academicTerm: SQL;
  startTime: SQL;
  endTime: SQL;
}, excludeId?: SQL) {
  return sql`
    exists (
      select 1 from ${examEntry} as conflicting
      where conflicting."id" <> ${columns.id}
        and conflicting."publication_state" = 'published'
        and conflicting."course_id" = ${columns.courseId}
        and conflicting."semester" = ${columns.semester}
        and conflicting."exam_date" = ${columns.examDate}
        and conflicting."academic_term" = ${columns.academicTerm}
        and conflicting."start_time" < ${columns.endTime}
        and conflicting."end_time" > ${columns.startTime}
        ${excludeId ? sql`and conflicting."id" <> ${excludeId}` : sql.empty()}
    )
  `;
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

function facultyAssigned(subjectId: SQL) {
  return sql`
    exists (
      select 1 from ${facultySubject} as assignment
      where assignment."subject_id" = ${subjectId}
    )
  `;
}

function candidateColumns(patch: ExamAtomicPatch, publicationState?: ExamAtomicPatch['publicationState']) {
  return sql`
    target."id" as "id",
    coalesce(${nullableCast(patch.courseId, 'uuid')}, target."course_id") as "course_id",
    coalesce(${nullableCast(patch.semester, 'integer')}, target."semester") as "semester",
    coalesce(${nullableCast(patch.subjectId, 'uuid')}, target."subject_id") as "subject_id",
    coalesce(${nullableCast(patch.examDate, 'date')}, target."exam_date") as "exam_date",
    coalesce(${nullableCast(patch.startTime, 'time')}, target."start_time") as "start_time",
    coalesce(${nullableCast(patch.endTime, 'time')}, target."end_time") as "end_time",
    coalesce(${nullableCast(patch.venue, 'text')}, target."venue") as "venue",
    coalesce(${nullableCast(patch.academicTerm, 'text')}, target."academic_term") as "academic_term",
    ${publicationState ? cast(publicationState, 'publication_state') : sql`target."publication_state"`} as "publication_state"
  `;
}

function candidateRef(alias: SQL) {
  return {
    id: sql`${alias}."id"`,
    courseId: sql`${alias}."course_id"`,
    semester: sql`${alias}."semester"`,
    subjectId: sql`${alias}."subject_id"`,
    examDate: sql`${alias}."exam_date"`,
    academicTerm: sql`${alias}."academic_term"`,
    startTime: sql`${alias}."start_time"`,
    endTime: sql`${alias}."end_time"`,
    venue: sql`${alias}."venue"`,
  };
}

function rowsFrom(result: unknown): unknown[] {
  if (Array.isArray(result)) return result;
  const rows = (result as { rows?: unknown }).rows;
  return Array.isArray(rows) ? rows : [];
}

function auditColumnGuard(column: Column, value: unknown, type: string): SQL {
  if (value === undefined) return sql.empty();
  if (value === null) return sql`and ${column} is null`;
  return sql`and ${column} = ${cast(value, type)}`;
}

function timetableStateGuard(patch: TimetableAtomicPatch): SQL {
  return sql`
    ${auditColumnGuard(timetableEntry.courseId, patch.courseId, 'uuid')}
    ${auditColumnGuard(timetableEntry.semester, patch.semester, 'integer')}
    ${auditColumnGuard(timetableEntry.subjectId, patch.subjectId, 'uuid')}
    ${auditColumnGuard(timetableEntry.facultyId, patch.facultyId, 'uuid')}
    ${auditColumnGuard(timetableEntry.weekday, patch.weekday, 'weekday')}
    ${auditColumnGuard(timetableEntry.startTime, patch.startTime, 'time')}
    ${auditColumnGuard(timetableEntry.endTime, patch.endTime, 'time')}
    ${auditColumnGuard(timetableEntry.room, patch.room, 'text')}
    ${auditColumnGuard(timetableEntry.academicTerm, patch.academicTerm, 'text')}
    ${auditColumnGuard(timetableEntry.section, patch.section, 'text')}
  `;
}

function examStateGuard(patch: ExamAtomicPatch): SQL {
  return sql`
    ${auditColumnGuard(examEntry.courseId, patch.courseId, 'uuid')}
    ${auditColumnGuard(examEntry.semester, patch.semester, 'integer')}
    ${auditColumnGuard(examEntry.subjectId, patch.subjectId, 'uuid')}
    ${auditColumnGuard(examEntry.examDate, patch.examDate, 'date')}
    ${auditColumnGuard(examEntry.startTime, patch.startTime, 'time')}
    ${auditColumnGuard(examEntry.endTime, patch.endTime, 'time')}
    ${auditColumnGuard(examEntry.venue, patch.venue, 'text')}
    ${auditColumnGuard(examEntry.academicTerm, patch.academicTerm, 'text')}
    ${auditColumnGuard(examEntry.publicationState, patch.publicationState, 'publication_state')}
  `;
}

export function examLifecycleLockStatement(db: Database): AtomicStatement {
  return globalLockStatement(db, EXAM_LIFECYCLE_LOCK_KEY);
}

export function examInsertStatement(db: Database, values: ExamAtomicInsert): AtomicStatement {
  return db.execute(sql`
    insert into ${examEntry} ("id", "course_id", "semester", "subject_id", "exam_date", "start_time", "end_time", "venue", "academic_term", "publication_state")
    select
      ${cast(values.id, 'uuid')},
      ${cast(values.courseId, 'uuid')},
      ${cast(values.semester, 'integer')},
      ${cast(values.subjectId, 'uuid')},
      ${cast(values.examDate, 'date')},
      ${cast(values.startTime, 'time')},
      ${cast(values.endTime, 'time')},
      ${cast(values.venue, 'text')},
      ${cast(values.academicTerm, 'text')},
      'draft'::publication_state
    where ${offeringExists(cast(values.courseId, 'uuid'), cast(values.subjectId, 'uuid'), cast(values.semester, 'integer'))}
      and ${facultyAssigned(cast(values.subjectId, 'uuid'))}
      and not exists (
        select 1 from ${examEntry} as conflicting
        where conflicting."publication_state" = 'published'
          and conflicting."course_id" = ${cast(values.courseId, 'uuid')}
          and conflicting."semester" = ${cast(values.semester, 'integer')}
          and conflicting."exam_date" = ${cast(values.examDate, 'date')}
          and conflicting."academic_term" = ${cast(values.academicTerm, 'text')}
          and conflicting."start_time" < ${cast(values.endTime, 'time')}
          and conflicting."end_time" > ${cast(values.startTime, 'time')}
      )
    returning "id"
  `);
}

export function examUpdateStatement(db: Database, id: string, patch: ExamAtomicPatch): AtomicStatement {
  const alias = sql`candidate`;
  const columns = candidateRef(alias);
  return db.execute(sql`
    with candidate as (
      select ${candidateColumns(patch)}
      from ${examEntry} as target
      where target."id" = ${cast(id, 'uuid')}
    )
    update ${examEntry} as target
    set "course_id" = ${columns.courseId},
        "semester" = ${columns.semester},
        "subject_id" = ${columns.subjectId},
        "exam_date" = ${columns.examDate},
        "start_time" = ${columns.startTime},
        "end_time" = ${columns.endTime},
        "venue" = ${columns.venue},
        "academic_term" = ${columns.academicTerm},
        "publication_state" = ${sql`${alias}."publication_state"`},
        "updated_at" = now()
    from candidate as ${alias}
    where target."id" = ${columns.id}
      and ${offeringExists(columns.courseId, columns.subjectId, columns.semester)}
      and ${facultyAssigned(columns.subjectId)}
      and not ${publishedOverlap(columns, cast(id, 'uuid'))}
    returning target."id"
  `);
}

export function examPublicationStatement(
  db: Database,
  id: string,
  state: 'draft' | 'published' | 'archived'
): AtomicStatement {
  const alias = sql`candidate`;
  const columns = candidateRef(alias);
  return db.execute(sql`
    with candidate as (
      select ${candidateColumns({}, state)}
      from ${examEntry} as target
      where target."id" = ${cast(id, 'uuid')}
    )
    update ${examEntry} as target
    set "publication_state" = ${sql`${alias}."publication_state"`},
        "updated_at" = now()
    from candidate as ${alias}
    where target."id" = ${columns.id}
      and (
        ${cast(state, 'publication_state')} <> 'published'
        or (
          ${offeringExists(columns.courseId, columns.subjectId, columns.semester)}
          and ${facultyAssigned(columns.subjectId)}
          and not ${publishedOverlap(columns, cast(id, 'uuid'))}
        )
      )
    returning target."id"
  `);
}

export function examDeleteStatement(db: Database, id: string): AtomicStatement {
  return db.execute(sql`
    delete from ${examEntry} as target
    where target."id" = ${cast(id, 'uuid')}
      and target."publication_state" <> 'published'
    returning target."id"
  `);
}

async function runExamWrite(
  db: Database,
  write: AtomicStatement,
  readBackId?: string,
  auditStatement?: AtomicStatement
): Promise<ExamEntryRow | null> {
  const statements: AtomicStatement[] = [offeringLockStatement(db), examLifecycleLockStatement(db), write];
  if (readBackId) {
    statements.push(db.select().from(examEntry).where(eq(examEntry.id, readBackId)).limit(1));
  }
  if (auditStatement) statements.push(auditStatement);
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement, ...AtomicStatement[]]);
  if (rowsFrom(results[2]).length === 0) return null;
  if (!readBackId) return null;
  return (rowsFrom(results[3])[0] as ExamEntryRow | undefined) ?? null;
}

export async function createExamEntryAtomically(
  db: Database,
  values: ExamAtomicInsert,
  audit?: AuditInput
) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`exists (select 1 from ${examEntry} where ${examEntry.id} = ${cast(values.id, 'uuid')} and ${examEntry}."xmin" = pg_current_xact_id()::xid)`)
    : undefined;
  return runExamWrite(db, examInsertStatement(db, values), values.id, auditStatement);
}

export async function updateExamEntryAtomically(
  db: Database,
  id: string,
  patch: ExamAtomicPatch,
  audit?: AuditInput
) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`exists (select 1 from ${examEntry} where ${examEntry.id} = ${cast(id, 'uuid')} and ${examEntry}."xmin" = pg_current_xact_id()::xid ${examStateGuard(patch)})`)
    : undefined;
  return runExamWrite(db, examUpdateStatement(db, id, patch), id, auditStatement);
}

export async function publishExamEntryAtomically(
  db: Database,
  id: string,
  state: 'draft' | 'published' | 'archived',
  audit?: AuditInput
) {
  const auditStatement = audit
    ? auditInsertStatement(db, audit, sql`
        exists (
          select 1 from ${examEntry}
          where ${examEntry.id} = ${cast(id, 'uuid')}
            and ${examEntry}."xmin" = pg_current_xact_id()::xid
            and ${examEntry.publicationState} = ${cast(state, 'publication_state')}
        )
      `)
    : undefined;
  return runExamWrite(db, examPublicationStatement(db, id, state), id, auditStatement);
}

export async function deleteExamEntryAtomically(db: Database, id: string, audit?: AuditInput) {
  const statements: AtomicStatement[] = [
    offeringLockStatement(db),
    examLifecycleLockStatement(db),
    examDeleteStatement(db, id),
  ];
  if (audit) {
    statements.push(auditInsertStatement(db, audit, sql`not exists (select 1 from ${examEntry} where ${examEntry.id} = ${cast(id, 'uuid')})`));
  }
  const results = await runAtomicBatch(db, statements as [AtomicStatement, AtomicStatement, ...AtomicStatement[]]);
  return rowsFrom(results[2]).length > 0;
}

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

export async function findExamConflicts(db: Database, candidate: ExamScheduleCandidate) {
  const conditions = [
    eq(examEntry.publicationState, 'published'),
    eq(examEntry.courseId, candidate.courseId),
    eq(examEntry.semester, candidate.semester),
    eq(examEntry.examDate, candidate.examDate),
    eq(examEntry.academicTerm, candidate.academicTerm),
    sql`${examEntry.startTime} < ${candidate.endTime}`,
    sql`${examEntry.endTime} > ${candidate.startTime}`,
  ];
  if (candidate.excludeId) conditions.push(ne(examEntry.id, candidate.excludeId));
  return db
    .select({ id: examEntry.id })
    .from(examEntry)
    .where(and(...conditions))
    .limit(10);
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
