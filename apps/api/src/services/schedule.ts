// Service layer: class timetable and exam timetable entries
// (spec.md 5.6/5.7). Conflict policy: overlapping faculty, room or class-section
// rows are rejected with a stable error; all constraints are rechecked at the
// atomic write boundary.

import type { TimetableEntry, ExamEntry } from '@campusos/db';
import type { Database } from '../db/client';
import * as scheduleRepo from '../repositories/schedule';
import * as academicRepo from '../repositories/academic';
import * as scope from '../lib/scope';
import { writeAudit } from '../lib/audit';
import { type ListQuery } from '../lib/pagination';
import { business, forbidden, notFound } from '../lib/errors';
import type { AuthCtx } from '../lib/auth-context';

function assertTimeOrder(startTime: string, endTime: string, ctxMsg: string) {
  if (!(startTime < endTime)) {
    throw business('INVALID_TIME_RANGE', `${ctxMsg}: end time must be after start time`);
  }
}

// Class timetable ------------------------------------------------------------

export interface TimetableInput {
  courseId: string;
  semester: number;
  subjectId: string;
  facultyId: string;
  weekday: 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday';
  startTime: string;
  endTime: string;
  room: string;
  academicTerm: string;
  section?: string;
}

function validateTimetableInput(input: TimetableInput) {
  assertTimeOrder(input.startTime, input.endTime, 'Timetable entry');
  if (!input.subjectId) throw business('INVALID_SUBJECT', 'Class timetable entry requires a subject');
  if (!/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(input.startTime) || !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(input.endTime)) {
    throw business('INVALID_TIME_FORMAT', 'Times must use HH:MM[:SS] 24-hour format');
  }
}

/** Subject is offered for the given program/semester (spec 5.6 validation). */
async function assertSubjectOffered(db: Database, courseId: string, subjectId: string, semester: number) {
  const offerings = await academicRepo.listOfferings(db, { page: 1, pageSize: 1, q: undefined }, { courseId, subjectId, semester });
  if (offerings.total === 0) {
    throw business('SUBJECT_NOT_OFFERED', 'Subject is not offered for this program/semester');
  }
}

const TIMETABLE_CONFLICT_MESSAGE = 'A conflicting entry already exists for this cohort or faculty member';

async function assertTimetableOfferingAndFaculty(
  db: Database,
  courseId: string,
  subjectId: string,
  semester: number,
  facultyId: string
) {
  await assertSubjectOffered(db, courseId, subjectId, semester);
  const assignment = await academicRepo.listFacultySubjects(
    db,
    { page: 1, pageSize: 1, q: undefined },
    { facultyId, subjectId }
  );
  if (assignment.total === 0) {
    throw business('FACULTY_NOT_ASSIGNED', 'Faculty member is not assigned to this subject');
  }
}

async function assertTimetableWritable(db: Database, candidate: scheduleRepo.TimetableCandidate) {
  await assertTimetableOfferingAndFaculty(
    db,
    candidate.courseId,
    candidate.subjectId,
    candidate.semester,
    candidate.facultyId
  );
  const conflicts = await scheduleRepo.findTimetableConflicts(db, candidate);
  if (conflicts.length > 0) {
    throw business('TIMETABLE_CONFLICT', TIMETABLE_CONFLICT_MESSAGE, { conflicts });
  }
}

export async function createTimetableEntry(ctx: AuthCtx, input: TimetableInput): Promise<TimetableEntry> {
  validateTimetableInput(input);
  await assertTimetableWritable(ctx.db, input);
  const created = await scheduleRepo.createTimetableEntryAtomically(ctx.db, {
    id: crypto.randomUUID(),
    ...input,
  });
  if (!created) {
    await assertTimetableWritable(ctx.db, input);
    throw business('TIMETABLE_CONFLICT', TIMETABLE_CONFLICT_MESSAGE, { conflicts: [] });
  }
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'timetable_entry.created',
    resourceType: 'timetable_entry',
    resourceId: created.id,
    requestId: ctx.requestId,
  });
  return created;
}

export async function listTimetable(ctx: AuthCtx, query: ListQuery, filter: { courseId?: string; semester?: number; facultyId?: string; subjectId?: string; academicTerm?: string; weekday?: string }) {
  const { rows, total } = await scheduleRepo.listTimetableEntries(ctx.db, query, filter);
  return { data: rows.map((r) => ({ ...r.entry, courseCode: r.courseCode, courseName: r.courseName, subjectCode: r.subjectCode, subjectName: r.subjectName, facultyName: r.facultyName })), total, page: query.page, pageSize: query.pageSize };
}

export async function listExamEntries(ctx: AuthCtx, query: ListQuery, filter: { courseId?: string; semester?: number; subjectId?: string; academicTerm?: string; publicationState?: 'draft' | 'published' | 'archived' }) {
  const { rows, total } = await scheduleRepo.listExamEntries(ctx.db, query, filter);
  return { data: rows.map((r) => ({ ...r.entry, courseCode: r.courseCode, subjectCode: r.subjectCode, subjectName: r.subjectName })), total, page: query.page, pageSize: query.pageSize };
}

export async function updateTimetableEntry(ctx: AuthCtx, id: string, patch: Partial<TimetableInput>): Promise<TimetableEntry> {
  const existing = await scheduleRepo.getTimetableEntryById(ctx.db, id);
  if (!existing) throw notFound('Timetable entry');
  const merged: TimetableInput = {
    courseId: patch.courseId ?? existing.courseId,
    semester: patch.semester ?? existing.semester,
    subjectId: patch.subjectId ?? existing.subjectId,
    facultyId: patch.facultyId ?? existing.facultyId,
    weekday: patch.weekday ?? existing.weekday,
    startTime: patch.startTime ?? existing.startTime,
    endTime: patch.endTime ?? existing.endTime,
    room: patch.room ?? existing.room,
    academicTerm: patch.academicTerm ?? existing.academicTerm,
    section: patch.section ?? existing.section ?? undefined,
  };
  validateTimetableInput(merged);
  await assertTimetableWritable(ctx.db, { ...merged, excludeId: id });
  const updated = await scheduleRepo.updateTimetableEntryAtomically(ctx.db, id, patch);
  if (!updated) {
    const current = await scheduleRepo.getTimetableEntryById(ctx.db, id);
    if (!current) throw notFound('Timetable entry');
    await assertTimetableWritable(ctx.db, {
      courseId: current.courseId,
      semester: current.semester,
      subjectId: current.subjectId,
      facultyId: current.facultyId,
      weekday: current.weekday,
      startTime: current.startTime,
      endTime: current.endTime,
      room: current.room,
      academicTerm: current.academicTerm,
      section: current.section,
      excludeId: id,
    });
    throw business('TIMETABLE_CONFLICT', TIMETABLE_CONFLICT_MESSAGE, { conflicts: [] });
  }
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'timetable_entry.updated',
    resourceType: 'timetable_entry',
    resourceId: id,
    requestId: ctx.requestId,
  });
  return updated;
}

export async function deleteTimetableEntry(ctx: AuthCtx, id: string) {
  const deleted = await scheduleRepo.deleteTimetableEntryAtomically(ctx.db, id);
  if (!deleted) {
    const existing = await scheduleRepo.getTimetableEntryById(ctx.db, id);
    if (!existing) throw notFound('Timetable entry');
    throw business('TIMETABLE_CONFLICT', TIMETABLE_CONFLICT_MESSAGE, { conflicts: [] });
  }
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'timetable_entry.deleted',
    resourceType: 'timetable_entry',
    resourceId: id,
    requestId: ctx.requestId,
  });
}

// Exam timetable -------------------------------------------------------------

export interface ExamInput {
  courseId: string;
  semester: number;
  subjectId: string;
  examDate: string;
  startTime: string;
  endTime: string;
  venue: string;
  academicTerm: string;
}

const EXAM_CONFLICT_MESSAGE = 'This cohort already has an overlapping exam scheduled at that date and time';
const EXAM_PUBLISH_CONFLICT_MESSAGE = 'Cannot publish: the cohort has an overlapping published exam';

async function assertExamOfferingAndFaculty(db: Database, courseId: string, subjectId: string, semester: number) {
  await assertSubjectOffered(db, courseId, subjectId, semester);
  const assignments = await academicRepo.listFacultySubjects(
    db,
    { page: 1, pageSize: 1, q: undefined },
    { subjectId }
  );
  if (assignments.total === 0) {
    throw business('FACULTY_NOT_ASSIGNED', 'No faculty member is assigned to this subject');
  }
}

async function assertExamWritable(
  db: Database,
  candidate: scheduleRepo.ExamScheduleCandidate,
  conflictMessage: string
) {
  await assertExamOfferingAndFaculty(db, candidate.courseId, candidate.subjectId, candidate.semester);
  const conflicts = await scheduleRepo.findExamConflicts(db, candidate);
  if (conflicts.length > 0) {
    throw business('EXAM_CONFLICT', conflictMessage, { conflicts });
  }
}

function examCandidate(input: ExamInput, excludeId?: string): scheduleRepo.ExamScheduleCandidate {
  return {
    courseId: input.courseId,
    semester: input.semester,
    subjectId: input.subjectId,
    examDate: input.examDate,
    startTime: input.startTime,
    endTime: input.endTime,
    academicTerm: input.academicTerm,
    excludeId,
  };
}

export async function createExamEntry(ctx: AuthCtx, input: ExamInput): Promise<ExamEntry> {
  assertTimeOrder(input.startTime, input.endTime, 'Exam entry');
  const candidate = examCandidate(input);
  await assertExamWritable(ctx.db, candidate, EXAM_CONFLICT_MESSAGE);
  const created = await scheduleRepo.createExamEntryAtomically(ctx.db, {
    id: crypto.randomUUID(),
    ...input,
  });
  if (!created) {
    await assertExamWritable(ctx.db, candidate, EXAM_CONFLICT_MESSAGE);
    throw business('EXAM_CONFLICT', EXAM_CONFLICT_MESSAGE, { conflicts: [] });
  }
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'exam_entry.created',
    resourceType: 'exam_entry',
    resourceId: created.id,
    requestId: ctx.requestId,
  });
  return created;
}

export async function updateExamEntry(ctx: AuthCtx, id: string, patch: Partial<ExamInput>): Promise<ExamEntry> {
  const existing = await scheduleRepo.getExamEntryById(ctx.db, id);
  if (!existing) throw notFound('Exam entry');
  const merged: ExamInput = {
    courseId: patch.courseId ?? existing.courseId,
    semester: patch.semester ?? existing.semester,
    subjectId: patch.subjectId ?? existing.subjectId,
    examDate: patch.examDate ?? existing.examDate,
    startTime: patch.startTime ?? existing.startTime,
    endTime: patch.endTime ?? existing.endTime,
    venue: patch.venue ?? existing.venue,
    academicTerm: patch.academicTerm ?? existing.academicTerm,
  };
  assertTimeOrder(merged.startTime, merged.endTime, 'Exam entry');
  const candidate = examCandidate(merged, id);
  await assertExamWritable(ctx.db, candidate, EXAM_CONFLICT_MESSAGE);
  const updated = await scheduleRepo.updateExamEntryAtomically(ctx.db, id, patch);
  if (!updated) {
    await assertExamWritable(ctx.db, candidate, EXAM_CONFLICT_MESSAGE);
    throw notFound('Exam entry');
  }
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'exam_entry.updated',
    resourceType: 'exam_entry',
    resourceId: id,
    requestId: ctx.requestId,
  });
  return updated;
}

/** Publish/unpublish an exam entry (spec 5.7). */
export async function publishExamEntry(ctx: AuthCtx, id: string, state: 'draft' | 'published' | 'archived'): Promise<ExamEntry> {
  const existing = await scheduleRepo.getExamEntryById(ctx.db, id);
  if (!existing) throw notFound('Exam entry');
  const candidate = examCandidate(existing, id);
  if (state === 'published') {
    await assertExamWritable(ctx.db, candidate, EXAM_PUBLISH_CONFLICT_MESSAGE);
  }
  const updated = await scheduleRepo.publishExamEntryAtomically(ctx.db, id, state);
  if (!updated) {
    if (state === 'published') {
      await assertExamWritable(ctx.db, candidate, EXAM_PUBLISH_CONFLICT_MESSAGE);
    }
    throw notFound('Exam entry');
  }
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'exam_entry.published',
    resourceType: 'exam_entry',
    resourceId: id,
    requestId: ctx.requestId,
    metadata: { state },
  });
  return updated;
}

export async function deleteExamEntry(ctx: AuthCtx, id: string) {
  const deleted = await scheduleRepo.deleteExamEntryAtomically(ctx.db, id);
  if (!deleted) {
    const existing = await scheduleRepo.getExamEntryById(ctx.db, id);
    if (!existing) throw notFound('Exam entry');
    throw business('EXAM_PUBLISHED', 'Unpublish the exam entry before deleting it');
  }
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'exam_entry.deleted',
    resourceType: 'exam_entry',
    resourceId: id,
    requestId: ctx.requestId,
  });
}

// Faculty scope ---------------------------------------------------------------

export async function assertFacultyExamSubject(ctx: AuthCtx, facultyId: string, subjectId: string) {
  await scope.assertFacultyAssigned(ctx.db, facultyId, subjectId);
}

export async function assertNotStudent(cmd: string) {
  throw forbidden(`${cmd} is not available for student accounts`);
}
